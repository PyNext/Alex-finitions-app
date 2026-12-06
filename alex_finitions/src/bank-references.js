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

module.exports={invoiceBankHash,bankInvoiceReference};
