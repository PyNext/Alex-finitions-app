'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const express=require('express');
const {DatabaseSync}=require('node:sqlite');
const {creditStore}=require('../src/credit-notes');
const {cashflowStore,cashflowPeriod,reviewCashflowFiles}=require('../src/cashflow');
const {bankSalesReference}=require('../src/bank-references');
const {listHistoricalSales,proposeHistoricalSales}=require('../src/octopus-sales-bulk');
const {installBankReceiptRoutes}=require('../src/bank-receipts');
const date='2026-04-04',cutoff='2026-06-01', dossier=37,bookyear=5,journal='V1';
const makeSale=(number,cents,raw,day=date)=>({
  dossier,bookyear,journal,sequence:number,cents,day,hash:bankSalesReference(raw),
  numberKeys:require('../src/bank-references').invoiceNumberKeys(raw),
});

test('rapprochement historique : référence exacte et unique, date et montant, pas de double source locale',()=>{
  const sales=[makeSale(1,10000,'Facture 2026-1'),makeSale(2,10000,'2026-2'),makeSale(3,20000,'2026-3'),makeSale(4,10000,'2026-4')];
  const row=(id,ref,cents=10000,day='2026-05-04')=>({id,cents,day,sales_ref_hash:bankSalesReference(ref)});
  const rows=[row(1,'Client 2026-0001'),row(2,'2026-2'),row(3,'2026-3'),row(4,'2026-4'),row(5,'2026-04'),row(6,'sans référence')];
  assert.deepEqual(proposeHistoricalSales(rows,sales,['2026-002'],new Set()).map(p=>p.bank.id),[1]);
  assert.deepEqual(proposeHistoricalSales(rows,sales,[],new Set(['37:5:V1:1','37:5:V1:2'])),[]);
  assert.equal(bankSalesReference('+++123/4567/89002+++'),bankSalesReference('***123/4567/89002***'));
  assert.ok(bankSalesReference('+++123/4567/89002+++'));
  assert.equal(bankSalesReference('2026-1 et 2026-2'),'');
});

test('liste Octopus : journal et exercice demandés, uniquement les anciennes ventes EUR positives',async()=>{
  const calls=[];
  const sale=(seq,extra={})=>({bookyearKey:{id:5},journalKey:journal,documentSequenceNr:seq,amount:123.45,currencyCode:'EUR',documentDate:date,reference:'Facture 2026-'+seq,...extra});
  const data=[
    ['/authentication','POST',{token:'test-token'}],
    ['/dossiers?dossierId=37','POST',{Dossiertoken:'temporary-test-token'}],
    ['/dossiers/37/bookyears','GET',[{bookyearKey:{id:5},startDate:'2026-01-01'}]],
    ['/dossiers/37/buysellbookings/modified','GET',[sale(1),sale(2,{amount:-5}),sale(3,{journalKey:'A1'}),sale(4,{documentDate:cutoff}),sale(5,{currencyCode:'USD'})]],
  ];
  const fetchImpl=async(url,o)=>{
    const u=new URL(url),[route,method,value]=data[calls.length];
    const suffix=u.pathname.replace('/octopus-rest-api/v1','');
    assert.equal(o.method,method);
    assert.equal(suffix+(suffix==='/dossiers'?u.search:''),route);
    if(u.searchParams.has('bookyearId')){
      assert.equal(u.searchParams.get('journalKey'),'V1');
      assert.equal(u.searchParams.get('bookyearId'),'5');
    }
    calls.push(o.method);
    return Response.json(value);
  };
  const out=await listHistoricalSales({fetchImpl,clientId:'test',user:'test',password:'test',expectedDossier:dossier,year:2026,journal:1,before:cutoff});
  assert.deepEqual(out,{sales:[makeSale(1,12345,'2026-1')]});
  assert.deepEqual(calls,['POST','POST','GET','GET']);
});

