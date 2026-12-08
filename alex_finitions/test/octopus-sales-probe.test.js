'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {probeSalesJournal}=require('../src/octopus-sales-probe');

function fixture(status=200) {
  const calls=[];
  const data=[
    ['/authentication','POST',200,{token:'test-token'}],
    ['/dossiers?dossierId=37','POST',200,{Dossiertoken:'temporary-test-token'}],
    ['/dossiers/37/bookyears','GET',200,[{bookyearKey:{id:5},startDate:'2026-01-01'}]],
    ['/dossiers/37/bookyears/5/journals/V/1','GET',200,{commonJournalServiceData:{journalKeyServiceData:{journalTypeCode:'V',sequenceNumber:1}}}],
    ['/dossiers/37/buysellbookings?bookyearId=5&journalKey=V1&documentSeqNr=123','GET',status,
      {journalKey:'V1',documentSequenceNr:123,amount:1500.13,currencyCode:'EUR',documentDate:'2026-04-22',comment:'not shown'}],
  ];
  return {calls,fetchImpl:async(url,options)=>{
    const [leg,method,code,payload]=data[calls.length];
    assert.equal(url,'https://service.inaras.be/octopus-rest-api/v1'+leg);
    assert.equal(options.method,method);
    assert.equal(options.redirect,'error');
    if(method==='GET')assert.equal(options.headers.dossierToken,'temporary-test-token');
    calls.push(method);
    return new Response(JSON.stringify(payload),{status:code});
  }};
}
const fields={expectedDossier:37,year:2026,journal:1,sequence:123,clientId:'test',user:'test',password:'test'};
test('diagnostic Octopus : journal et écriture lus sans appel d’écriture',async()=>{
  const {calls,fetchImpl}=fixture();
  const result=await probeSalesJournal({...fields,fetchImpl});
  assert.deepEqual(result,{status:'sales-ready',journal:1,sequence:123,day:'2026-04-22',amount:150013,currency:'EUR'});
  assert.deepEqual(calls,['POST','POST','GET','GET','GET']);
});
test('diagnostic Octopus : distingue écriture absente et lecture refusée',async()=>{
  assert.equal((await probeSalesJournal({...fields,fetchImpl:fixture(404).fetchImpl})).status,'sales-booking-not-found');
  assert.deepEqual(await probeSalesJournal({...fields,fetchImpl:fixture(403).fetchImpl}),
    {status:'sales-denied',step:'écriture de vente',journal:1,http:403});
  const fetchImpl=()=>assert.fail('Ne doit pas contacter Octopus');
  assert.equal((await probeSalesJournal({...fields,expectedDossier:0,fetchImpl})).status,'sales-no-dossier');
  assert.equal((await probeSalesJournal({...fields,sequence:-2,fetchImpl})).status,'sales-input');
});
