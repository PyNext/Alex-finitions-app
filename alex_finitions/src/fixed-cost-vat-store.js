'use strict';

const { DatabaseSync } = require('node:sqlite');

function createFixedCostVatStore(sql) {
  // The existing application migration creates fixed_costs before this store starts.
  const names = new Set(sql.prepare('PRAGMA table_info(fixed_costs)').all().map(({ name }) => name));
  if (!names.has('vat_basis')) {
    sql.exec(`ALTER TABLE fixed_costs ADD COLUMN vat_basis TEXT NOT NULL DEFAULT 'non_precise'
      CHECK (vat_basis IN ('non_precise', 'htva', 'tvac', 'sans_tva'))`);
  }

  if (!names.has('vat_rate_bps')) {
    sql.exec(`ALTER TABLE fixed_costs ADD COLUMN vat_rate_bps INTEGER
      CHECK (vat_rate_bps IS NULL OR (typeof(vat_rate_bps) = 'integer' AND vat_rate_bps BETWEEN 0 AND 10000))`);
  }

  if (!names.has('vat_month')) {
    sql.exec(`ALTER TABLE fixed_costs ADD COLUMN vat_month INTEGER
      CHECK (vat_month IS NULL OR (typeof(vat_month)='integer' AND vat_month BETWEEN 1 AND 12))`);
  }

  if (!names.has('vat_invoice_date')) {
    sql.exec(`ALTER TABLE fixed_costs ADD COLUMN vat_invoice_date TEXT
      CHECK (vat_invoice_date IS NULL OR vat_invoice_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')`);
  }

  if (!names.has('bank_day')) sql.exec(`ALTER TABLE fixed_costs ADD COLUMN bank_day INTEGER
    CHECK (bank_day IS NULL OR (typeof(bank_day)='integer' AND bank_day BETWEEN 1 AND 31))`);
  if (!names.has('bank_latest_date')) sql.exec(`ALTER TABLE fixed_costs ADD COLUMN bank_latest_date TEXT
    CHECK (bank_latest_date IS NULL OR bank_latest_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')`);

  if (!names.has('bank_amount_date')) sql.exec(`ALTER TABLE fixed_costs ADD COLUMN bank_amount_date TEXT
    CHECK (bank_amount_date IS NULL OR bank_amount_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')`);

  if (!names.has('variable_amount')) sql.exec(`ALTER TABLE fixed_costs ADD COLUMN variable_amount INTEGER NOT NULL DEFAULT 0
    CHECK (variable_amount IN (0, 1))`);
  if (!names.has('peppol_amount_date')) sql.exec(`ALTER TABLE fixed_costs ADD COLUMN peppol_amount_date TEXT`);
  sql.exec(`CREATE TABLE IF NOT EXISTS fixed_cost_peppol_monthly (
    company TEXT NOT NULL, month TEXT NOT NULL, PRIMARY KEY(company,month))`);
  sql.exec(`CREATE TABLE IF NOT EXISTS fixed_cost_ignored_proposals(
    cost_id INTEGER NOT NULL REFERENCES fixed_costs(id) ON DELETE CASCADE,
    proposal TEXT NOT NULL, PRIMARY KEY(cost_id,proposal))`);
  sql.exec(`CREATE TABLE IF NOT EXISTS fixed_cost_ignored_bank_candidates (
    proposal TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL)`);
  const columns = 'id, title, amount_cents, frequency, vat_basis, vat_rate_bps, vat_month, vat_invoice_date, bank_day, bank_latest_date, bank_amount_date, variable_amount, peppol_amount_date';
  const list = sql.prepare(`SELECT ${columns} FROM fixed_costs ORDER BY id`);
  const get = sql.prepare(`SELECT ${columns} FROM fixed_costs WHERE id = ?`);
  const insert = sql.prepare('INSERT INTO fixed_costs (title, amount_cents, frequency, vat_basis, vat_rate_bps, vat_month, vat_invoice_date, bank_day, bank_latest_date, bank_amount_date, variable_amount) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const update = sql.prepare('UPDATE fixed_costs SET title = ?, amount_cents = ?, frequency = ?, vat_basis = COALESCE(?, vat_basis), vat_rate_bps = CASE WHEN ? THEN ? ELSE vat_rate_bps END, vat_month = CASE WHEN ? THEN ? ELSE vat_month END, vat_invoice_date = CASE WHEN ? THEN ? ELSE vat_invoice_date END, bank_day = CASE WHEN ? THEN ? ELSE bank_day END, bank_latest_date = CASE WHEN ? THEN ? ELSE bank_latest_date END, bank_amount_date = CASE WHEN ? THEN ? ELSE bank_amount_date END, variable_amount = COALESCE(?,variable_amount), peppol_amount_date = COALESCE(?,peppol_amount_date) WHERE id = ?');
  const remove = sql.prepare('DELETE FROM fixed_costs WHERE id = ?');

  const shape = ({ vat_month, vat_invoice_date, bank_day, bank_latest_date, bank_amount_date, variable_amount, peppol_amount_date, ...row }) => ({ ...row,
    ...(vat_month === null ? {} : { vat_month }),
    ...(vat_invoice_date === null ? {} : { vat_invoice_date }),
    ...(bank_day === null ? {} : { bank_day }),
    ...(bank_latest_date === null ? {} : { bank_latest_date }),
    ...(bank_amount_date === null ? {} : { bank_amount_date }),
    ...(variable_amount ? { variable_amount } : {}),
    ...(peppol_amount_date ? { peppol_amount_date } : {}),
  });
  return {
    listFixedCosts: () => list.all().map(shape),
    getFixedCost: (id) => { const row = get.get(id); return row ? shape(row) : null; },
    saveFixedCost({ title, amount_cents, frequency, vat_basis, vat_rate_bps, vat_month, vat_invoice_date, bank_day, bank_latest_date, bank_amount_date, variable_amount, peppol_amount_date }, id = null) {
      return (id === null
        ? insert.run(title, amount_cents, frequency, vat_basis ?? 'non_precise', vat_rate_bps ?? null, vat_month ?? null, vat_invoice_date ?? null, bank_day ?? null, bank_latest_date ?? null, bank_amount_date ?? null, variable_amount ?? 0)
        : update.run(title, amount_cents, frequency, vat_basis ?? null, Number(vat_rate_bps !== undefined), vat_rate_bps ?? null, Number(vat_month !== undefined), vat_month ?? null, Number(vat_invoice_date !== undefined), vat_invoice_date ?? null, Number(bank_day !== undefined), bank_day ?? null, Number(bank_latest_date !== undefined), bank_latest_date ?? null, Number(bank_amount_date !== undefined), bank_amount_date ?? null, variable_amount ?? null, peppol_amount_date ?? null, id)).changes === 1;
    },
    deleteFixedCost: (id) => remove.run(id).changes === 1,
    checkedPeppolMonth: (company,month) => Boolean(sql.prepare('SELECT 1 FROM fixed_cost_peppol_monthly WHERE company=? AND month=?').get(company,month)),
    markPeppolMonth: (company,month) => sql.prepare('INSERT OR IGNORE INTO fixed_cost_peppol_monthly VALUES (?,?)').run(company,month),
    ignoredProposals: () => new Set(sql.prepare('SELECT proposal FROM fixed_cost_ignored_proposals').all().map(row=>row.proposal)),
    ignoreProposal: (id,key) => sql.prepare('INSERT OR IGNORE INTO fixed_cost_ignored_proposals VALUES (?,?)').run(id,key),
    ignoredBankCandidates: () => new Map(sql.prepare('SELECT proposal,title FROM fixed_cost_ignored_bank_candidates ORDER BY title COLLATE NOCASE').all().map(row=>[row.proposal,row.title])),
    ignoreBankCandidate: (key,title) => sql.prepare('INSERT OR IGNORE INTO fixed_cost_ignored_bank_candidates VALUES (?,?)').run(key,title),
    restoreBankCandidate: key => sql.prepare('DELETE FROM fixed_cost_ignored_bank_candidates WHERE proposal=?').run(key),
  };
}

function fixedCostVatStoreForFile(location) {
  function withStore(callback) {
    const sql = new DatabaseSync(location);
    try {
      sql.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys=ON');
      return callback(createFixedCostVatStore(sql));
    } finally {
      sql.close();
    }
  }
  // Apply the additive migration on startup after the main database creates the tables.
  withStore(() => {});
  return Object.fromEntries(['listFixedCosts', 'getFixedCost', 'saveFixedCost', 'deleteFixedCost','checkedPeppolMonth','markPeppolMonth','ignoredProposals','ignoreProposal','ignoredBankCandidates','ignoreBankCandidate','restoreBankCandidate'].map((method) =>
    [method, (...args) => withStore((store) => store[method](...args))]));
}

module.exports = { createFixedCostVatStore, fixedCostVatStoreForFile };
