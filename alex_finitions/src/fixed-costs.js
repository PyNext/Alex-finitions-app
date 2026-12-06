'use strict';

const { cleanText, divRound, parseDecimal } = require('./format');
const periods = Object.freeze({ mois: 1, trimestre: 3, an: 12 });
const vatBases = Object.freeze({
  non_precise: 'Non précisé',
  htva: 'HTVA',
  tvac: 'TVAC',
  sans_tva: 'Sans TVA',
});

const suggestions = [
  ['telephone', 'Téléphone / internet', 'mois'],
  ['depot', 'Dépôt / entrepôt', 'mois'],
  ['utilities', 'Électricité / eau du dépôt', 'mois'],
  ['camionnette', 'Renting / leasing camionnette', 'mois'],
  ['vehicule', 'Assurance véhicule', 'an'],
  ['circulation', 'Taxe de circulation', 'an'],
  ['rc', 'Assurance RC professionnelle', 'an'],
  ['outillage', 'Assurance outillage', 'an'],
  ['comptable', 'Honoraires comptables', 'mois'],
  ['logiciels', 'Logiciels / abonnements', 'mois'],
  ['banque', 'Frais bancaires', 'mois'],
  ['xerius', 'Cotisations sociales Xerius', 'trimestre'],
  ['rh', 'Secrétariat social', 'mois'],
  ['salaires', 'Salaires et charges récurrents', 'mois'],
];

function monthlyCost(costs) {
  // Convert to annual cents first, then round the monthly result once.
  const annual = costs.reduce((total, cost) => total + cost.amount_cents * (12 / periods[cost.frequency]), 0);
  return divRound(annual, 12);
}

function readFixedCost(body, existingVatBasis = 'non_precise') {
  const title = typeof body.title === 'string' ? cleanText(body.title) : '';
  const amount = typeof body.amount === 'string' ? body.amount.slice(0, 60) : '';
  const amount_cents = parseDecimal(amount, 2);
  const frequency = typeof body.frequency === 'string' ? body.frequency : '';
  const vat_basis = body.vat_basis === undefined ? existingVatBasis : body.vat_basis;
  const validVatBasis = typeof vat_basis === 'string' && Object.hasOwn(vatBases, vat_basis);
  const errors = [];
  if (!title || title.length > 100) errors.push('Indique un libellé de 1 à 100 caractères.');
  if (!Number.isSafeInteger(amount_cents) || amount_cents <= 0 || amount_cents > 999999999)
    errors.push('Indique un montant supérieur à 0 € et inférieur à 10 000 000 €.');
  if (!Object.hasOwn(periods, frequency)) errors.push('Choisis une fréquence : mois, trimestre ou an.');
  if (!validVatBasis) errors.push('Choisis HTVA, TVAC, Sans TVA ou Non précisé.');
  return {
    errors,
    fields: { title, amount, frequency, vat_basis: validVatBasis ? vat_basis : 'non_precise' },
    cost: { title, amount_cents, frequency, vat_basis },
  };
}

module.exports = { monthlyCost, readFixedCost, suggestions, vatBases };
