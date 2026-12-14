'use strict';

const {invoiceKey,projectInvoiceSources}=require('./project-invoice-key');

const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
const { fixedCostVatCents } = require('./fixed-costs');
const { parseBelfius, fixedCostImportKey: normalize } = require('./fixed-cost-import');
const { isValidISODate, addDays } = require('./format');
const { vatQuarter, estimateVat, readPurchaseVat } = require('./dashboard');

function selectPeriod(today, from) {
  const current = vatQuarter(today);
  if (!isValidISODate(from) || from < '2000-01-01' || from > current.from) return current;
  const period = vatQuarter(from);
  return period.from === from ? { ...period, today: period.to < today ? period.to : today } : current;
}

function previousQuarter(period) {
  return vatQuarter(addDays(period.from, -1)).from;
}

function computeVat(invoices, period, invoiceTotal, legacy, costs, purchases, matched = purchases) {
  const initial = estimateVat(invoices, period, invoiceTotal, legacy);
  const links = new Set(matched.filter(p => p.fixed_id !== null).map(p => p.fixed_id + '/' + p.fixed_month));
  const occurrences = [];
  let unknown = 0;
  const lastMonth = Number(period.today.slice(5, 7));
  const firstMonth = Number(period.from.slice(5, 7));
  for (const cost of costs) {
    const cents = fixedCostVatCents(cost);
    if (cents === 0) continue;
    const steps = { mois: 1, trimestre: 3, an: 12 }[cost.frequency];
    const anchor = isValidISODate(cost.vat_invoice_date) ? cost.vat_invoice_date : null;
    const anchorMonth = anchor ? Number(anchor.slice(5, 7)) : cost.vat_month;
    const anchorDay = anchor ? Number(anchor.slice(8, 10)) : null;
    const year = Number(period.from.slice(0, 4));
    if (!steps || (steps > 1 && !anchorMonth)) { unknown++; continue; }
    if (cents === null) { unknown++; continue; }
    for (let month = firstMonth; month <= lastMonth; month++) {
      if (steps > 1 && (month - anchorMonth) % steps !== 0) continue;
      const key = period.from.slice(0, 5) + String(month).padStart(2, '0');
      if (anchor && key < anchor.slice(0, 7)) continue;
      const day = anchorDay ? key + '-' + String(Math.min(anchorDay, new Date(Date.UTC(year, month, 0)).getUTCDate())).padStart(2, '0') : null;
      if (!links.has(cost.id + '/' + key)) occurrences.push({ id: cost.id, title: cost.title, month: key, day, cents });
    }
  }
  const confirmed = purchases.reduce((sum, p) => sum + p.vat_deductible, 0);
  const planned = occurrences.reduce((sum, p) => sum + p.cents, 0);
  // A legacy entry represents the complete manually entered amount. Never add it
  // to the register or fixed-cost forecast, because it may already include both.
  const usingRegister = purchases.length > 0;
  const usingLegacy = !usingRegister && legacy !== null;
  const deductible = usingLegacy ? legacy : confirmed + planned;
  const balance = !usingLegacy && !usingRegister && !occurrences.length ? null : initial.sales - deductible;
  return { ...initial, balance, confirmed, planned, deductible, unknown, occurrences, legacy, usingLegacy, usingRegister };
}

