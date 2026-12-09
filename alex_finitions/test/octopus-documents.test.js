'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const express=require('express');
const ejs=require('ejs');
const {listHistoricalSales}=require('../src/octopus-sales-bulk');
const {installOctopusDocuments}=require('../src/octopus-documents');
const {formatDate}=require('../src/format');
const config={clientId:'fixture',user:'fixture',password:'fixture',expectedDossier:37};
const key={id:5};

test('inventaire Octopus : inclut achats hors Peppol, ventes et écritures négatives sans modifier le dossier',async()=>{
  const calls=[];
  const row=(journal,seq,reference,amount,currencyCode='EUR',documentDate='2026-04-04')=>({
    bookyearKey:key,journalKey:journal,documentSequenceNr:seq,documentDate,reference,amount,currencyCode,
  });
  const fixtures={
    A1:[row('A1',1,'PDF saisi par le comptable',123),row('A1',2,'Avoir test',-30),row('A1',3,'Hors période',42,'EUR','2026-02-02')],
    V1:[row('V1',2,'Vente hors Peppol',88.21,'USD')],
  };
  const fetchImpl=async(url,options)=>{
    const u=new URL(url),p=u.pathname.split('/v1')[1];calls.push([options.method,p]);
    if(p==='/authentication')return Response.json({token:'auth'});
    if(p==='/dossiers')return Response.json({dossierToken:'read'});
    if(p==='/dossiers/37/bookyears')return Response.json([{bookyearKey:key,startDate:'2026-01-01'}]);
    if(p==='/dossiers/37/bookyears/5/journals')return Response.json(['A1','A2','V1','F1'].map(journalKey=>({bookyearKey:key,journalKey})));
    if(p==='/dossiers/37/buysellbookings/modified'){
      const data=fixtures[u.searchParams.get('journalKey')];
      return data ? Response.json(data) : Response.json({}, {status:403});
    }
    assert.fail('Unexpected call');
  };
  const r=await listHistoricalSales({...config,fetchImpl,year:2026,allJournals:true,includePurchases:true,
    inventoryFrom:'2026-04-01',before:'2026-07-01'});
  assert.deepEqual(r.journalKeys,['A1','A2','V1']);
  assert.deepEqual(r.inventoryErrors,['A2']);
  assert.deepEqual(r.sales.map(x=>[x.journal,x.reference,x.inventoryAmount,x.currency]),[
    ['A1','PDF saisi par le comptable',123,'EUR'],['A1','Avoir test',-30,'EUR'],['V1','Vente hors Peppol',88.21,'USD'],
  ]);
  assert.deepEqual(calls.filter(([method])=>method!=='GET'),[['POST','/authentication'],['POST','/dossiers']]);
});

test('Documents Octopus : filtres, Peppol, portail GED et contrôle de lecture partielle',async t=>{
  const app=express();let calls=0;
  installOctopusDocuments(app,{salesConfig:()=>config,today:()=> '2026-12-10',read:async args=>{
    calls++;
    assert.equal(args.inventoryFrom,'2026-10-01');assert.equal(args.before,'2026-12-11');
    return {journalKeys:['A1','V1','A2'],inventoryErrors:['A2'],sales:[
      {journal:'A1',sequence:1,day:'2026-10-01',reference:'Achat PDF hors Peppol',inventoryAmount:100,currency:'EUR'},
      {journal:'V1',sequence:2,day:'2026-11-02',reference:'Vente privée',inventoryAmount:60,currency:'EUR'},
    ]};
  },render:async(req,res,name,data)=>{
    res.send(await ejs.renderFile(path.join(__dirname,'../views/',name+'.ejs'),{
      base:'',logoVersion:'1',bodyClass:'',showNav:false,formatDate,...data,
    }));
  }});
  const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  t.after(()=>new Promise(r=>server.close(r)));
  const endpoint='http://127.0.0.1:'+server.address().port+'/documents-octopus';
  const page=await fetch(endpoint);
  assert.match(page.headers.get('cache-control'),/no-store/);
  const all=await page.text();
  assert.match(all,/Achat PDF hors Peppol/);assert.match(all,/Vente privée/);
  assert.match(all,/Lecture partielle : A2 non lus/);
  assert.match(all,/\/achats-peppol\?trimestre=2026-10-01/);
  assert.match(all,/https:\/\/portal.octopus.be\/portal\/documents\/overview/);
  const only=await (await fetch(endpoint+'?type=ventes')).text();
  assert.doesNotMatch(only,/Achat PDF hors Peppol/);assert.match(only,/Vente privée/);
  assert.equal(calls,1);
});
