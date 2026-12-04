'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readReceiptFields } = require('../src/receipt-ocr');

test('lecture facture : champs nommés, montant HTVA belge et contrôle TVA', () => {
  const mock = [
    'Fournisseur : Quincaillerie Démo SRL', 'Acheteur : Alex Finitions SRL',
    'Date de facture : 4/12/2026', 'Date d’échéance : 21/12/2026',
    'N° de facture : F-2026/981', 'Commande : 1234',
    'Total HTVA : 1 234,50 €', 'Total TVA : 259,25 €', 'Total TVAC : 1 493,75 €',
  ].join('\n');
  assert.deepEqual(readReceiptFields(mock, 'Alex Finitions SRL'), {
    fields: { supplier: 'Quincaillerie Démo SRL', day: '2026-12-04', invoice: 'F-2026/981', net: '1234,50' },
    gross: '1493,75',
    vatMismatch: false,
  });
  assert.equal(readReceiptFields(mock.replace('259,25', '74,07'), 'Alex Finitions SRL').vatMismatch, true);
});

test('lecture facture : néerlandais, à payer ignoré et ambiguïté préservée', () => {
  const mock = [
    'Groothandel Voorbeeld BV', 'Factuurnummer: 566-21', 'Factuurdatum: 04-12-2026',
    'Totaal excl. btw: EUR 40,00', 'Totaal incl. btw: EUR 48,40', 'Te betalen: EUR 10,00',
  ].join('\n');
  assert.deepEqual(readReceiptFields(mock), {
    fields: { supplier: 'Groothandel Voorbeeld BV', invoice: '566-21', day: '2026-12-04', net: '40,00' },
    gross: '48,40',
    vatMismatch: false,
  });
  assert.equal(readReceiptFields(mock + '\nTotaal excl. btw: EUR 45,00').fields.net, undefined);
  assert.deepEqual(readReceiptFields('Alex Finitions SRL\nDate d’échéance : 04/12/2026\nTotal TVAC : 121,00 €\nTotal HTVA : 100,00 USD').fields, {});
});


test('facture en deux colonnes : ne mélange pas l’acheteur, la date et le total TTC', () => {
  const mock = [
    'FACTUUR', 'Verkoper: Koper:', 'Marchand Fictif NV Client Particulier',
    'Factuurdatue 02/12/2026 Belgique', 'Factuurnummer: FICTIF-777',
    'Totaalbedrag incl. BTW', '€ 29,00',
    'Detail BTW Totaalbedrag € 816,99',
  ].join('\n');
  assert.deepEqual(readReceiptFields(mock), {
    fields: { supplier: 'Marchand Fictif NV', invoice: 'FICTIF-777', day: '2026-12-02' },
    gross: '816,99',
    vatMismatch: false,
  });
  assert.equal(readReceiptFields('Verkoper: Koper:\nFactuurnummer: FICTIF-777').fields.supplier, undefined);
});

test('lecture facture : référence libellée et paiement uniquement sur une mention explicite', () => {
  const mock = 'IKEA Referentie 1234567890\nFactuurnummer: FICTIF-201\nDetail BTW Totaalbedrag € 816,99\nBTW tarief Betaald';
  assert.deepEqual(readReceiptFields(mock), {
    fields: { invoice: 'FICTIF-201', reference: '1234567890', payment: 'Payé' },
    gross: '816,99',
    vatMismatch: false,
  });
  assert.equal(readReceiptFields(mock + '\nNiet betaald').fields.payment, undefined);
  assert.deepEqual(readReceiptFields('IKEA Referentie 12345\nOrder reference: 5480\nMontant payé'), { fields: {}, vatMismatch: false });
});

test('total TVAC sur plusieurs lignes : reconnu mais jamais copié dans le HTVA', () => {
  const mock = 'Totaalbedrag incl. BTW\n55,19\nTotaalbedrag: €\nMontant total/Total amount\n816,99\nBetaald';
  assert.deepEqual(readReceiptFields(mock), {
    fields: { payment: 'Payé' }, gross: '816,99', vatMismatch: false,
  });
  assert.equal(readReceiptFields(mock + '\nTotaalbedrag: 810,00').gross, undefined);
});
