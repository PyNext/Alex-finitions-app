'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseDecimal,
  formatMoney,
  formatQtyInput,
  saleFromMargin,
  marginFromSale,
  summarize,
  addDays,
  formatDate,
  ingressBase,
  NBSP,
} = require('../src/format');

test('montants belges', () => {
  assert.equal(parseDecimal('1 234,56', 2), 123456);
  assert.equal(parseDecimal('1234.56', 2), 123456);
  assert.equal(parseDecimal('1.234,56', 2), 123456);
  assert.equal(parseDecimal('15,5', 2), 1550);
  assert.equal(parseDecimal('', 2), 0);
  assert.equal(parseDecimal('abc', 2), null);
  assert.equal(formatMoney(123456), `1${NBSP}234,56${NBSP}€`);
  assert.equal(formatMoney(48676), `486,76${NBSP}€`);
});

test('quantités', () => {
  assert.equal(parseDecimal('12,5', 3), 12500);
  assert.equal(parseDecimal('1.000', 3), 1000);
  assert.equal(parseDecimal('42', 3), 42000);
  assert.equal(formatQtyInput(42000), '42');
  assert.equal(formatQtyInput(12500), '12,5');
});

test('prix de vente = achat × (1 + marge)', () => {
  assert.equal(saleFromMargin(750, 10000), 1500);
  assert.equal(saleFromMargin(800, 8750), 1500);
  assert.equal(saleFromMargin(2200, 5000), 3300);
  assert.equal(saleFromMargin(640, 5625), 1000);
  assert.equal(marginFromSale(750, 1550), 10667);
});

test('totaux du devis exemple, TVA par taux et acompte', () => {
  const lines = [
    { line_type: 'titre', description: 'Travaux' },
    { line_type: 'poste', quantity_milli: 42000, unit_price_cents: 1500, vat_rate: 6 },
    { line_type: 'poste', quantity_milli: 18000, unit_price_cents: 1500, vat_rate: 6 },
    { line_type: 'texte', description: 'note' },
    { line_type: 'poste', quantity_milli: 12500, unit_price_cents: 3300, vat_rate: 21 },
    { line_type: 'poste', quantity_milli: 14000, unit_price_cents: 1000, vat_rate: 21 },
  ];
  const totals = summarize(lines);
  assert.equal(totals.base6, 90000);
  assert.equal(totals.vat6, 5400);
  assert.equal(totals.base21, 55250);
  assert.equal(totals.vat21, 11603);
  assert.equal(totals.htva, 145250);
  assert.equal(totals.tvac, 162253);
  assert.equal(totals.acompte, 48676);
  assert.equal(formatMoney(totals.htva), `1${NBSP}452,50${NBSP}€`);
  assert.equal(formatMoney(totals.tvac), `1${NBSP}622,53${NBSP}€`);
  assert.equal(formatMoney(totals.acompte), `486,76${NBSP}€`);
});

test('dates belges et validité de 30 jours', () => {
  assert.equal(formatDate('2026-12-03'), '03/12/2026');
  assert.equal(addDays('2026-12-03', 30), '2027-01-02');
  assert.equal(addDays('2026-08-12', 30), '2026-09-11');
});

test('préfixe ingress', () => {
  const token = 'a'.repeat(32);
  assert.equal(ingressBase(`/api/hassio_ingress/${token}`, true), `/api/hassio_ingress/${token}`);
  assert.equal(ingressBase(`/api/hassio_ingress/${token}/`, true), `/api/hassio_ingress/${token}`);
  assert.equal(ingressBase(`/api/hassio_ingress/${token}`, false), '');
  assert.equal(ingressBase('https://example.test', true), '');
  assert.equal(ingressBase('/api/hassio_ingress/../etc', true), '');
  const real = `ab_cd-${'e'.repeat(20)}-f`;
  assert.equal(ingressBase(`/api/hassio_ingress/${real}`, true), `/api/hassio_ingress/${real}`);
});
