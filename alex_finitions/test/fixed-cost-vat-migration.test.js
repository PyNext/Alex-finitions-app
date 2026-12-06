'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { createFixedCostVatStore } = require('../src/fixed-cost-vat-store');

test('migration TVA des frais fixes : aucun montant changé, choix conservé au redémarrage', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batibot-costbasis-'));
  const location = path.join(dir, 'app.db');
  let sql = new DatabaseSync(location);
  t.after(() => { sql.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  sql.exec(`CREATE TABLE fixed_costs (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    frequency TEXT NOT NULL
  );
  INSERT INTO fixed_costs VALUES (1, 'Abonnement démo', 3995, 'mois');`);
  let db = createFixedCostVatStore(sql);
  assert.deepEqual(db.getFixedCost(1), {
    id: 1, title: 'Abonnement démo', amount_cents: 3995, frequency: 'mois', vat_basis: 'non_precise', vat_rate_bps: null,
  });
  assert.throws(() => db.saveFixedCost({ ...db.getFixedCost(1), vat_basis: 'taux_inventé' }, 1), /CHECK constraint/);
  db.saveFixedCost({ ...db.getFixedCost(1), vat_basis: 'tvac', vat_rate_bps: 2100 }, 1);
  sql.close();
  sql = new DatabaseSync(location);
  db = createFixedCostVatStore(sql);
  assert.equal(db.getFixedCost(1).vat_basis, 'tvac');
  db.saveFixedCost({ title: 'Abonnement démo', amount_cents: 3995, frequency: 'mois' }, 1);
  assert.equal(db.getFixedCost(1).vat_basis, 'tvac');
  assert.equal(db.getFixedCost(1).amount_cents, 3995);
  assert.equal(db.getFixedCost(1).vat_rate_bps, 2100);
  db.saveFixedCost({ ...db.getFixedCost(1), vat_invoice_date: '2026-10-31' },1);
  assert.equal(createFixedCostVatStore(sql).getFixedCost(1).vat_invoice_date, '2026-10-31');
  db.saveFixedCost({ ...db.getFixedCost(1), vat_invoice_date: null },1);
  assert.equal(db.getFixedCost(1).vat_invoice_date, undefined);
  assert.throws(() => db.saveFixedCost({ ...db.getFixedCost(1), vat_rate_bps: 10001 }, 1), /CHECK constraint/);
});
