'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { monthlyCost, readFixedCost } = require('../src/fixed-costs');

test('frais fixes : conversion en mois et seul arrondi du total', () => {
  assert.equal(monthlyCost([]), 0);
  assert.equal(monthlyCost([
    { amount_cents: 5000, frequency: 'mois' },
    { amount_cents: 90000, frequency: 'trimestre' },
    { amount_cents: 120000, frequency: 'an' },
  ]), 45000);
  assert.equal(monthlyCost(Array.from({ length: 3 }, () => ({ amount_cents: 5, frequency: 'an' }))), 1);
});

test('frais fixes : montant belge, validation des fréquences et des montants', () => {
  assert.deepEqual(readFixedCost({ title: '  Assurance ', amount: '1 234,56', frequency: 'an' }).cost,
    { title: 'Assurance', amount_cents: 123456, frequency: 'an' });
  for (const [amount, frequency] of [['', 'mois'], ['-1', 'mois'], ['0', 'an'], ['100', 'semaine'], ['1e4', 'an'], ['500', '__proto__']]) {
    assert.ok(readFixedCost({ title: 'Assurance', amount, frequency }).errors.length);
  }
  assert.ok(readFixedCost({ title: '', amount: '10', frequency: 'mois' }).errors.length);
});
