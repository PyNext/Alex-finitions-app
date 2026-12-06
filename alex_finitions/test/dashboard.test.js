'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { monthlyReceipts } = require('../src/dashboard');

test('encaissements par mois de paiement, sur six mois à cheval sur deux années', () => {
  const fixtures = [
    { id: 1, status: 'payee', date: '2026-10-12', paid_on: '2027-01-03' },
    { id: 2, status: 'payee', date: '2026-12-05', paid_on: '2027-01-20' },
    { id: 3, status: 'payee', date: '2026-10-12', paid_on: '2026-12-03' },
    { id: 4, status: 'payee', paid_on: '2026-07-31' },
    { id: 5, status: 'validee', paid_on: '2027-01-01' },
    { id: 6, status: 'brouillon' },
    { id: 7, status: 'payee', paid_on: '2027-01-21' },
    { id: 8, status: 'payee', paid_on: null },
    { id: 9, status: 'payee', paid_on: '2026-11-31' },
  ];
  const months = monthlyReceipts(fixtures, '2027-01-20', (id) => {
    assert.ok(id <= 3, 'ne charge les lignes que des factures éligibles');
    return { tvac: [10600, 12100, 5000][id - 1], htva: [10000, 10000, 4500][id - 1] };
  });
  assert.equal(months[0].label, 'août 2026');
  assert.equal(months[5].label, 'janvier 2027');
  assert.equal(months[5].htva, 20000);
  assert.deepEqual(months.map(({ cents, count }) => [cents, count]), [
    [0, 0], [0, 0], [0, 0], [0, 0], [5000, 1], [22700, 2],
  ]);
});

test('TVA sur la date de facture, avec ou sans paiement, seulement depuis le début du trimestre', () => {
  const { vatQuarter, estimateVat } = require('../src/dashboard');
  const period = vatQuarter('2027-01-20');
  assert.deepEqual(period, { from: '2027-01-01', to: '2027-03-31', today: '2027-01-20', label: 'T1 2027' });
  assert.equal(vatQuarter('2027-12-31').to, '2027-12-31');
  const invoices = [
    { id: 1, status: 'validee', date: period.from },
    { id: 2, status: 'payee', date: period.today, paid_on: '2027-02-01' },
    { id: 3, status: 'brouillon', date: period.today },
    { id: 4, status: 'payee', date: '2026-12-31', paid_on: period.today },
    { id: 5, status: 'validee', date: '2027-01-21' },
    { id: 6, status: 'validee', date: '2027-01-00' },
  ];
  const sum = (id) => {
    assert.ok(id === 1 || id === 2);
    return id === 1 ? { vat6: 600, vat21: 2100 } : { vat6: 1200, vat21: 0 };
  };
  const estimate = (purchases) => estimateVat(invoices, period, sum, purchases);
  assert.deepEqual(estimate(null), { period, sales: 3900, purchases: null, balance: null });
  assert.equal(estimate(0).balance, 3900);
  assert.equal(estimate(3900).balance, 0);
  assert.equal(estimate(4200).balance, -300);
});

test('TVA achat : distingue inconnu, zéro confirmé et montant invalide', () => {
  const { readPurchaseVat } = require('../src/dashboard');
  assert.deepEqual(readPurchaseVat(''), { cents: null });
  assert.deepEqual(readPurchaseVat('0'), { cents: 0 });
  assert.deepEqual(readPurchaseVat(' 12,40 '), { cents: 1240 });
  assert.deepEqual(readPurchaseVat('12.40'), { cents: 1240 });
  for (const invalid of [undefined, ['0'], '-', '-1', '+', '1e4', '2,754', '10000000']) {
    assert.ok(readPurchaseVat(invalid).error);
  }
});
