'use strict';

const {createHash}=require('node:crypto');

function invoiceBankHash(number) {
  const match=/^(\d{4})-(\d{3,})$/.exec(String(number||'').trim());
  if(!match) return '';
  return createHash('sha256').update('batibot-invoice:'+match[0]).digest('hex');
}

function bankInvoiceReference(memo) {
  const refs=new Set(Array.from(String(memo||'').matchAll(/(?<![a-z0-9-])(\d{4}-\d{3,})(?![a-z0-9-])/gi),m=>m[1]));
  return refs.size===1 ? invoiceBankHash([...refs][0]) : '';
}


function invoiceNumberKeys(value) {
  return [...new Set(Array.from(String(value||'').matchAll(/(?<![a-z0-9-])(20\d{2})\s*-\s*(\d{1,9})(?![a-z0-9-])/gi),
    m=>m[1]+'-'+Number(m[2])))];
}

function bankSalesReference(text) {
  const value=String(text||'');
  const structured=new Set();
  for(const m of value.matchAll(/(?:\+{3}|\*{3})(\d{3})\s*\/\s*(\d{4})\s*\/\s*(\d{5})(?:\+{3}|\*{3})/g)) {
    const number=m[1]+m[2]+m[3];
    if((Number(number.slice(0,10))%97||97)===Number(number.slice(-2)))structured.add(number);
  }
  const numbers=invoiceNumberKeys(value);
  if(structured.size>1||(!structured.size&&numbers.length!==1)) return '';
  const token=structured.size?'ogm:'+structured.values().next().value:'invoice:'+numbers[0];
  return createHash('sha256').update('batibot-historical-sale:'+token).digest('hex');
}

module.exports={invoiceBankHash,bankInvoiceReference,bankSalesReference,invoiceNumberKeys};
