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
