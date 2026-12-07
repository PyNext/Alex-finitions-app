'use strict';

const { DatabaseSync } = require('node:sqlite');
const { listOctopus, previewOctopus } = require('./octopus-direct');
const { safeDate } = require('./octopus-ubl');
const { vatQuarter } = require('./dashboard');
const { todayISO, addDays } = require('./format');
const INTERVAL = 15 * 60 * 1000;
const BATCH_SIZE = 30;
const MAIL_FALLBACK = 60 * 60 * 1000;

const compact = input => String(input || '').toUpperCase().replace(/[.\s-]/g, '');
const belgian = input => /^(?:BE)?[01]\d{9}$/.test(compact(input)) ? 'BE' + compact(input).slice(-10) : '';
function idsOf(ids) {
  return ids.map(({ text, scheme, type }) => {
    const value = compact(text);
    if (/^BE[01]\d{9}$/.test(value) || scheme === '0208' || scheme === '9925') return belgian(value);
    if (type === 'Tax' && /^[A-Z]{2}[A-Z0-9]{2,30}$/.test(value)) return value;
    return '';
  }).filter(Boolean);
}
function toCents(value) {
  if (typeof value !== 'string' || !/^\d{1,12}(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

function invoiceIdentity(invoice) {
  const vendor = idsOf(invoice.supplierIds)[0] || invoice.supplierName.normalize('NFKC').toUpperCase().replace(/\s+/gu, ' ').trim();
  return JSON.stringify([vendor, invoice.number.normalize('NFKC').trim().toUpperCase(), Boolean(invoice.credit)]);
}
function classify(invoice, buyer, allowSales=false) {
  const suppliers = idsOf(invoice.supplierIds);
  const clients = idsOf(invoice.buyerIds);
  const outgoing=suppliers.includes(buyer);
  if(outgoing && (!allowSales || clients.includes(buyer))) return {state:'outgoing'};
  if(!outgoing && !clients.includes(buyer)) return {state:'buyer'};
  const direction=outgoing?'sale':'purchase';
  const party=outgoing?(invoice.buyerName || clients[0] || 'Client non précisé'):invoice.supplierName;
  if (invoice.currency !== 'EUR') return { state: 'currency' };
  const ht = toCents(invoice.excludingTax), tax = toCents(invoice.tax), gross = toCents(invoice.includingTax);
  if ([ht, tax, gross].includes(null) || ht + tax !== gross) return { state: 'totals' };
  const identity = invoiceIdentity(invoice);
  const sign = invoice.credit ? -1 : 1;
  return { state: 'imported', identity, direction, party, ht: sign * ht || 0, tax: sign * tax || 0, gross: sign * gross || 0 };
}

function purchaseStore(file) {
  function dbUse(fn) {
    const db = new DatabaseSync(file);
    try { db.exec('PRAGMA busy_timeout=1000'); return fn(db); }
    finally { db.close(); }
  }
  dbUse(db => {db.exec(`
    CREATE TABLE IF NOT EXISTS peppol_purchase_sync (
      buyer TEXT PRIMARY KEY, dossier INTEGER NOT NULL, cursor TEXT
    );
    CREATE TABLE IF NOT EXISTS peppol_purchase_invoices (
      id INTEGER PRIMARY KEY, buyer TEXT NOT NULL, identity TEXT NOT NULL,
      reference TEXT NOT NULL, supplier TEXT NOT NULL, day TEXT NOT NULL,
      ht INTEGER NOT NULL, tax INTEGER NOT NULL, gross INTEGER NOT NULL,
      credit INTEGER NOT NULL, reviewed INTEGER NOT NULL DEFAULT 0,
      UNIQUE(buyer,identity)
    );
    CREATE INDEX IF NOT EXISTS peppol_purchase_by_day ON peppol_purchase_invoices(buyer,day);
    CREATE TABLE IF NOT EXISTS peppol_purchase_files (
      buyer TEXT NOT NULL, file_day TEXT NOT NULL, name TEXT NOT NULL,
      state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(buyer,file_day,name)
    );
    CREATE TABLE IF NOT EXISTS peppol_purchase_sources (
      buyer TEXT NOT NULL, file_day TEXT NOT NULL, name TEXT NOT NULL,
      invoice_id INTEGER, corrected_at TEXT, PRIMARY KEY(buyer,file_day,name)
    );
    CREATE INDEX IF NOT EXISTS peppol_purchase_source_invoice ON peppol_purchase_sources(buyer,invoice_id);
  `);
    if(!db.prepare('PRAGMA table_info(peppol_purchase_invoices)').all().some(col=>col.name==='direction')) {
      db.exec(`ALTER TABLE peppol_purchase_invoices ADD COLUMN direction TEXT NOT NULL DEFAULT 'purchase'
        CHECK(direction IN ('purchase','sale'))`);
    }
  });
  return {
    sync: buyer => dbUse(db => db.prepare('SELECT * FROM peppol_purchase_sync WHERE buyer=?').get(buyer)),
    bind: (buyer, dossier) => dbUse(db => db.prepare('INSERT OR IGNORE INTO peppol_purchase_sync VALUES (?,?,NULL)').run(buyer,dossier)),
    finish: (buyer, day) => dbUse(db => db.prepare('UPDATE peppol_purchase_sync SET cursor=? WHERE buyer=?').run(day,buyer)),
    known: buyer => dbUse(db => new Map(db.prepare('SELECT * FROM peppol_purchase_files WHERE buyer=?').all(buyer)
      .map(row => [fileKey({ fileDate:row.file_day,fileName:row.name }),row]))),
    record(buyer, file, state, attempts, invoice, values, manual=false) {
      return dbUse(db => {
        db.exec('BEGIN IMMEDIATE');
        try {
          let invoiceId=null;
          if (manual) {
            const current=db.prepare('SELECT state FROM peppol_purchase_files WHERE buyer=? AND file_day=? AND name=?')
              .get(buyer,file.fileDate,file.fileName);
            if(current?.state!=='totals') throw new Error('ineligible');
          }
          if (state === 'imported') {
            const prior = db.prepare('SELECT * FROM peppol_purchase_invoices WHERE buyer=? AND identity=?').get(buyer,values.identity);
            if (prior) {
              if(manual) throw new Error('duplicate');
              invoiceId=prior.id;
              state = prior.day === invoice.date && prior.ht === values.ht && prior.tax === values.tax && prior.gross === values.gross
                ? 'duplicate' : 'conflict';
            } else {
              invoiceId=Number(db.prepare(`INSERT INTO peppol_purchase_invoices (buyer,identity,reference,supplier,day,ht,tax,gross,credit,direction)
                VALUES (?,?,?,?,?,?,?,?,?,?)`).run(buyer,values.identity,invoice.number,values.party || invoice.supplierName,invoice.date,
                  values.ht,values.tax,values.gross,Number(invoice.credit),values.direction || 'purchase').lastInsertRowid);
            }
          }
          db.prepare(`INSERT INTO peppol_purchase_files VALUES (?,?,?,?,?)
            ON CONFLICT(buyer,file_day,name) DO UPDATE SET state=excluded.state,attempts=excluded.attempts`)
            .run(buyer,file.fileDate,file.fileName,state,attempts);
          if(['imported','duplicate'].includes(state)) db.prepare(`INSERT OR IGNORE INTO peppol_purchase_sources
            VALUES (?,?,?,?,?)`).run(buyer,file.fileDate,file.fileName,invoiceId,manual?new Date().toISOString():null);
          db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
      });
    },
    file: (buyer,id) => dbUse(db=>db.prepare(`SELECT rowid AS id, file_day AS fileDate, name AS fileName,state
      FROM peppol_purchase_files WHERE buyer=? AND rowid=?`).get(buyer,id)),
    invoice: (buyer,id) => dbUse(db=>db.prepare(`SELECT a.*,
      (SELECT f.rowid FROM peppol_purchase_sources s JOIN peppol_purchase_files f
        ON f.buyer=s.buyer AND f.file_day=s.file_day AND f.name=s.name
        WHERE s.buyer=a.buyer AND s.invoice_id=a.id ORDER BY CASE f.state WHEN 'imported' THEN 0 ELSE 1 END,f.rowid LIMIT 1) AS file_id,
      (SELECT 1 FROM peppol_purchase_sources s WHERE s.buyer=a.buyer AND s.invoice_id=a.id AND s.corrected_at IS NOT NULL LIMIT 1) AS corrected
      FROM peppol_purchase_invoices a WHERE a.buyer=? AND a.id=?`).get(buyer,id)),
    unlinked: (buyer,limit) => dbUse(db=>db.prepare(`SELECT f.file_day AS fileDate,f.name AS fileName,f.state
      FROM peppol_purchase_files f WHERE f.buyer=? AND f.state IN ('imported','duplicate','outgoing')
      AND NOT EXISTS (SELECT 1 FROM peppol_purchase_sources s WHERE s.buyer=f.buyer AND s.file_day=f.file_day AND s.name=f.name)
      ORDER BY f.file_day DESC LIMIT ?`).all(buyer,limit)),
    indexFile: (buyer,file,invoice) => dbUse(db=>{
      const id=invoice && db.prepare('SELECT id FROM peppol_purchase_invoices WHERE buyer=? AND identity=?')
        .get(buyer,invoiceIdentity(invoice))?.id;
      db.prepare('INSERT OR IGNORE INTO peppol_purchase_sources VALUES (?,?,?,?,NULL)').run(buyer,file.fileDate,file.fileName,id||null);
    }),
    fixedDocuments: (buyer, from, to) => dbUse(db => db.prepare(`SELECT id,reference,supplier,identity,day,ht,tax,gross
      FROM peppol_purchase_invoices WHERE buyer=? AND day BETWEEN ? AND ? AND credit=0 AND direction='purchase' ORDER BY day DESC,id DESC LIMIT 2000`).all(buyer,from,to)),
    overview: (buyer, period) => dbUse(db => {
      const bound = [buyer,period.from,period.today < period.to ? period.today : period.to];
      const totals = db.prepare(`SELECT count(*) AS count, coalesce(sum(ht),0) AS ht,
        coalesce(sum(tax),0) AS tax, coalesce(sum(gross),0) AS gross FROM peppol_purchase_invoices WHERE buyer=? AND day BETWEEN ? AND ? AND direction='purchase'`).get(...bound);
      const issues = db.prepare(`SELECT count(*) AS count FROM peppol_purchase_files
        WHERE buyer=? AND state NOT IN ('imported','outgoing','duplicate','retry')`).get(buyer).count;
      return {totals,issues};
    }),
    details: (buyer, period, offset, category=null) => dbUse(db => {
      const bound=[buyer,period.from,period.today < period.to ? period.today : period.to];
      const filter=category==='ventes' ? "AND credit=0 AND direction='sale'" : category==='avoirs' ? 'AND credit=1'
        : category==='achats' ? "AND credit=0 AND direction='purchase'" : "AND direction='purchase'";
      const where='WHERE buyer=? AND day BETWEEN ? AND ? '+filter;
      const stats=db.prepare(`SELECT direction,count(*) AS count,sum(ht) AS ht,sum(tax) AS tax,sum(gross) AS gross
        FROM peppol_purchase_invoices ${where} GROUP BY direction`).all(...bound);
      const rows = db.prepare(`SELECT id,supplier,reference,day,gross,credit,direction FROM peppol_purchase_invoices ${where}
        ORDER BY day DESC,id DESC LIMIT 50 OFFSET ?`).all(...bound,offset);
      return { rows, stats, shown:stats.reduce((n,r)=>n+r.count,0),
      problemFiles: db.prepare(`SELECT rowid AS id,file_day,name,state FROM peppol_purchase_files
        WHERE buyer=? AND state NOT IN ('imported','outgoing','duplicate','retry') ORDER BY file_day DESC,name LIMIT 30`).all(buyer),
      };
    }),
  };
}

const fileKey = file => JSON.stringify([file.fileDate,file.fileName]);
function purchaseConfig(options, companyVAT, clientId) {
  const company = belgian(companyVAT);
  const credentials = options.octopus_sync === true && company && clientId &&
    typeof options.octopus_sync_user === 'string' && options.octopus_sync_user.trim() &&
    typeof options.octopus_sync_password === 'string' && options.octopus_sync_password;
  return { company, credentials: credentials ? { clientId, user:options.octopus_sync_user.trim(),password:options.octopus_sync_password } : null,
    requested:options.octopus_sync === true };
}
function createPurchaseSync({ store, config, fetchImpl=fetch, now=()=>new Date(), batchSize=BATCH_SIZE, mailEnabled=false, mailDebounce=20000, minInterval=60000 }) {
  const fallback = mailEnabled ? MAIL_FALLBACK : INTERVAL;
  let timer, signalTimer, pending, result = 'waiting', lastChecked = null, lastSignal = null, delay = fallback, notBefore = 0;
  async function check() {
    const { company:buyer, credentials } = config();
    if (!credentials) return;
    const day = todayISO(now());
    const prior = store.sync(buyer);
    const start = prior?.cursor ? addDays(prior.cursor,-2) : vatQuarter(day).from;
    const list = await listOctopus({ fetchImpl,...credentials,since:start,expectedDossier:prior?.dossier });
    if (list.status !== 'direct-verified') {
      result = list.status;
      if (['direct-rejected','direct-no-selection','direct-dossier-mismatch','direct-peppol-denied'].includes(result)) {
        delay = MAIL_FALLBACK; notBefore = now().getTime()+delay;
      }
      return;
    }
    store.bind(buyer,list.dossier);
    if (store.sync(buyer)?.dossier !== list.dossier) { result = 'direct-dossier-mismatch'; return; }
    const known = store.known(buyer);
    const files = new Map(list.candidates.map(file=>[fileKey(file),file]));
    // Retain failed downloads even when Octopus later drops them from its incremental list.
    for (const [key,row] of known) if (row.state === 'retry' && !files.has(key)) {
      files.set(key,{ fileDate:row.file_day,fileName:row.name });
    }
    const queue = [...files].filter(([key]) => !known.has(key)||known.get(key).state === 'retry')
      .sort(([a],[b]) => (known.get(a)?.attempts||0)-(known.get(b)?.attempts||0) || a.localeCompare(b));
    let retries = false;
    for (const [key,file] of queue.slice(0,batchSize)) {
      const attempts = (known.get(key)?.attempts||0)+1;
      let read;
      try { read = await previewOctopus({ fetchImpl,dossier:list.dossier,dossierToken:list.dossierToken,file,purchaseMode:true }); }
      catch { read = { status:'preview-unavailable' }; }
      if (read.status === 'preview-paused') { result='direct-peppol-denied'; delay=MAIL_FALLBACK; notBefore=now().getTime()+delay; return; }
      const invoice = read.invoice;
      const values = invoice && classify(invoice,buyer,true);
      const state = values?.state || (read.status==='preview-unavailable' ? (attempts < 5 ? 'retry' : 'access') : read.status);
      retries ||= state === 'retry';
      store.record(buyer,file,state,attempts,invoice,values);
    }
    const history=store.unlinked(buyer,Math.max(0,Math.min(15,batchSize-queue.length)));
    let indexFailures=0;
    for (const file of history) {
      let read;
      try {read=await previewOctopus({fetchImpl,dossier:list.dossier,dossierToken:list.dossierToken,file,purchaseMode:true});}
      catch {read={status:'preview-unavailable'};}
      if(read.status==='preview-paused') break;
      const eligible=read.invoice && classify(read.invoice,buyer,true);
      if(file.state==='outgoing' && eligible?.state==='imported') store.record(buyer,file,'imported',1,read.invoice,eligible);
      else store.indexFile(buyer,file,eligible?.state==='imported' ? read.invoice : null);
      if(read.status==='preview-unavailable' && ++indexFailures>=2) break;
    }
    const backlog = queue.length > batchSize;
    if (!backlog && !retries) store.finish(buyer,day);
    lastChecked = now().toISOString();
    result = backlog || retries ? 'partial' : 'ok';
    if (result === 'partial') delay=INTERVAL;
  }
  function tick() {
    if (!pending) {
      delay = fallback;
      notBefore = now().getTime()+minInterval;
      pending = check().catch(() => { result='unavailable'; }).finally(() => { pending=null; });
    }
    return pending;
  }
  let running = false;
  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(async () => { await tick(); if (running) schedule(delay); },ms);
    timer.unref();
  }
  function signal() {
    if (!running || !mailEnabled || !config().credentials) return;
    lastSignal = now().toISOString();
    if (signalTimer) return;
    const run = async () => {
      if (pending) await pending;
      if (!running) return;
      const wait = notBefore - now().getTime();
      if (wait > 0) { signalTimer = setTimeout(run,wait); signalTimer.unref(); return; }
      signalTimer=null;
      clearTimeout(timer);
      await tick();
      if (running) { clearTimeout(timer); schedule(delay); }
    };
    signalTimer=setTimeout(run,mailDebounce);
    signalTimer.unref();
  }
  return {
    tick, signal,
    start() { if (!running && config().credentials) { running=true; schedule(1000); } },
    stop() { running=false; clearTimeout(timer); clearTimeout(signalTimer); signalTimer=null; },
    status: () => ({result,lastChecked,lastSignal,mailEnabled}),
  };
}

function installPurchasePages(app,{render,store,config,sync,mailListening=()=>false,fileLabel=x=>x}) {
  const path = '/achats-peppol';
  app.get(path,(req,res) => {
    const today = todayISO();
    const day = safeDate(req.query.trimestre);
    const period = {...vatQuarter(day && day<=today ? day : today),today};
    const current = vatQuarter(today);
    const page = typeof req.query.page==='string' && /^[1-9]\d{0,3}$/.test(req.query.page) ? Number(req.query.page) : 1;
    const category=['achats','ventes','avoirs'].includes(req.query.type) ? req.query.type : 'achats';
    const { company,credentials,requested } = config();
    res.set('Cache-Control','no-store');
    return render(req,res,'octopus-purchases',{title:'Documents Peppol',period,current,category,
      previous:addDays(period.from,-1), next:addDays(period.to,1),page, active:Boolean(credentials),requested,
      ...sync.status(), mailListening:mailListening(), fileLabel, ...store.overview(company,period), ...store.details(company,period,(page-1)*50,category) });
  });

}
module.exports = { classify, invoiceIdentity, purchaseStore, purchaseConfig, createPurchaseSync, installPurchasePages };
