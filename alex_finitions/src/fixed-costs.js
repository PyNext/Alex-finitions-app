'use strict';

const { cleanText, divRound, formatFixed, parseDecimal, isValidISODate } = require('./format');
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

function fixedCostVatCents({ vat_basis, vat_rate_bps, amount_cents }) {
  if (vat_basis === 'sans_tva') return 0;
  if (!Number.isInteger(vat_rate_bps) || vat_rate_bps <= 0 || !['htva', 'tvac'].includes(vat_basis)) return null;
  return divRound(amount_cents * vat_rate_bps, vat_basis === 'tvac' ? 10000 + vat_rate_bps : 10000);
}

function readFixedCost(body, existing = {}, requireVat = false) {
  const title = typeof body.title === 'string' ? cleanText(body.title) : '';
  const amount = typeof body.amount === 'string' ? body.amount.slice(0, 60) : '';
  const amount_cents = parseDecimal(amount, 2);
  const frequency = typeof body.frequency === 'string' ? body.frequency : '';
  const legacy = !requireVat && body.vat_basis === undefined && body.vat_rate === undefined;
  const vat_basis = legacy ? (existing.vat_basis ?? 'non_precise') : body.vat_basis;
  const validVatBasis = typeof vat_basis === 'string' && Object.hasOwn(vatBases, vat_basis)
    && (legacy || vat_basis !== 'non_precise');
  const rateInput = legacy && Number.isInteger(existing.vat_rate_bps)
    ? formatFixed(existing.vat_rate_bps, 2, { trim: true })
    : typeof body.vat_rate === 'string' ? body.vat_rate.trim().slice(0, 20) : '';
  const rate = /^[0-9]{1,3}(?:[.,][0-9]{1,2})?$/.test(rateInput) ? parseDecimal(rateInput, 2) : null;
  const taxed = vat_basis === 'htva' || vat_basis === 'tvac';
  const vat_rate_bps = vat_basis === 'sans_tva' ? 0 : taxed ? rate : null;
  const anchor = body.vat_month;
  const vat_month = anchor === undefined ? existing.vat_month : /^[1-9]$|^1[0-2]$/.test(anchor) && typeof anchor === 'string' ? Number(anchor) : null;
  const rawDate = body.vat_invoice_date;
  const validDate = isValidISODate(rawDate) && rawDate >= '2000-01-01' && rawDate <= '2100-12-31';
  const vat_invoice_date = rawDate === undefined ? existing.vat_invoice_date : validDate ? rawDate : null;
  const rawBankDay = body.bank_day;
  const validBankDay = typeof rawBankDay==='string' && /^(?:[1-9]|[12][0-9]|3[01])$/.test(rawBankDay);
  const bank_day = rawBankDay === undefined ? undefined : validBankDay ? Number(rawBankDay) : null;
  const rawVariable = body.variable_amount;
  const variable_amount = rawVariable==='1' ? 1 : rawVariable==='0' ? 0 : undefined;
  const errors = [];
  if (rawVariable!==undefined&&variable_amount===undefined) errors.push('Choisis un montant stable ou variable.');
  if (rawBankDay !== undefined && rawBankDay !== '' && !validBankDay) errors.push('Indique un jour de prélèvement entre 1 et 31.');
  if (rawDate !== undefined && rawDate !== '' && !validDate) errors.push('Indique une date de facture valide.');
  if (!title || title.length > 100) errors.push('Indique un libellé de 1 à 100 caractères.');
  if (!Number.isSafeInteger(amount_cents) || amount_cents <= 0 || amount_cents > 999999999)
    errors.push('Indique un montant supérieur à 0 € et inférieur à 10 000 000 €.');
  if (!Object.hasOwn(periods, frequency)) errors.push('Choisis une fréquence : mois, trimestre ou an.');
  if (anchor !== undefined && anchor !== '' && !vat_month) errors.push('Choisis un mois d’échéance valide.');
  if (!validVatBasis) errors.push('Choisis le type de montant : HTVA, TVAC ou Sans TVA.');
  if (!legacy && taxed && (!Number.isInteger(rate) || rate <= 0 || rate > 10000)) {
    errors.push('Indique le taux de TVA figurant sur la facture.');
  }
  return {
    errors,
    fields: { title, amount, frequency, vat_basis: validVatBasis ? vat_basis : '', vat_rate: rateInput, vat_month, vat_invoice_date, bank_day: bank_day === undefined ? existing.bank_day : bank_day, bank_latest_date: existing.bank_latest_date, variable_amount: variable_amount ?? existing.variable_amount },
    cost: { title, amount_cents, frequency, vat_basis, vat_rate_bps, ...(vat_month === undefined ? {} : { vat_month }), ...(vat_invoice_date === undefined ? {} : { vat_invoice_date }), ...(bank_day === undefined ? {} : { bank_day }), ...(variable_amount===undefined?{}:{variable_amount}) },
  };
}

module.exports = { monthlyCost, readFixedCost, suggestions, vatBases, fixedCostVatCents };
