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

function classify(invoice, buyer) {
  const suppliers = idsOf(invoice.supplierIds);
  if (suppliers.includes(buyer)) return { state: 'outgoing' };
  const clients = idsOf(invoice.buyerIds);
  if (!clients.includes(buyer)) return { state: 'buyer' };
  if (invoice.currency !== 'EUR') return { state: 'currency' };
  const ht = toCents(invoice.excludingTax), tax = toCents(invoice.tax), gross = toCents(invoice.includingTax);
  if ([ht, tax, gross].includes(null) || ht + tax !== gross) return { state: 'totals' };
  const vendor = suppliers[0] || invoice.supplierName.normalize('NFKC').toUpperCase().replace(/\s+/gu, ' ').trim();
  const identity = JSON.stringify([vendor, invoice.number.normalize('NFKC').trim().toUpperCase(), Boolean(invoice.credit)]);
  const sign = invoice.credit ? -1 : 1;
  return { state: 'imported', identity, ht: sign * ht || 0, tax: sign * tax || 0, gross: sign * gross || 0 };
}

function purchaseStore(file) {
  function dbUse(fn) {
    const db = new DatabaseSync(file);
    try { db.exec('PRAGMA busy_timeout=1000'); return fn(db); }
    finally { db.close(); }
  }
  dbUse(db => db.exec(`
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
  `));
  return {
    sync: buyer => dbUse(db => db.prepare('SELECT * FROM peppol_purchase_sync WHERE buyer=?').get(buyer)),
    bind: (buyer, dossier) => dbUse(db => db.prepare('INSERT OR IGNORE INTO peppol_purchase_sync VALUES (?,?,NULL)').run(buyer,dossier)),
    finish: (buyer, day) => dbUse(db => db.prepare('UPDATE peppol_purchase_sync SET cursor=? WHERE buyer=?').run(day,buyer)),
    known: buyer => dbUse(db => new Map(db.prepare('SELECT * FROM peppol_purchase_files WHERE buyer=?').all(buyer)
      .map(row => [fileKey({ fileDate:row.file_day,fileName:row.name }),row]))),
    record(buyer, file, state, attempts, invoice, values) {
      return dbUse(db => {
        db.exec('BEGIN IMMEDIATE');
        try {
          if (state === 'imported') {
            const prior = db.prepare('SELECT * FROM peppol_purchase_invoices WHERE buyer=? AND identity=?').get(buyer,values.identity);
            if (prior) {
              state = prior.day === invoice.date && prior.ht === values.ht && prior.tax === values.tax && prior.gross === values.gross
                ? 'duplicate' : 'conflict';
            } else {
              db.prepare(`INSERT INTO peppol_purchase_invoices (buyer,identity,reference,supplier,day,ht,tax,gross,credit)
                VALUES (?,?,?,?,?,?,?,?,?)`).run(buyer,values.identity,invoice.number,invoice.supplierName,invoice.date,
                  values.ht,values.tax,values.gross,Number(invoice.credit));
            }
          }
          db.prepare(`INSERT INTO peppol_purchase_files VALUES (?,?,?,?,?)
            ON CONFLICT(buyer,file_day,name) DO UPDATE SET state=excluded.state,attempts=excluded.attempts`)
            .run(buyer,file.fileDate,file.fileName,state,attempts);
          db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
      });
    },
    overview: (buyer, period) => dbUse(db => {
      const bound = [buyer,period.from,period.today < period.to ? period.today : period.to];
      const totals = db.prepare(`SELECT count(*) AS count, coalesce(sum(ht),0) AS ht,
        coalesce(sum(tax),0) AS tax, coalesce(sum(gross),0) AS gross,
        count(*) FILTER(WHERE reviewed=0) AS pending FROM peppol_purchase_invoices WHERE buyer=? AND day BETWEEN ? AND ?`).get(...bound);
      const issues = db.prepare(`SELECT count(*) AS count FROM peppol_purchase_files
        WHERE buyer=? AND state NOT IN ('imported','outgoing','duplicate','retry')`).get(buyer).count;
      return {totals,issues};
    }),
    details: (buyer, period, offset) => dbUse(db => ({
      rows: db.prepare(`SELECT * FROM peppol_purchase_invoices WHERE buyer=? AND day BETWEEN ? AND ?
        ORDER BY reviewed,day DESC,id DESC LIMIT 50 OFFSET ?`).all(buyer,period.from,period.today < period.to ? period.today : period.to,offset),
      problemFiles: db.prepare(`SELECT file_day,name,state FROM peppol_purchase_files
        WHERE buyer=? AND state NOT IN ('imported','outgoing','duplicate','retry') ORDER BY file_day DESC,name LIMIT 30`).all(buyer),
    })),
    review: (buyer,id,reviewed) => dbUse(db => db.prepare('UPDATE peppol_purchase_invoices SET reviewed=? WHERE buyer=? AND id=?')
      .run(Number(reviewed),buyer,id).changes === 1),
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
      const values = invoice && classify(invoice,buyer);
      const state = values?.state || (read.status==='preview-unavailable' ? (attempts < 5 ? 'retry' : 'access') : read.status);
      retries ||= state === 'retry';
      store.record(buyer,file,state,attempts,invoice,values);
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

function installPurchasePages(app,{render,redirect,store,config,sync,mailListening=()=>false}) {
  const path = '/achats-peppol';
  app.get(path,(req,res) => {
    const today = todayISO();
    const day = safeDate(req.query.trimestre);
    const period = {...vatQuarter(day && day<=today ? day : today),today};
    const current = vatQuarter(today);
    const page = typeof req.query.page==='string' && /^[1-9]\d{0,3}$/.test(req.query.page) ? Number(req.query.page) : 1;
    const { company,credentials,requested } = config();
    res.set('Cache-Control','no-store');
    return render(req,res,'octopus-purchases',{title:'Achats Peppol',period,current,
      previous:addDays(period.from,-1), next:addDays(period.to,1),page, active:Boolean(credentials),requested,
      ...sync.status(), mailListening:mailListening(), ...store.overview(company,period), ...store.details(company,period,(page-1)*50) });
  });
  app.post(path+'/:id/verifier',(req,res) => {
    const origin = req.get('origin');
    const site = req.get('sec-fetch-site');
    if (site === 'cross-site' || (origin && origin !== 'null' && (() => {
      try { return new URL(origin).host !== req.get('host'); } catch { return true; }
    })()) || ((!origin || origin==='null') && site !== 'same-origin')) return res.sendStatus(403);
    if (!/^[1-9]\d{0,14}$/.test(req.params.id) || !['0','1'].includes(req.body?.reviewed)) return res.sendStatus(400);
    if (!store.review(config().company,Number(req.params.id),req.body.reviewed==='1')) return res.sendStatus(404);
    const period = safeDate(req.body?.period);
    return redirect(req,res,path+(period ? '?trimestre='+period : ''));
  });
}
module.exports = { classify, purchaseStore, purchaseConfig, createPurchaseSync, installPurchasePages };
