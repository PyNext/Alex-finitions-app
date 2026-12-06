'use strict';

const { DatabaseSync } = require('node:sqlite');

function createFixedCostVatStore(sql) {
  // The existing application migration creates fixed_costs before this store starts.
  if (!sql.prepare('PRAGMA table_info(fixed_costs)').all().some(({ name }) => name === 'vat_basis')) {
    sql.exec(`ALTER TABLE fixed_costs ADD COLUMN vat_basis TEXT NOT NULL DEFAULT 'non_precise'
      CHECK (vat_basis IN ('non_precise', 'htva', 'tvac', 'sans_tva'))`);
  }

  const columns = 'id, title, amount_cents, frequency, vat_basis';
  const list = sql.prepare(`SELECT ${columns} FROM fixed_costs ORDER BY id`);
  const get = sql.prepare(`SELECT ${columns} FROM fixed_costs WHERE id = ?`);
  const insert = sql.prepare('INSERT INTO fixed_costs (title, amount_cents, frequency, vat_basis) VALUES (?, ?, ?, ?)');
  const update = sql.prepare('UPDATE fixed_costs SET title = ?, amount_cents = ?, frequency = ?, vat_basis = COALESCE(?, vat_basis) WHERE id = ?');
  const remove = sql.prepare('DELETE FROM fixed_costs WHERE id = ?');

  return {
    listFixedCosts: () => list.all().map((row) => ({ ...row })),
    getFixedCost: (id) => { const row = get.get(id); return row ? { ...row } : null; },
    saveFixedCost({ title, amount_cents, frequency, vat_basis }, id = null) {
      return (id === null
        ? insert.run(title, amount_cents, frequency, vat_basis ?? 'non_precise')
        : update.run(title, amount_cents, frequency, vat_basis ?? null, id)).changes === 1;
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
