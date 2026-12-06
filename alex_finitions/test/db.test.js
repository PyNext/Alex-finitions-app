'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('../src/db');

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alex-finitions-'));
  db.openDatabase(dir);
  return dir;
}

test('réglages préremplis, dont l\'IBAN', () => {
  tempDb();
  const settings = db.getSettings();
  assert.equal(settings.company_name, 'Alex Finitions SRL');
  assert.equal(settings.street, 'Excelsiorlaan 10');
  assert.equal(settings.postal_code, '1930');
  assert.equal(settings.city, 'Zaventem');
  assert.equal(settings.vat_number, 'BE0800478939');
  assert.equal(settings.phone, '+32 491 88 84 24');
  assert.equal(settings.email, 'alexfinitions@gmail.com');
  assert.equal(settings.iban, 'BE10 0689 4825 0304');
  assert.equal(settings.logo_path, '');
  db.closeDatabase();
});

test('numéros, duplication et client supprimé', () => {
  tempDb();
  const clientId = db.createClient({
    name: 'Sophie Lambert',
    vat_number: '',
    email: 'sophie.lambert@example.com',
    phone: '+32 470 11 22 33',
    billing_address: 'Avenue des Cerisiers 18',
    jobsite_address: 'Rue du Bourdon 7',
  });
  const now = '2026-12-03T00:00:00.000Z';
  const quote = {
    date: '2026-12-03',
    validity_days: 30,
    reference: 'Salon',
    responsable: 'Alexandre Gafanhao',
    client_id: clientId,
    client_name: 'Sophie Lambert',
    client_vat: '',
    client_email: 'sophie.lambert@example.com',
    client_phone: '',
    client_billing_address: 'Avenue des Cerisiers 18',
    jobsite_address: 'Rue du Bourdon 7',
    default_vat_rate: 21,
    payment_conditions: 'Acompte',
    remarks: '',
    status: 'brouillon',
    created_at: now,
    updated_at: now,
  };
  const firstId = db.withTransaction(() => {
    const id = db.insertQuote({ ...quote, number: db.nextNumber(2026) });
    db.replaceLines(id, [
      { line_type: 'titre', description: 'Peinture', quantity_milli: 0, unit: '', unit_price_cents: 0, vat_rate: 21 },
      { line_type: 'poste', description: 'Murs', quantity_milli: 42000, unit: 'm²', unit_price_cents: 1500, vat_rate: 6 },
    ]);
    return id;
  });
  assert.equal(db.getQuote(firstId).number, '2026-001');

  const copyId = db.withTransaction(() => {
    const source = db.getQuote(firstId);
    const id = db.insertQuote({
      ...quote,
      number: db.nextNumber(2026),
      date: '2026-12-03',
      status: 'brouillon',
      reference: source.reference,
    });
    db.replaceLines(id, db.getLines(firstId));
    return id;
  });
  assert.equal(db.getQuote(copyId).number, '2026-002');
  assert.equal(db.getLines(copyId).length, 2);

  db.deleteClient(clientId);
  const kept = db.getQuote(firstId);
  assert.equal(kept.client_id, null);
  assert.equal(kept.client_name, 'Sophie Lambert');
  db.closeDatabase();
});

test('migration frais fixes : conserve les clients et les charges entre deux démarrages', () => {
  const dir = tempDb();
  const id = db.createClient({ name: 'Client avant migration' });
  db.closeDatabase();
  // Recreate the schema state of the prior release without touching existing business rows.
  const { DatabaseSync } = require('node:sqlite');
  const old = new DatabaseSync(path.join(dir, 'app.db'));
  old.exec('DROP TABLE fixed_costs');
  old.close();
  db.openDatabase(dir);
  assert.equal(db.getClient(id).name, 'Client avant migration');
  assert.deepEqual(db.listFixedCosts(), []);
  db.saveFixedCost({ title: 'Assurance', amount_cents: 50000, frequency: 'an' });
  db.closeDatabase();
  db.openDatabase(dir);
  assert.equal(db.listFixedCosts()[0].amount_cents, 50000);
  assert.equal(db.getClient(id).name, 'Client avant migration');
  db.closeDatabase();
});

test('migration TVA : conserve les données et le montant par trimestre après redémarrage', () => {
  const dir = tempDb();
  const id = db.createClient({ name: 'Client conservé' });
  db.saveFixedCost({ title: 'Assurance', amount_cents: 50000, frequency: 'an' });
  db.closeDatabase();
  const { DatabaseSync } = require('node:sqlite');
  const old = new DatabaseSync(path.join(dir, 'app.db'));
  old.exec('DROP TABLE dashboard_purchase_vat');
  old.close();
  db.openDatabase(dir);
  assert.equal(db.getDashboardPurchaseVat('2026-10-01'), null);
  db.setDashboardPurchaseVat('2026-10-01', 0);
  db.setDashboardPurchaseVat('2027-01-01', 42050);
  db.closeDatabase();
  db.openDatabase(dir);
  assert.equal(db.getClient(id).name, 'Client conservé');
  assert.equal(db.listFixedCosts()[0].amount_cents, 50000);
  assert.equal(db.getDashboardPurchaseVat('2026-10-01'), 0);
  assert.equal(db.getDashboardPurchaseVat('2027-01-01'), 42050);
  db.setDashboardPurchaseVat('2027-01-01', null);
  assert.equal(db.getDashboardPurchaseVat('2027-01-01'), null);
  assert.equal(db.getDashboardPurchaseVat('2026-10-01'), 0);
  db.closeDatabase();
});