function readPurchase(body, period) {
  const string = (key) => typeof body[key] === 'string' ? body[key].trim() : '';
  const day = string('day'), supplier = string('supplier'), reference = string('reference');
  const gross = readPurchaseVat(string('gross')).cents;
  const vat = readPurchaseVat(string('vat')).cents;
  const deductible = readPurchaseVat(string('deductible')).cents;
  const errors = [];
  const regime=string('vat_regime')||'normal';
  if(!['normal','sans_tva','autoliquidation'].includes(regime)) errors.push('Choisis un traitement TVA valide.');
  if(regime!=='normal'&&(vat!==0||deductible!==0))
    errors.push('Si aucune TVA n’est facturée, indique zéro dans les deux champs.');
  if (!isValidISODate(day) || day < period.from || day > period.today) errors.push('Indique une date de facture dans la période.');
  if (!supplier || supplier.length > 120 || !normalize(supplier)) errors.push('Indique le fournisseur (120 caractères maximum).');
  if (!reference || reference.length > 100 || !normalize(reference)) errors.push('Indique le numéro ou une référence unique de la facture.');
  if (!Number.isInteger(gross) || gross <= 0) errors.push('Indique le total facturé (TVAC).');
  if (!Number.isInteger(vat) || vat < 0 || vat >= gross) errors.push('Indique la TVA facturée, ou 0 si le document ne facture pas de TVA.');
  if (!Number.isInteger(deductible) || deductible < 0 || deductible > vat) errors.push('La TVA déductible doit être entre 0 et la TVA facturée.');
  return { errors, day, supplier, reference, key: JSON.stringify([normalize(supplier), normalize(reference)]), gross, vat, deductible, regime };
}

function checkBank(buffers, period, purchases, reviews) {
  const rows = new Map(), accounts = new Set();
  for (const buffer of buffers) for (const row of parseBelfius(buffer)) {
    accounts.add(row.account);
    if (accounts.size > 1) throw new Error('Choisis des CSV d’un seul compte à la fois.');
    if (row.day >= period.from && row.day <= period.today && row.cents < 0 && row.currency === 'EUR') rows.set(row.key, row);
  }
  return bankSuggestions([...rows.values()],purchases,reviews);
}

function bankSuggestions(rows,purchases,reviews) {
  const out = rows.filter(row=>row.cents<0&&row.currency==='EUR').map(({key,reviewKey,payee,label,day,cents,countryHint}) => {
    const hash = reviewKey || createHash('sha256').update(key).digest('hex');
    const words = normalize(payee);
    const candidates = purchases.filter(p => p.gross === -cents && p.day <= day && words
      && (words === normalize(p.supplier) || (' '+words+' ').includes(' '+normalize(p.supplier)+' ')
        || (' '+normalize(p.supplier)+' ').includes(' '+words+' ')));
    return { hash, payee: payee || label || 'Débit', label, countryHint, day, cents: -cents,
      candidate: candidates.length === 1 ? candidates[0] : null, checked: reviews.has(hash) };
  });
  const uses = new Map();
  for (const row of out) if (row.candidate) uses.set(row.candidate.id, (uses.get(row.candidate.id) || 0) + 1);
  for (const row of out) if (row.candidate && uses.get(row.candidate.id) > 1) row.candidate = null;
  return out.sort((a,b) => Number(a.checked) - Number(b.checked) || a.day.localeCompare(b.day));
}

