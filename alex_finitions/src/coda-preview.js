'use strict';

const {createHash}=require('node:crypto');
const {isValidISODate}=require('./format');
const accountKey=iban=>{
  const normalized=String(iban??'').replace(/\s/g,'').toUpperCase();
  return /^BE\d{14}$/.test(normalized)?createHash('sha256').update('compte:'+normalized).digest('hex'):null;
};

function readPrimary(record,today) {
  // Febelfin CODA 2, record 2.1: only standalone, detailed-to-zero bank movements.
  // Ignore counterpart accounting amounts, balance records, and grouped payments.
  if(typeof record!=='string'||record.length!==128||!/^21\d{4}0000/.test(record)
    ||record[124]!=='0'||!/^[01]\d{15}$/.test(record.slice(31,47))) return null;
  const raw=record.slice(115,121);
  if(!/^\d{6}$/.test(raw))return null;
  const day='20'+raw.slice(4)+'-'+raw.slice(2,4)+'-'+raw.slice(0,2);
  if(!isValidISODate(day)||day>today) return null;
  const mills=Number(record.slice(32,47));
  const bankRef=record.slice(10,31).trim();
  if(!mills||mills%10||!bankRef||/^0+$/.test(bankRef))return null;
  return {day,cents:(record[31]==='1'?-1:1)*mills/10,bankRef,sequence:record.slice(2,6)};
}

function previewCoda(bookings,bankRows,{iban,currency,today}) {
  const account=accountKey(iban);
  if(!account||currency!=='EUR')return {state:'account-unverified'};
  const csv=bankRows.filter(x=>x.account===account&&x.currency==='EUR'&&x.day<=today);
  const lastCsv=csv.reduce((d,r)=>r.day>d?r.day:d,'');
  if(!lastCsv)return {state:'no-csv'};
  const identities=new Map();
  let unread=0;
  for(const entry of bookings) for(const line of entry.bookingLines) {
    const data=line?.codaInfo;
    if(!Array.isArray(data?.codaMoveLineData)||!data.codaMoveLineData.length)continue;
    const records=data.codaMoveLineData.filter(x=>typeof x==='string'&&x.startsWith('21'));
    // A package can be attached several times to one booking, but mixed or
    // incomplete 2.1 movement data is not a candidate.
    if(data.codaVersion?.codaVersion!==2||records.length!==1
      ||!Number.isSafeInteger(entry.documentSequenceNr)||entry.documentSequenceNr<1){unread++;continue;}
    const r=readPrimary(records[0],today);
    if(!r||r.day!==entry.documentDate.slice(0,10)){unread++;continue;}
    const id=r.day+'|'+r.bankRef;
    const known=identities.get(id);
    if(!identities.has(id))identities.set(id,{...r,document:entry.documentSequenceNr});
    else if(known&&(known.cents!==r.cents||known.sequence!==r.sequence||known.document!==entry.documentSequenceNr))identities.set(id,null);
  }
  const clean=[...identities.values()].filter(Boolean);
  unread+=identities.size-clean.length;
  const key=x=>x.day+'|'+x.cents;
  const count=xs=>xs.reduce((m,x)=>m.set(key(x),(m.get(key(x))||0)+1),new Map());
  const c=count(csv), b=count(clean);
  let matched=0,newer=0,ambiguous=0,lastCoda='';
  for(const x of clean){
    if(x.day>lastCoda)lastCoda=x.day;
    if(x.day>lastCsv){newer++;continue;}
    if(c.get(key(x))===1&&b.get(key(x))===1)matched++;
    else ambiguous++;
  }
  return {state:'compared',lastCsv,lastCoda,matched,newer,ambiguous,unread};
}
module.exports={previewCoda};
