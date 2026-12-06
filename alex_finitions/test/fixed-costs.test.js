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
    { title: 'Assurance', amount_cents: 123456, frequency: 'an', vat_basis: 'non_precise' });
  for (const [amount, frequency] of [['', 'mois'], ['-1', 'mois'], ['0', 'an'], ['100', 'semaine'], ['1e4', 'an'], ['500', '__proto__']]) {
    assert.ok(readFixedCost({ title: 'Assurance', amount, frequency }).errors.length);
  }
  assert.ok(readFixedCost({ title: '', amount: '10', frequency: 'mois' }).errors.length);
});

test('frais fixes : type de TVA facultatif, validé, sans conversion de montant', () => {
  const post = { title: 'Essai', amount: '59,95', frequency: 'mois' };
  for (const vat_basis of ['non_precise', 'htva', 'tvac', 'sans_tva']) {
    const { cost, errors } = readFixedCost({ ...post, vat_basis });
    assert.deepEqual(errors, []);
    assert.equal(cost.vat_basis, vat_basis);
    assert.equal(cost.amount_cents, 5995);
  }
  assert.equal(readFixedCost(post, 'tvac').cost.vat_basis, 'tvac');
  for (const vat_basis of ['', '6%', '__proto__', ['tvac', 'htva']]) {
    assert.ok(readFixedCost({ ...post, vat_basis }).errors.length);
  }
});
