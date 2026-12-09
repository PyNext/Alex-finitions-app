'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {probeFinancialJournal}=require('../src/octopus-bank-probe');

const args={clientId:'fixture',user:'fixture',password:'fixture',expectedDossier:37,today:'2026-12-09'};
const y={id:5};

function fixture({journal='F1',status=200,emptyFirst=false,detail=false}={}) {
  const calls=[];
  const data=[
    ['/authentication','POST',200,{token:'test-token'}],
    ['/dossiers?dossierId=37','POST',200,{Dossiertoken:'temporary-test-token'}],
    ['/dossiers/37/bookyears','GET',200,[{bookyearKey:y,startDate:'2026-01-01',endDate:'2026-12-31'}]],
    ['/dossiers/37/bookyears/5/journals','GET',200,[...(emptyFirst?[{bookyearKey:y,journalKey:'F2'}]:[]),{bookyearKey:y,journalKey:journal},{bookyearKey:y,journalKey:'D1'}]],
    ...(emptyFirst?[['/dossiers/37/financialdiversbookings/modified?bookyearId=5&journalKey=F2&modifiedTimeStamp=1980-01-01+00%3A00%3A00.000','GET',404,{}]]:[]),
    ['/dossiers/37/financialdiversbookings/modified?bookyearId=5&journalKey=F1&modifiedTimeStamp=1980-01-01+00%3A00%3A00.000','GET',status,[
      {bookyearKey:y,journalKey:'F1',documentDate:'2026-12-03',bookingLines:[{codaInfo:{codaVersion:{codaVersion:2},codaMoveLineData:['fixture bank details']},amount:12.34}]},
      {bookyearKey:y,journalKey:'F1',documentDate:'2026-12-04',bookingLines:[{amount:-31}]},
      {bookyearKey:y,journalKey:'D1',documentDate:'2026-12-09',bookingLines:[]},
    ]],
    ...(detail?[['/dossiers/37/bookyears/5/journals/F/1','GET',200,{
      commonJournalServiceData:{journalKeyServiceData:{bookyearKey:y,journalTypeCode:'F',sequenceNumber:1}},
      bankAccountServiceData:{bankAccountIban:'BE68539007547034'},currency:'EUR',
    }]]:[]),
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
test('lecture bancaire Octopus : détecte les détails CODA sans importer ni exposer les données brutes',async()=>{
  const {calls,fetchImpl}=fixture();
  const result=await probeFinancialJournal({...args,fetchImpl});
  assert.deepEqual(result,{status:'bank-ready',reports:[{journal:'F1',last:'2026-12-04',lastWithCoda:'2026-12-03',count:2,coda:1}]});
  assert.deepEqual(calls,['POST','POST','GET','GET','GET']);
});
test('lecture bancaire Octopus : journal absent et refus ne sont pas un résultat bancaire à zéro',async()=>{
  assert.equal((await probeFinancialJournal({...args,fetchImpl:fixture({journal:'V1'}).fetchImpl})).status,'bank-no-journal');
  assert.deepEqual(await probeFinancialJournal({...args,fetchImpl:fixture({status:403}).fetchImpl}),
    {status:'bank-ready',reports:[{journal:'F1',state:'error',http:403}]});
});

test('un journal qui renvoie 404 n’empêche pas la lecture du journal Belfius suivant',async()=>{
  const {calls,fetchImpl}=fixture({emptyFirst:true});
  assert.deepEqual(await probeFinancialJournal({...args,fetchImpl}),{status:'bank-ready',reports:[
    {journal:'F2',state:'empty'},
    {journal:'F1',last:'2026-12-04',lastWithCoda:'2026-12-03',count:2,coda:1},
  ]});
  assert.deepEqual(calls,['POST','POST','GET','GET','GET','GET']);
});

test('le test de comparaison vérifie le journal et ne retourne ni IBAN ni données brutes',async()=>{
  const {calls,fetchImpl}=fixture({detail:true});
  const result=await probeFinancialJournal({...args,fetchImpl,bankRows:[]});
  assert.deepEqual(result.reports[0].preview,{state:'no-csv'});
  assert.equal(JSON.stringify(result).includes('BE68539007547034'),false);
  assert.deepEqual(calls,['POST','POST','GET','GET','GET','GET']);
});
