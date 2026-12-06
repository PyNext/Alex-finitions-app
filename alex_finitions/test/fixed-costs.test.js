'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { monthlyCost, readFixedCost, fixedCostVatCents } = require('../src/fixed-costs');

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
    { title: 'Assurance', amount_cents: 123456, frequency: 'an', vat_basis: 'non_precise', vat_rate_bps: null });
  for (const [amount, frequency] of [['', 'mois'], ['-1', 'mois'], ['0', 'an'], ['100', 'semaine'], ['1e4', 'an'], ['500', '__proto__']]) {
    assert.ok(readFixedCost({ title: 'Assurance', amount, frequency }).errors.length);
  }
  assert.ok(readFixedCost({ title: '', amount: '10', frequency: 'mois' }).errors.length);
});

test('frais fixes : type et taux requis à la validation, sans conversion du montant enregistré', () => {
  const post = { title: 'Essai', amount: '59,95', frequency: 'mois' };
  const withoutVat = readFixedCost({ ...post, vat_basis: 'sans_tva' }, {}, true);
  assert.deepEqual(withoutVat.errors, []);
  assert.equal(withoutVat.cost.vat_rate_bps, 0);
  for (const vat_basis of ['htva', 'tvac']) {
    const { cost, errors } = readFixedCost({ ...post, vat_basis, vat_rate: '21' }, {}, true);
    assert.deepEqual(errors, []);
    assert.equal(cost.vat_basis, vat_basis);
    assert.equal(cost.vat_rate_bps, 2100);
    assert.equal(cost.amount_cents, 5995);
    for (const vat_rate of ['', '0', '101', '-1', '21%%', ['6', '21']]) {
      assert.ok(readFixedCost({ ...post, vat_basis, vat_rate }, {}, true).errors.length);
    }
  }
  assert.equal(readFixedCost(post, { vat_basis: 'tvac', vat_rate_bps: 2100 }).cost.vat_rate_bps, 2100);
  for (const vat_basis of [undefined, '', 'non_precise', '6%', '__proto__', ['tvac', 'htva']]) {
    assert.ok(readFixedCost({ ...post, vat_basis }, {}, true).errors.length);
  }
});

test('TVA du poste : différence entre appliquer le taux sur le HTVA et extraire du TVAC', () => {
  assert.equal(fixedCostVatCents({ vat_basis: 'htva', vat_rate_bps: 2100, amount_cents: 5000 }), 1050);
  assert.equal(fixedCostVatCents({ vat_basis: 'tvac', vat_rate_bps: 2100, amount_cents: 6050 }), 1050);
  assert.equal(fixedCostVatCents({ vat_basis: 'sans_tva', amount_cents: 18938 }), 0);
  assert.equal(fixedCostVatCents({ vat_basis: 'htva', vat_rate_bps: null, amount_cents: 5000 }), null);
});
