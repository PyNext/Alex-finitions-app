'use strict';

const { SaxesParser } = require('saxes');

const UBL = 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2';
const CBC = 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2';
const CAC = 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2';
const MAX_BYTES = 2 * 1024 * 1024;
const root = UBL + '|Invoice';
const creditRoot = 'urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2|CreditNote';
const basic = local => CBC + '|' + local;
const aggregate = local => CAC + '|' + local;
const jobPaths = [
  aggregate('ProjectReference')+'/'+basic('ID'), basic('BuyerReference'),
  aggregate('OrderReference')+'/'+basic('ID'),
];
const pdfPath = ['AdditionalDocumentReference','Attachment'].map(aggregate).join('/')+'/'+basic('EmbeddedDocumentBinaryObject');
const lineFields = new Map([
  [aggregate('Item')+'/'+basic('Name'),'name'],
  [aggregate('Item')+'/'+basic('Description'),'description'],
  [basic('InvoicedQuantity'),'quantity'], [basic('CreditedQuantity'),'quantity'],
  [basic('LineExtensionAmount'),'net'],
]);
const lineTypes = new Set(['InvoiceLine','CreditNoteLine'].map(aggregate));
const total = aggregate('LegalMonetaryTotal');
const supplier = aggregate('AccountingSupplierParty') + '/' + aggregate('Party');
const buyer = aggregate('AccountingCustomerParty') + '/' + aggregate('Party');
const fields = new Map([
  [basic('ID'), 'number'], [basic('IssueDate'), 'date'], [basic('DocumentCurrencyCode'), 'currency'],
  [supplier + '/' + aggregate('PartyLegalEntity') + '/' + basic('RegistrationName'), 'sellerLegal'],
  [supplier + '/' + aggregate('PartyName') + '/' + basic('Name'), 'sellerTrade'],
  [supplier + '/' + aggregate('PartyTaxScheme') + '/' + basic('CompanyID'), 'sellerTax'],
  [supplier + '/' + aggregate('PartyLegalEntity') + '/' + basic('CompanyID'), 'sellerId'],
  [supplier + '/' + basic('EndpointID'), 'sellerEndpoint'],
  [buyer + '/' + aggregate('PartyLegalEntity') + '/' + basic('RegistrationName'), 'buyerLegal'],
  [buyer + '/' + aggregate('PartyName') + '/' + basic('Name'), 'buyerTrade'],
  [buyer + '/' + aggregate('PartyTaxScheme') + '/' + basic('CompanyID'), 'buyerTax'],
  [buyer + '/' + aggregate('PartyLegalEntity') + '/' + basic('CompanyID'), 'buyerId'],
  [buyer + '/' + basic('EndpointID'), 'buyerEndpoint'],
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
function readInvoice(bytes, { purchaseMode = false, details = false } = {}) {
  if (!bytes?.length || bytes.length > MAX_BYTES) return null;
  try {
    const xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const parser = new SaxesParser({ xmlns: true });
    const tags = [];
    const captures = new Map();
    let seenRoot = false, credit = false;
    let active, currentLine, lineCount=0, pdf=null;
    const lines=[], jobReferences=new Map();
    const reject = () => { throw new Error('Unsupported invoice XML'); };
    parser.on('error', reject);
    parser.on('doctype', reject);
    parser.on('opentag', tag => {
      const current = tag.uri + '|' + tag.local;
      if (tags.length === 0) {
        if (seenRoot || (current !== root && !(purchaseMode && current === creditRoot))) return reject();
        credit = current === creditRoot;
        seenRoot = true;
      }
      if (active || tags.length >= 50) return reject();
      tags.push(current);
      const relative = tags.slice(1).join('/');
      const key = fields.get(relative);
      if(details && tags.length===2 && lineTypes.has(current)) {lineCount++; currentLine=lines.length<100 ? {} : null;}
      const lineKey=currentLine && lineFields.get(tags.slice(2).join('/'));
      if(details && relative===pdfPath && !pdf && tag.attributes.mimeCode?.value==='application/pdf') active={optional:'pdf',text:''};
      else if(purchaseMode && jobPaths.includes(relative)) active={optional:'ref',path:relative,text:''};
      else if(lineKey) active={optional:'line',key:lineKey,text:'',currency:tag.attributes.currencyID?.value || ''};
      else if (key && (purchaseMode || !/^(buyer|seller(Tax|Id|Endpoint))/.test(key))) active = { key, text: '', currency: tag.attributes.currencyID?.value || '', scheme: tag.attributes.schemeID?.value || '' };
    });
    function append(value) {
      if (!active) return;
      const limit=active.optional==='pdf' ? MAX_BYTES : 512;
      if(active.tooLong) return;
      if (active.text.length + value.length > limit) {
        if(!active.optional) return reject();
        active.tooLong=true; active.text=''; return;
      }
      active.text += value;
    }
    parser.on('text', append);
    parser.on('cdata', append);
    parser.on('closetag', () => {
      if (active) {
        const { key, text, currency, scheme, optional, tooLong } = active;
        if(optional) {
          if(!tooLong) {
            if(optional==='ref') {
              const ref=cleanText(text);
              if(ref && ref.length<=200 && !/^(?:na|n\/a|none|néant|geen|not applicable|[-.0 ]+)$/i.test(ref)) {
                if(!jobReferences.has(active.path)) jobReferences.set(active.path,new Set());
                const group=jobReferences.get(active.path);
                if(group.size<4) group.add(ref);
              }
            } else if(optional==='line') {
              if(!currentLine[key]) currentLine[key]=key==='net' ? {text:cleanText(text),currency} : cleanText(text);
            } else {
              const compact=text.replace(/\s/g,'');
              if(compact.startsWith('JVBERi0') && compact.length%4===0 && /^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
                const bytes=Buffer.from(compact,'base64');
                if(bytes.subarray(0,5).toString('ascii')==='%PDF-') pdf=bytes;
              }
            }
          }
        } else {
          const values = captures.get(key) || [];
          if (values.length >= 8) return reject();
          values.push({ text: cleanText(text), currency, scheme });
          captures.set(key, values);
        }
        active = undefined;
      }
      if(currentLine && tags.length===2 && lineTypes.has(tags[1])) {
        lines.push(currentLine); currentLine=null;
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
      if (candidates.length !== 1) return null;
      // Some UBL documents encode an amount below one euro as .84 rather than 0.84.
      const value = candidates[0].text.replace(/^(-?)\.(?=\d)/, (_, sign) => `${sign}0.`);
      return /^-?\d{1,15}(?:\.\d{1,4})?$/.test(value) ? value : null;
    };
    const invoice = { number, supplierName, date, currency, excludingTax: amount('excludingTax'), tax: amount('tax'), includingTax: amount('includingTax') };
    if (!purchaseMode) return invoice;
    const ids = prefix => ['Tax', 'Id', 'Endpoint'].flatMap(suffix => (captures.get(prefix + suffix) || [])
      .filter(({ text }) => text).map(({ text, scheme }) => ({ text, scheme, type: suffix })));
    const jobRefs=[...new Set(jobPaths.flatMap(path=>[...(jobReferences.get(path)||[])]))].slice(0,8);
    const detailFields=details ? { pdf, lineCount, lines:lines.map(({net,...line})=>({...line,
      net:net?.currency===currency && /^-?\d{1,15}(?:\.\d{1,4})?$/.test(net.text) ? net.text : null})), } : {};
    return { ...invoice, ...detailFields, jobRefs, credit, buyerName:one('buyerLegal') || one('buyerTrade'), supplierIds: ids('seller'), buyerIds: ids('buyer') };
  } catch { return null; }
}

module.exports = { MAX_BYTES, readInvoice, safeDate };
