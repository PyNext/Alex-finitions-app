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

  const columns = 'id, title, amount_cents, frequency, vat_basis, vat_rate_bps';
  const list = sql.prepare(`SELECT ${columns} FROM fixed_costs ORDER BY id`);
  const get = sql.prepare(`SELECT ${columns} FROM fixed_costs WHERE id = ?`);
  const insert = sql.prepare('INSERT INTO fixed_costs (title, amount_cents, frequency, vat_basis, vat_rate_bps) VALUES (?, ?, ?, ?, ?)');
  const update = sql.prepare('UPDATE fixed_costs SET title = ?, amount_cents = ?, frequency = ?, vat_basis = COALESCE(?, vat_basis), vat_rate_bps = CASE WHEN ? THEN ? ELSE vat_rate_bps END WHERE id = ?');
  const remove = sql.prepare('DELETE FROM fixed_costs WHERE id = ?');

  return {
    listFixedCosts: () => list.all().map((row) => ({ ...row })),
    getFixedCost: (id) => { const row = get.get(id); return row ? { ...row } : null; },
    saveFixedCost({ title, amount_cents, frequency, vat_basis, vat_rate_bps }, id = null) {
      return (id === null
        ? insert.run(title, amount_cents, frequency, vat_basis ?? 'non_precise', vat_rate_bps ?? null)
        : update.run(title, amount_cents, frequency, vat_basis ?? null, Number(vat_rate_bps !== undefined), vat_rate_bps ?? null, id)).changes === 1;
    },
    deleteFixedCost: (id) => remove.run(id).changes === 1,
  };
}

function fixedCostVatStoreForFile(location) {
  function withStore(callback) {
    const sql = new DatabaseSync(location);
    try {
      sql.exec('PRAGMA busy_timeout = 5000');
      return callback(createFixedCostVatStore(sql));
    } finally {
      sql.close();
    }
  }
  // Apply the additive migration on startup after the main database creates the tables.
  withStore(() => {});
  return Object.fromEntries(['listFixedCosts', 'getFixedCost', 'saveFixedCost', 'deleteFixedCost'].map((method) =>
    [method, (...args) => withStore((store) => store[method](...args))]));
}

module.exports = { createFixedCostVatStore, fixedCostVatStoreForFile };
