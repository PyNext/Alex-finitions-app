'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {listPurchaseBookings}=require('../src/octopus-purchase-bookings');

const config={clientId:'fixture',user:'fixture',password:'fixture',expectedDossier:37};
const year={id:5};

test('journaux d’achats : lit A, notes de crédit et noms, sans écriture Octopus',async()=>{
  const calls=[];
  const booking=(journal,seq,amount,extra={})=>({
    bookyearKey:year,journalKey:journal,documentSequenceNr:seq,documentDate:'2026-11-08',
    amount,currencyCode:'EUR',reference:extra.reference||'REF-'+seq,comment:extra.comment||'',
    relationIdentificationServiceData:{relationKey:{id:extra.relation||9}},
  });
  const fetchImpl=async(url,options)=>{
    const u=new URL(url),p=u.pathname.split('/v1')[1];
    calls.push([options.method,p+(u.search||'')]);
    if(p==='/authentication')return Response.json({token:'auth'});
    if(p==='/dossiers')return Response.json({Dossiertoken:'read'});
    if(p==='/dossiers/37/bookyears')return Response.json([
      {bookyearKey:year,startDate:'2026-01-01',endDate:'2026-12-31'},
      {bookyearKey:{id:6},startDate:'2027-01-01',endDate:'2027-12-31'},
    ]);
    if(p==='/dossiers/37/bookyears/5/journals')return Response.json(['A1','V1','F1'].map(journalKey=>({bookyearKey:year,journalKey})));
    if(p==='/dossiers/37/bookyears/6/journals')return Response.json([{bookyearKey:{id:6},journalKey:'A1'}]);
    if(p==='/dossiers/37/buysellbookings/modified'){
      assert.equal(options.method,'GET');
      const journal=u.searchParams.get('journalKey'), bookyear=u.searchParams.get('bookyearId');
      if(bookyear==='5'&&journal==='A1')return Response.json([
        booking('A1',1,86.5,{reference:'AMENDE-2026'}),
        booking('A1',2,-30,{reference:'NC-FOURNISSEUR'}),
        {...booking('A1',4,20),currencyCode:'USD'},
      ]);
      if(bookyear==='6'&&journal==='A1')return Response.json([
        {...booking('A1',1,40,{reference:'JANVIER'}),bookyearKey:{id:6},documentDate:'2027-01-04'},
      ]);
      return Response.json({}, {status:404});
    }
    if(p==='/dossiers/37/relations'){
      assert.equal(u.searchParams.get('relationId'),'9');
      return Response.json([{relationIdentificationServiceData:{relationKey:{id:9}},name:'Xerius',firstName:''}]);
    }
    assert.fail('Unexpected call '+p);
  };
  const result=await listPurchaseBookings({...config,fetchImpl,from:'2026-07-03',to:'2027-01-07'});
  assert.equal(result.error,undefined);
  assert.deepEqual(result.journalKeys,['A1','A1']);
  assert.deepEqual(result.bookings.map(b=>[b.journal,b.sequence,b.reference,b.gross,b.credit,b.supplier,b.day]),[
    ['A1',1,'AMENDE-2026',8650,0,'Xerius','2026-11-08'],
    ['A1',2,'NC-FOURNISSEUR',-3000,1,'Xerius','2026-11-08'],
    ['A1',1,'JANVIER',4000,0,'Xerius','2027-01-04'],
  ]);
  assert.ok(calls.every(([method])=>method==='GET'||method==='POST'));
  assert.equal(calls.filter(([method,path])=>method==='POST'&&path.startsWith('/authentication')).length,1);
  assert.equal(calls.filter(([,path])=>path.includes('/buysellbookings/modified')&&path.includes('journalKey=V1')).length,0);
  assert.equal(calls.filter(([,path])=>path.includes('journalKey=A1')).length,2);
});

test('lecture incrémentale des achats : un seul appel modified après le premier relevé',async()=>{
  const calls=[];
  const fetchImpl=async(url,options)=>{
    const u=new URL(url),p=u.pathname.split('/v1')[1];
    calls.push([options.method,p,u.searchParams.get('bookyearId'),u.searchParams.get('journalKey')]);
    if(p==='/authentication')return Response.json({token:'auth'});
    if(p==='/dossiers')return Response.json({dossierToken:'read'});
    if(p==='/dossiers/37/bookyears')return Response.json([{bookyearKey:year,startDate:'2026-01-01',endDate:'2026-12-31'}]);
    if(p==='/dossiers/37/buysellbookings/modified'){
      assert.equal(u.searchParams.get('bookyearId'),'-1');
      assert.equal(u.searchParams.get('journalKey'),null);
      return Response.json([
        {bookyearKey:year,journalKey:'A1',documentSequenceNr:8,documentDate:'2026-12-02',amount:54.65,currencyCode:'EUR',reference:'IKEA-1',
          relationIdentificationServiceData:{relationKey:{id:3}}},
        {bookyearKey:year,journalKey:'V1',documentSequenceNr:2,documentDate:'2026-12-02',amount:10,currencyCode:'EUR',reference:'VENTE'},
      ]);
    }
    if(p==='/dossiers/37/relations')return Response.json([{relationIdentificationServiceData:{relationKey:{id:3}},name:'IKEA'}]);
    assert.fail('Unexpected call '+p);
  };
  const result=await listPurchaseBookings({...config,fetchImpl,from:'2026-07-03',to:'2026-12-31',
    cursor:'2026-12-01 00:00:00.000',loadedBookyears:[5]});
  assert.equal(result.incremental,true);
  assert.deepEqual(result.bookings.map(b=>[b.reference,b.gross,b.supplier]),[['IKEA-1',5465,'IKEA']]);
  assert.equal(calls.filter(([,path])=>path.endsWith('/journals')).length,0);
});