test('lot : aperçu sans écriture, refus du changement, confirmation atomique et retrait sans toucher aux mouvements',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'batibot-historical-')),file=path.join(dir,'app.db');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const bank=cashflowStore(file),credits=creditStore(file);
  const con=new DatabaseSync(file);t.after(()=>con.close());
  con.exec('CREATE TABLE invoices(id INTEGER PRIMARY KEY, number TEXT)');
  const period=cashflowPeriod('2026-05-06','trimestre');
  const hdr="Compte;Date de comptabilisation;Numéro d'extrait;Numéro de transaction;Nom contrepartie;Transaction;Montant;Devise;Communications";
  const csv=['2026-1','2026-2','2026-3'].map((ref,i)=>['BE00000000000000','2026-04-08',1,i+1,'Client démo','Virement','100,00','EUR',ref].join(';'));
  const batch=reviewCashflowFiles([Buffer.from([hdr,...csv].join('\n'))],period);
  const old={...batch,rows:batch.rows.map(row=>({...row,salesReference:''}))};
  assert.equal(bank.add(period,old).added,3);
  assert.equal(credits.historicalRows().length,0);
  assert.equal(bank.add(period,batch).dupes,3);
  assert.equal(bank.summary(period).entries,30000);
  const rows=credits.historicalRows();
  assert.equal(rows.length,3);
  const by=n=>rows.find(r=>r.sales_ref_hash===bankSalesReference('2026-'+n)).id;
  const app=express();app.use(express.urlencoded({extended:false}));
  app.set('view engine','ejs');app.set('views',path.join(__dirname,'../views'));
  let now=Date.now();
  const sales=[makeSale(1,10000,'2026-1'),makeSale(2,10000,'2026-2'),makeSale(3,9900,'2026-3')];
  installBankReceiptRoutes(app,{credits,db:{listInvoices:()=>[]},now:()=>now,salesConfig:()=>({expectedDossier:dossier}),
    salesRead:async input=>{assert.equal(input.before,cutoff);return {sales};},
    render:(_req,res,view,data)=>res.render(view,{base:'',showNav:false,bodyClass:'',logoVersion:'1',formatDate:s=>s,formatMoney:s=>String(s),formatSignedMoney:String,drivePicker:null,...data}),
    redirect:(_req,res,to)=>res.redirect(to)});
  const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  t.after(()=>new Promise(r=>server.close(r)));
  const origin='http://127.0.0.1:'+server.address().port;
  const root='/banque/encaissements',search=root+'/ventes-octopus';
  const post=(route,body,o=origin)=>fetch(origin+route,{method:'POST',redirect:'manual',headers:{origin:o},body:new URLSearchParams(body)});
  const html=async url=>(await fetch(origin+url)).text();
  const opts={year:'2026',journal:'1',before:cutoff};
  assert.match(await html(root),/Rechercher les correspondances Octopus/);
  const preview=await (await post(search,opts)).text();
  assert.match(preview,/2 correspondances proposées/);
  assert.match(preview,/V1\/1/);
  const token=preview.match(/name="batch" value="([a-f0-9]+)"/)[1];
  assert.equal(credits.bankCount(),3);
  const both={batch:token};
  const selections=new URLSearchParams(both);selections.append('selected',by(1));selections.append('selected',by(2));
  assert.equal((await post(search+'/confirmer',selections,'https://extérieur.example')).status,403);
  credits.explain(by(2),{category:'autre',note:''});
  assert.equal((await post(search+'/confirmer',selections)).status,409);
  assert.equal(credits.historicalKeys().size,0);
  now+=31000;
  const updated=await (await post(search,opts)).text();
  const newToken=updated.match(/name="batch" value="([a-f0-9]+)"/)[1];
  const linked=await post(search+'/confirmer',{batch:newToken,selected:by(1)});
  assert.equal(linked.status,302);
  assert.equal(credits.bankCount(),1);
  assert.match(await html(root+'?etat=traite'),/Vente Octopus · V1\/1/);
  assert.match(await html(root+'/'+by(1)),/Lié à l’ancienne vente Octopus/);
  assert.equal(credits.explain(by(1),{category:'autre',note:''}).error.includes('déjà lié'),true);
  assert.equal((await post(search+'/confirmer',{batch:newToken,selected:by(1)})).status,409);
  assert.equal(bank.summary(period).entries,30000);
  assert.equal((await post(root+'/'+by(1)+'/annuler-vente-octopus',{confirm:'oui'})).status,302);
  assert.equal(credits.bankCount(),2);
});
