'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const express=require('express');
const ejs=require('ejs');
const {listHistoricalSales}=require('../src/octopus-sales-bulk');
const {installOctopusDocuments,combinedRows}=require('../src/octopus-documents');
const {listImportFiles}=require('../src/octopus-direct');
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
  installOctopusDocuments(app,{salesConfig:()=>config,today:()=> '2026-12-10',
    readImports: async args=>{assert.equal(args.since,'2026-10-01');return {names:['Justificatif.pdf'],partial:false};},
    readPeppol:(from,to,dossier)=>{
      assert.deepEqual([from,to,dossier],['2026-10-01','2026-12-10',37]);
      return {invoices:[{id:11,supplier:'Fournisseur récent',reference:'P001',day:'2026-12-09',gross:5465,direction:'purchase',credit:0},
        {id:12,supplier:'Fournisseur récent',reference:'NC002',day:'2026-12-10',gross:-1300,direction:'purchase',credit:1}],
        files:[{id:9,day:'2026-12-10',name:'Fichier non repris.xml'}]};
    },read:async args=>{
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
  assert.match(all,/Fournisseur récent[\s\S]*Achat PDF hors Peppol/);
  assert.match(all,/href="\/achats-peppol\/factures\/11"/);
  assert.match(all,/href="\/achats-peppol\/documents\/9"/);
  assert.match(all,/Justificatif\.pdf/);
  const purchases=await (await fetch(endpoint+'?type=achats')).text();
  assert.match(purchases,/P001/);assert.doesNotMatch(purchases,/NC002|Vente privée/);
  const credits=await (await fetch(endpoint+'?type=avoirs')).text();
  assert.match(credits,/NC002/);assert.doesNotMatch(credits,/P001/);
  assert.match(all,/Lecture partielle : A2 non lus/);
  assert.match(all,/\/achats-peppol\?trimestre=2026-10-01/);
  assert.match(all,/https:\/\/portal.octopus.be\/portal\/documents\/overview/);
  const only=await (await fetch(endpoint+'?type=ventes')).text();
  assert.doesNotMatch(only,/Achat PDF hors Peppol/);assert.match(only,/Vente privée/);
  assert.equal(calls,1);
});


test('fusion uniquement pour une référence, un tiers, un sens, une date et un montant concordants et uniques',()=>{
  const booking={journal:'A1',sequence:1,partyName:'Lambert SA',reference:'Facture 26061602',day:'2026-12-09',inventoryAmount:37.39,currency:'EUR'};
  const invoice={id:42,direction:'purchase',supplier:'Lambert',reference:'26061602',day:'2026-12-09',gross:3739,credit:0};
  const get=(bookings,invoices)=>combinedRows(bookings,invoices,[],x=>x);
  const [linked]=get([booking],[invoice]);assert.equal(get([booking],[invoice]).length,1);
  assert.equal(linked.status,'Peppol · Comptabilisé');assert.equal(linked.href,'/achats-peppol/factures/42');
  for(const other of [{gross:2200},{day:'2026-12-10'},{supplier:'Autre'},{direction:'sale'},{reference:'other'}]){
    assert.equal(get([booking],[{...invoice,...other}]).length,2);
  }
  assert.equal(get([booking,{...booking,sequence:2}],[invoice]).length,3);
  assert.equal(get([booking],[invoice,{...invoice,id:43}]).length,3);
  assert.equal(get([{...booking,reference:'+++123/4567/89123+++',comment:'26061602'}],[invoice]).length,1);
  assert.equal(get([{...booking,comment:'26061603'}],[invoice,{...invoice,id:43,reference:'26061603'}]).length,3);
});

test('la liste des fichiers à l’import est lue, sans télécharger ni modifier de document',async()=>{
  const calls=[];
  const fetchImpl=async(url,params)=>{
    const u=new URL(url);calls.push([params.method||'GET',u.pathname.split('/v1')[1]]);
    if(u.pathname.endsWith('/authentication'))return Response.json({token:'auth'});
    if(u.pathname.endsWith('/dossiers'))return Response.json([{dossierKey:{id:37}}]);
    if(u.pathname.endsWith('/connect'))return Response.json({Dossiertoken:'read'});
    if(u.pathname.endsWith('/importfiles')){
      assert.equal(u.searchParams.get('modifiedTimeStamp'),'2026-10-01 00:00:00');
      return Response.json([{fileName:'Test.pdf'},{fileName:'Test.pdf'},{fileName:'../invalide.pdf'}]);
    }
    assert.fail('Unexpected call');
  };
  assert.deepEqual(await listImportFiles({...config,fetchImpl,since:'2026-10-01'}),{names:['Test.pdf'],partial:true});
  assert.deepEqual(calls,[
    ['POST','/authentication'],['GET','/dossiers'],['POST','/authentication/connect'],['GET','/dossiers/37/importfiles'],
  ]);
});
