'use strict';

const { SaxesParser } = require('saxes');

const UBL = 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2';
const CBC = 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2';
const CAC = 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2';
const MAX_BYTES = 2 * 1024 * 1024;
const root = UBL + '|Invoice';
const basic = local => CBC + '|' + local;
const aggregate = local => CAC + '|' + local;
const total = aggregate('LegalMonetaryTotal');
const supplier = aggregate('AccountingSupplierParty') + '/' + aggregate('Party');
const fields = new Map([
  [basic('ID'), 'number'], [basic('IssueDate'), 'date'], [basic('DocumentCurrencyCode'), 'currency'],
  [supplier + '/' + aggregate('PartyLegalEntity') + '/' + basic('RegistrationName'), 'sellerLegal'],
  [supplier + '/' + aggregate('PartyName') + '/' + basic('Name'), 'sellerTrade'],
  [total + '/' + basic('TaxExclusiveAmount'), 'excludingTax'],
  [total + '/' + basic('TaxInclusiveAmount'), 'includingTax'],
  [aggregate('TaxTotal') + '/' + basic('TaxAmount'), 'tax'],
]);
function cleanText(value) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim() : '';
}
function safeDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const millis = Date.parse(value);
  return Number.isFinite(millis) && new Date(millis).toISOString().slice(0, 10) === value ? value : '';
}
function readInvoice(bytes) {
  if (!bytes?.length || bytes.length > MAX_BYTES) return null;
  try {
    const xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const parser = new SaxesParser({ xmlns: true });
    const tags = [];
    const captures = new Map();
    let seenRoot = false;
    let active;
    const reject = () => { throw new Error('Unsupported invoice XML'); };
    parser.on('error', reject);
    parser.on('doctype', reject);
    parser.on('opentag', tag => {
      const current = tag.uri + '|' + tag.local;
      if (tags.length === 0) {
        if (seenRoot || current !== root) return reject();
        seenRoot = true;
      }
      if (active || tags.length >= 50) return reject();
      tags.push(current);
      const key = fields.get(tags.slice(1).join('/'));
      if (key) active = { key, text: '', currency: tag.attributes.currencyID?.value || '' };
    });
    function append(value) {
      if (!active) return;
      if (active.text.length + value.length > 512) return reject();
      active.text += value;
    }
    parser.on('text', append);
    parser.on('cdata', append);
    parser.on('closetag', () => {
      if (active) {
        const { key, text, currency } = active;
        const values = captures.get(key) || [];
        if (values.length >= 8) return reject();
        values.push({ text: cleanText(text), currency });
        captures.set(key, values);
        active = undefined;
      }
      tags.pop();
    });
    parser.write(xml).close();
    if (!seenRoot) return null;
    const one = key => {
      const values = captures.get(key);
      return values?.length === 1 ? values[0].text : '';
    };
    const number = one('number');
    const supplierName = one('sellerLegal') || one('sellerTrade');
    const date = safeDate(one('date'));
    const currency = one('currency');
    if (!number || !supplierName || !date || !/^[A-Z]{3}$/.test(currency)) return null;
    const amount = key => {
      const candidates = (captures.get(key) || []).filter(value => value.currency === currency);
      if (candidates.length !== 1 || !/^-?\d{1,15}(?:\.\d{1,4})?$/.test(candidates[0].text)) return null;
      return candidates[0].text;
    };
    return { number, supplierName, date, currency, excludingTax: amount('excludingTax'), tax: amount('tax'), includingTax: amount('includingTax') };
  } catch { return null; }
}

module.exports = { MAX_BYTES, readInvoice, safeDate };
