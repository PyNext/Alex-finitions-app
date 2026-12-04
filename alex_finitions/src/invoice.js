'use strict';

const INVOICE_STATUSES = {
  brouillon: 'Brouillon',
  validee: 'Validée',
  payee: 'Payée',
};

// Arrêté royal n° 20 du 20 juillet 1970, annexe, tableau A, rubrique XXXI, § 1er, 5°.
const REDUCED_VAT_NOTICE =
  'En l’absence de contestation par écrit, dans un délai d’un mois à compter de la réception de la facture, ' +
  'le client est présumé reconnaître que (1) les travaux sont effectués à un bâtiment d’habitation dont la première ' +
  'occupation a eu lieu au cours d’une année civile qui précède d’au moins dix ans la date de la première facture ' +
  'relative à ces travaux, (2) qu’après l’exécution de ces travaux, l’habitation est utilisée, soit exclusivement ' +
  'soit à titre principal comme logement privé et (3) que ces travaux sont fournis et facturés à un consommateur final. ' +
  'Si au moins une de ces conditions n’est pas remplie, le taux normal de T.V.A. de 21 p.c. sera applicable et le client ' +
  'endossera, par rapport à ces conditions, la responsabilité quant au paiement de la taxe, des intérêts et des amendes dus.';

function reducedVatNoticeFromQuote(quote) {
  // Le devis n’a pas de champ dédié ; réutiliser la mention si elle a été ajoutée en texte libre.
  const normalize = (value) => value.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '');
  const expected = normalize(REDUCED_VAT_NOTICE);
  for (const value of [quote.remarks, quote.payment_conditions]) {
    const matches = String(value || '').matchAll(/En l[’']absence de contestation[\s\S]*?amendes dus\./giu);
    for (const [notice] of matches) {
      if (normalize(notice) === expected) return notice;
    }
  }
  return '';
}

function companyForInvoice(settings) {
  const keys = ['company_name', 'street', 'postal_code', 'city', 'country', 'vat_number', 'phone', 'email', 'iban'];
  return Object.fromEntries(keys.map((key) => [key, settings[key]]));
}

function invoiceStatusLabel(status) {
  return INVOICE_STATUSES[status] || status;
}

function paymentReference(number) {
  return `Facture ${number}`;
}

module.exports = { REDUCED_VAT_NOTICE, companyForInvoice, invoiceStatusLabel, paymentReference, reducedVatNoticeFromQuote };
