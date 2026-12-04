'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const PDFDocument = require('pdfkit');
const { renderPdf } = require('../src/pdf');
const { formatMoney } = require('../src/format');

test('PDF devis : une longue description continue sans répéter ses prix ni perdre ses puces', async (t) => {
  const commands = [];
  const drawText = PDFDocument.prototype.text;
  t.mock.method(PDFDocument.prototype, 'text', function (value, ...args) {
    commands.push({ value: String(value), page: this.page });
    return drawText.call(this, value, ...args);
  });
  const description = ['Isolation du chantier'];
  for (let i = 1; i <= 30; i++) {
    description.push('', `${i}. Phase de travail`, `- Témoin ${i} : Préparation et protection des surfaces, pose et contrôle des finitions.`);
  }
  const pdf = await renderPdf({
    quote: {
      number: '2026-099', date: '2026-12-04', validity_days: 30,
      client_name: 'Client fictif', payment_conditions: 'Solde en fin de chantier.', remarks: 'Accès à convenir.',
    },
    settings: { company_name: 'Société démo' },
    lines: [
      { line_type: 'poste', description: description.join('\n'), quantity_milli: 1000, unit: 'u', unit_price_cents: 1850000, vat_rate: 6 },
      { line_type: 'poste', description: 'Chape', quantity_milli: 1000, unit: 'u', unit_price_cents: 42000, vat_rate: 21, is_optional: 1 },
    ],
  });
  assert.match(pdf.toString('latin1'), /\/BaseFont\s+\/[A-Z]+\+Montserrat-Regular/);
  assert.match(pdf.toString('latin1'), /\/BaseFont\s+\/[A-Z]+\+Montserrat-Bold/);
  const pages = commands.filter((c) => c.value === 'Description').map((c) => c.page);
  assert.ok(pages.length > 1, 'l’en-tête du tableau doit réapparaître sur la suite');
  const first = commands.find((c) => c.value.startsWith('Témoin 1 :'));
  const last = commands.find((c) => c.value.startsWith('Témoin 30 :'));
  assert.ok(first && last);
  assert.notEqual(first.page, last.page, 'le poste doit traverser un saut de page');
  assert.equal(commands.filter((c) => c.page === first.page && c.value === formatMoney(1850000)).length, 2);
  const summary = commands.findIndex((c) => c.value === 'Taux TVA');
  assert.ok(summary > 0);
  assert.equal(commands.slice(0, summary).filter((c) => c.value === formatMoney(1850000)).length, 2,
    'prix unitaire et total sur le poste, sans répétition avant le tableau TVA');
  assert.equal(commands.filter((c) => c.value === '•').length, 30);
  assert.ok(commands.some((c) => c.value === '(' + formatMoney(42000) + ')'));
  assert.ok(commands.some((c) => c.value === formatMoney(1961000)));
  const notes = commands.find((c) => c.value === 'Conditions particulières');
  const signature = commands.find((c) => c.value === 'Pour le client');
  assert.ok(notes && signature);
  assert.equal(notes.page, signature.page);
});