function vatStore(file) {
  function withDb(fn) {
    const db = new DatabaseSync(file);
    try { db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON'); return fn(db); }
    finally { db.close(); }
  }
  withDb(db => db.exec(`
    CREATE TABLE IF NOT EXISTS vat_purchase_register (
      id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, supplier TEXT NOT NULL,
      reference TEXT NOT NULL, identity_key TEXT NOT NULL, gross INTEGER NOT NULL,
      vat INTEGER NOT NULL, vat_deductible INTEGER NOT NULL, fixed_id INTEGER,
      fixed_month TEXT, chantier_expense_id INTEGER UNIQUE, mime TEXT, document BLOB,
      UNIQUE (identity_key), UNIQUE(fixed_id, fixed_month)
    );
    CREATE INDEX IF NOT EXISTS vat_purchase_register_date ON vat_purchase_register(day);
    CREATE TABLE IF NOT EXISTS vat_quarter_reviews (period TEXT PRIMARY KEY, completed_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS vat_bank_reviews (period TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(period,hash));
    CREATE TABLE IF NOT EXISTS vat_bank_decisions (
      period TEXT NOT NULL, hash TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('purchase','not_purchase')),
      purchase_id INTEGER REFERENCES vat_purchase_register(id) ON DELETE CASCADE,
      PRIMARY KEY(period,hash), CHECK((kind='purchase' AND purchase_id IS NOT NULL) OR (kind='not_purchase' AND purchase_id IS NULL))
    );
  `));
  withDb(db => {
    const names = new Set(db.prepare('PRAGMA table_info(vat_purchase_register)').all().map(row=>row.name));
    if(!names.has('vat_regime')) db.exec("ALTER TABLE vat_purchase_register ADD COLUMN vat_regime TEXT NOT NULL DEFAULT 'normal'");
    if(!names.has('job_reference')) db.exec("ALTER TABLE vat_purchase_register ADD COLUMN job_reference TEXT NOT NULL DEFAULT ''");
    if(!names.has('bucket')) db.exec("ALTER TABLE vat_purchase_register ADD COLUMN bucket TEXT NOT NULL DEFAULT 'a_classer' CHECK(bucket IN ('a_classer','chantier','frais_fixe','stock','autre'))");
    if(!names.has('project_id')) db.exec('ALTER TABLE vat_purchase_register ADD COLUMN project_id INTEGER REFERENCES chantiers(id) ON DELETE SET NULL');
    db.exec('CREATE INDEX IF NOT EXISTS vat_purchase_register_project ON vat_purchase_register(project_id);');
  });
  return {
    list: (p) => withDb(db => db.prepare(`SELECT id, day, supplier, reference, gross, vat, vat_deductible,
      fixed_id, fixed_month, chantier_expense_id, mime,job_reference,bucket,project_id,vat_regime FROM vat_purchase_register WHERE day BETWEEN ? AND ? ORDER BY day DESC, id DESC`).all(p.from,p.today)),
    matched: (p) => withDb(db => db.prepare(`SELECT fixed_id, fixed_month FROM vat_purchase_register
      WHERE fixed_month BETWEEN ? AND ?`).all(p.from.slice(0,7),p.today.slice(0,7))),
    get: (id) => withDb(db => db.prepare('SELECT * FROM vat_purchase_register WHERE id=?').get(id)),
    chantier: (p) => withDb(db => db.prepare(`SELECT e.id,e.chantier_id,e.day,e.supplier,e.invoice_number,e.net_cents,e.description,
      (SELECT COUNT(*) FROM chantier_expense_photos ph WHERE ph.expense_id=e.id) AS photo_count
      FROM chantier_expenses e WHERE e.kind='facture' AND e.day BETWEEN ? AND ?
      AND NOT EXISTS (SELECT 1 FROM vat_purchase_register r WHERE r.chantier_expense_id=e.id)
      ORDER BY e.day DESC, e.id DESC`).all(p.from,p.today)),
    expensePeriod: (expense) => withDb(db => db.prepare(`SELECT e.day,r.id AS purchase_id FROM chantier_expenses e
      LEFT JOIN vat_purchase_register r ON r.chantier_expense_id=e.id WHERE e.kind='facture' AND e.id=?`).get(expense)),
    expensePhoto: (expense, photo) => withDb(db => db.prepare(`SELECT ph.mime,ph.data
      FROM chantier_expense_photos ph JOIN chantier_expenses e ON e.id=ph.expense_id
      WHERE e.kind='facture' AND e.id=? AND ph.id=?`).get(expense,photo)),
    expensePhotos: (expense) => withDb(db => db.prepare(`SELECT ph.id FROM chantier_expense_photos ph
      JOIN chantier_expenses e ON e.id=ph.expense_id WHERE e.kind='facture' AND e.id=? ORDER BY ph.id`).all(expense)),
    save: (p, file, id, bank) => withDb(db => {
      db.exec('BEGIN IMMEDIATE');
      try {
        if(p.projectId) {
          const key=invoiceKey(p);
          if(key && projectInvoiceSources(db).peppol(null).some(doc=>invoiceKey(doc)===key))
            throw Object.assign(new Error('Facture Peppol déjà répartie'),{code:'PEPPOL_ALREADY_ASSIGNED'});
        }
        const args = [p.day,p.supplier,p.reference,p.key,p.gross,p.vat,p.deductible,p.fixedId,p.fixedMonth,p.chantierId,p.jobReference,p.bucket,p.projectId,p.regime||'normal'];
        const result = id ? db.prepare(`UPDATE vat_purchase_register SET day=?, supplier=?, reference=?, identity_key=?, gross=?, vat=?,vat_deductible=?,
          fixed_id=?,fixed_month=?,chantier_expense_id=?,job_reference=?,bucket=?,project_id=?,vat_regime=?,mime=COALESCE(?,mime),document=COALESCE(?,document) WHERE id=?`)
          .run(...args,file?.mime??null,file?.buffer??null,id)
          : db.prepare(`INSERT INTO vat_purchase_register(day,supplier,reference,identity_key,gross,vat,vat_deductible,fixed_id,fixed_month,
            chantier_expense_id,job_reference,bucket,project_id,vat_regime,mime,document) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(...args,file?.mime??null,file?.buffer??null);
        if(bank) db.prepare("INSERT INTO vat_bank_decisions(period,hash,kind,purchase_id) VALUES(?,?,'purchase',?)").run(bank.period,bank.hash,id||result.lastInsertRowid);
        db.exec('COMMIT');
        return result;
      } catch(error) {db.exec('ROLLBACK');throw error;}
    }),
    decisions: (period) => withDb(db=>new Map(db.prepare(`SELECT d.hash,d.kind,d.purchase_id,p.vat,p.vat_regime,p.reference FROM vat_bank_decisions d
      LEFT JOIN vat_purchase_register p ON p.id=d.purchase_id WHERE d.period=?`).all(period).map(a=>[a.hash,a]))),
    decide: (period,hash,kind,purchaseId=null) => withDb(db=>db.prepare('INSERT OR IGNORE INTO vat_bank_decisions VALUES (?,?,?,?)').run(period,hash,kind,purchaseId)),
    undoDecision: (period,hash) => withDb(db=>db.prepare('DELETE FROM vat_bank_decisions WHERE period=? AND hash=?').run(period,hash)),
    pending: () => withDb(db => db.prepare(`SELECT id,day,supplier,reference,job_reference FROM vat_purchase_register
      WHERE bucket='a_classer' AND project_id IS NULL AND chantier_expense_id IS NULL AND fixed_id IS NULL
      ORDER BY day DESC,id DESC LIMIT 100`).all()),
    pendingCount: () => withDb(db => db.prepare(`SELECT count(*) AS n FROM vat_purchase_register
      WHERE bucket='a_classer' AND project_id IS NULL AND chantier_expense_id IS NULL AND fixed_id IS NULL`).get().n),
    projectPurchases: (project) => withDb(db => db.prepare(`SELECT id,supplier,reference,day,gross,vat,gross-vat AS net_cents,mime
      FROM vat_purchase_register WHERE project_id=? AND chantier_expense_id IS NULL ORDER BY day DESC,id DESC`).all(project)),
    projectBookedTotal: (from,through) => withDb(db => db.prepare(`SELECT COALESCE(SUM(gross-vat),0) AS cents,COUNT(*) AS count
      FROM vat_purchase_register WHERE project_id IS NOT NULL AND chantier_expense_id IS NULL AND day BETWEEN ? AND ?`).get(from,through)),
    remove: (id) => withDb(db => db.prepare('DELETE FROM vat_purchase_register WHERE id=?').run(id)),
    completed: (period) => withDb(db => Boolean(db.prepare('SELECT 1 FROM vat_quarter_reviews WHERE period=?').get(period))),
    finish: (period) => withDb(db => db.prepare('INSERT OR REPLACE INTO vat_quarter_reviews VALUES (?,?)').run(period,new Date().toISOString())),
    reopen: (period) => withDb(db => db.prepare('DELETE FROM vat_quarter_reviews WHERE period=?').run(period)),
    reviews: (period) => withDb(db => new Set(db.prepare('SELECT hash FROM vat_bank_reviews WHERE period=?').all(period).map(row => row.hash))),
    review: (period, hash) => withDb(db => db.prepare('INSERT OR IGNORE INTO vat_bank_reviews VALUES (?,?)').run(period,hash)),
  };
}

module.exports = { selectPeriod, previousQuarter, computeVat, readPurchase, checkBank, bankSuggestions, vatStore };
