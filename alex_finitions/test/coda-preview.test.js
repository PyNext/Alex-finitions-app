'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {cashflowStore,reviewCashflowFiles}=require('../src/cashflow');
const {previewCoda}=require('../src/coda-preview');
const {createHash}=require('node:crypto');

const iban='BE68539007547034';
const account=createHash('sha256').update('compte:'+iban).digest('hex');
const options={iban,currency:'EUR',today:'2026-12-10'};
function movement(date,cents,ref,{sequence='0001',detail='0000',group='0'}={}){
  return '21'+sequence+detail+ref.padEnd(21)+(cents<0?'1':'0')+String(Math.abs(cents)*10).padStart(15,'0')
    +'000000000000000'+' '.repeat(53)+date+'001'+group+'0 0';
}
function booking(doc,day,records){
  return {documentDate:day,documentSequenceNr:doc,bookingLines:records.map(x=>({amount:1234,codaInfo:{
    codaVersion:{codaVersion:2},codaMoveLineData:[x]}}))};
}
const old=movement('071226',-420,'oldbankref');
const next=movement('081226',5050,'newbankref');
const mix=[booking(1,'2026-12-07',[old]),booking(2,'2026-12-08',[next,next])];
const csv=(day,cents)=>({account,day,cents,currency:'EUR'});
const header="Compte;Date de comptabilisation;Numéro d'extrait;Numéro de transaction;Nom contrepartie;Transaction;Montant;Devise";
const input=(...rows)=>reviewCashflowFiles([Buffer.from([header,...rows.map((r,i)=>
  [iban,r.day.split('-').reverse().join('/'),'001',String(i+1),'FOURNISSEUR TEST','Paiement',String(r.cents/100).replace('.',','),'EUR'].join(';'))].join('\n'))],
  {from:'2026-10-01',today:'2026-12-10'});

test('la simulation trouve un nouveau mouvement avant le CSV puis aucun à ajouter après le réimport, sans écrire',()=>{
  const dir=mkdtempSync(join(tmpdir(),'coda-test-'));
  try {
    const db=cashflowStore(join(dir,'app.db'));
    db.add('2026-10-01',input(csv('2026-12-07',-420)));
    const rows=()=>db.bankRows('2026-10-01','2026-12-10');
    assert.deepEqual(previewCoda(mix,rows(),options),{state:'compared',lastCsv:'2026-12-07',lastCoda:'2026-12-08',matched:1,newer:1,ambiguous:0,unread:0});
    assert.equal(rows().length,1);
    db.add('2026-10-01',input(csv('2026-12-07',-420),csv('2026-12-08',5050)));
    assert.deepEqual(previewCoda(mix,rows(),options),{state:'compared',lastCsv:'2026-12-08',lastCoda:'2026-12-08',matched:2,newer:0,ambiguous:0,unread:0});
    assert.equal(rows().length,2);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('ne compare que le compte EUR du journal et ne transforme pas les cas ambigus en mouvement valide',()=>{
  const rows=[csv('2026-12-07',-420),csv('2026-12-07',-420)];
  assert.deepEqual(previewCoda(mix,rows,{...options,currency:'USD'}),{state:'account-unverified'});
  assert.deepEqual(previewCoda(mix,rows.map(r=>({...r,account:'other'})),options),{state:'no-csv'});
  const data=[...mix,booking(3,'2026-12-08',[movement('081226',5060,'newbankref')]),
    booking(4,'2026-12-08',[movement('081226',1500,'group',{group:'1'}),movement('081226',500,'grouped',{detail:'0001'})]),
    booking(5,'2026-12-09',[movement('111226',1300,'future')])];
  assert.deepEqual(previewCoda(data,rows,options),{state:'compared',lastCsv:'2026-12-07',lastCoda:'2026-12-07',matched:0,newer:0,ambiguous:1,unread:4});
});
