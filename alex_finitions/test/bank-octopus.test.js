'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const express=require('express');
const {DatabaseSync}=require('node:sqlite');
const {creditStore}=require('../src/credit-notes');
const {cashflowStore}=require('../src/cashflow');
const {purchaseStore}=require('../src/octopus-purchases');
const {installOctopusDeposit}=require('../src/octopus-deposit');
const {installBankOctopus,amountWarnings,samePurchaseDocument}=require('../src/bank-octopus');
const {installBankReceiptRoutes}=require('../src/bank-receipts');

test('Banque : rapprochement Octopus confirmé, justificatifs manquants et dépôt du PDF déjà enregistré',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'batibot-bank-docs-')), file=path.join(dir,'app.db');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  cashflowStore(file);
  const credits=creditStore(file), store=purchaseStore(file), company='BE0123456789';
  const config=()=>({company,credentials:{user:'essai',password:'non-reel',clientId:'logiciel-test'}});
  store.bind(company,42);store.finish(company,'2026-12-01');
  const db=new DatabaseSync(file);
  t.after(()=>db.close());
  db.exec(`INSERT INTO cashflow_quarters VALUES ('2026-10-01','hash');
    INSERT INTO cashflow_movements(id,period,day,cents,signature,payee,label) VALUES
    (1,'2026-10-01','2026-11-10',22412,'a','PPRO PAYMENT SERVICES','remboursement NC-23458'),
    (2,'2026-10-01','2026-11-11',22412,'b','PPRO PAYMENT SERVICES','remboursement'),
    (3,'2026-10-01','2026-11-12',7000,'c','FOURNISSEUR X','remboursement'),
    (4,'2026-10-01','2026-11-12',-9999,'d','FOURNISSEUR Y','achat'),
    (5,'2026-10-01','2026-11-05',-26620,'e','Cabinet Exemple','ordre permanent');
    INSERT INTO peppol_purchase_invoices(id,buyer,identity,reference,supplier,day,ht,tax,gross,credit,direction) VALUES
    (10,'BE0123456789','a','NC-23458','FOURNISSEUR X','2026-11-09',-20000,-2412,-22412,1,'purchase'),
    (11,'BE9876543210','b','AUTRE-SOCIETE','FOURNISSEUR X','2026-11-09',-20000,-2412,-22412,1,'purchase'),
    (12,'BE0123456789','c','NOTE-VENTE','CLIENT X','2026-11-09',-20000,-2412,-22412,1,'sale'),
    (13,'BE0123456789','d','NOV-EXEMPLE','Cabinet Exemple SRL','2026-11-03',23000,4830,27830,0,'purchase');`);
  const pdf=Buffer.from('%PDF-1.4\nTEST PDF FICTIF\n%%EOF\n');
  credits.explain(3,{category:'remboursement',note:''},{mime:'application/pdf',bytes:pdf});
  const app=express(), calls=[];
  app.use(express.urlencoded({extended:false}));
  app.set('view engine','ejs');
  app.set('views',path.join(__dirname,'../views'));
  const opts={render:(_req,res,view,data)=>res.render(view,{base:'',showNav:false,bodyClass:'',logoVersion:'1',formatDate:s=>s,formatMoney:s=>String(s),formatSignedMoney:require('../src/format').formatSignedMoney,drivePicker:null,...data}),
    redirect:(_req,res,to)=>res.redirect(to)};
  const deposit=installOctopusDeposit(app,{...opts,dbPath:file,config,purchaseStore:store,enabled:()=>true,
    fetchImpl:async(url,request)=>{
      calls.push(url);
      if(url.endsWith('/authentication'))return Response.json({token:'test'});
      if(url.includes('/connect?'))return Response.json({dossierToken:'test-dossier'});
      assert.match(url,/\/dossiers\/42\/files\/imports\/withtoken$/);
      assert.deepEqual(Buffer.from(JSON.parse(request.body).fileData,'base64'),pdf);
      return new Response(null,{status:204});
    }});
  const bankOctopus=installBankOctopus(app,{...opts,file,credits,store,config,now:()=> '2026-12-01'});
  installBankReceiptRoutes(app,{...opts,credits,db:{listInvoices:()=>[]},octopusDeposit:deposit,bankOctopus});
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin='http://127.0.0.1:'+server.address().port;
  const get=async p=>await(await fetch(origin+p)).text();
  const post=(p,values,site=origin)=>fetch(origin+p,{method:'POST',redirect:'manual',headers:{origin:site},body:new URLSearchParams(values)});
  const list='/banque/justificatifs', refund='/banque/encaissements/3';
  assert.match(await get(list+'/1'),/Référence et montant/);
  assert.doesNotMatch(await get(list+'/1'),/AUTRE-SOCIETE|NOTE-VENTE/);
  assert.match(await get(list+'/4'),/Aucun document correspondant/);
  const gap=await get(list+'/5');
  assert.match(gap,/Montant différent à vérifier/);
  assert.match(gap,/NOV-EXEMPLE/);
  assert.match(gap,/27830.*26620.*1210 de moins/);
  assert.doesNotMatch(gap,/Confirmer le rapprochement|Déposer un justificatif manquant/);
  assert.match(await get(list),/Montant différent à vérifier/);
  assert.equal((await post(list+'/5',{action:'lier',document:13})).status,409);
  assert.equal(bankOctopus.link(5),undefined);
  assert.equal((await post(list+'/1',{action:'lier',document:11})).status,409);
  assert.equal((await post(list+'/1',{action:'lier',document:10},'https://example.test')).status,403);
  assert.equal((await post(list+'/1',{action:'lier',document:10})).status,302);
  assert.equal(credits.bankDetail(1).category,'remboursement');
  assert.match(await get(list+'/1'),/Document lié : NC-23458/);
  assert.equal((await post(list+'/2',{action:'lier',document:10})).status,409);
  assert.equal((await post(list+'/4',{action:'sans_document'})).status,302);
  assert.match(await get(list+'?etat=traite'),/Sans justificatif attendu/);
  assert.equal(calls.length,0);
  const refundPage=await get(refund);
  assert.match(refundPage,/Déposer le PDF enregistré dans Octopus/);
  const pdf_version=refundPage.match(/name="pdf_version" value="([a-f0-9]{64})"/)[1];
  assert.equal((await post(refund+'/deposer-octopus',{})).status,400);
  assert.equal((await post(refund+'/deposer-octopus',{confirmer:'oui',pdf_version:'stale'})).status,409);
  assert.equal((await post(refund+'/deposer-octopus',{confirmer:'oui',pdf_version})).status,302);
  assert.match(await get(refund),/PDF déposé dans la boîte d’import Octopus/);
  assert.equal((await post(refund+'/deposer-octopus',{confirmer:'oui',pdf_version})).status,409);
  assert.equal(calls.length,3);
  assert.deepEqual(Buffer.from(credits.document(3).document),pdf);
});

test('l’alerte d’écart exige un achat du même fournisseur et une date proche',()=>{
  const row={cents:-26620,day:'2026-12-07',payee:'Cabinet Exemple'};
  const doc={id:1,direction:'purchase',credit:0,gross:27830,day:'2026-12-03',supplier:'Cabinet Exemple SRL'};
  assert.equal(amountWarnings(row,[doc])[0].gap,1210);
  for(const other of [{supplier:'Autre Cabinet'},{day:'2026-11-03'},{gross:26620},{gross:47000},{gross:-27830,credit:1},{direction:'sale'}])
    assert.equal(amountWarnings(row,[{...doc,...other}]).length,0);
  assert.equal(amountWarnings({...row,payee:''},[doc]).length,0);
  assert.equal(amountWarnings({...row,cents:26620},[doc]).length,0);
  assert.equal(amountWarnings({...row,cents:-29000},[doc])[0].gap,-1170);
});

test('un achat Peppol et l’écriture Octopus correspondante restent un seul document',()=>{
  const peppol={reference:'26061602',comment:'',supplier:'Lambert SA',day:'2026-12-09',gross:3739,credit:0};
  const booking={reference:'Facture 26061602',comment:'',supplier:'Lambert',day:'2026-12-09',gross:3739,credit:0};
  assert.equal(samePurchaseDocument(peppol,booking),true);
  assert.equal(samePurchaseDocument(peppol,{...booking,gross:2200}),false);
  assert.equal(samePurchaseDocument(peppol,{...booking,reference:'autre',day:'2026-12-10'}),false);
});

test('Banque : les écritures du journal d’achats Octopus deviennent des justificatifs confirmables',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'batibot-bank-books-')), file=path.join(dir,'app.db');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  cashflowStore(file);
  const credits=creditStore(file), store=purchaseStore(file), company='BE0123456789';
  const config=()=>({company,credentials:{user:'essai',password:'non-reel',clientId:'logiciel-test'}});
  store.bind(company,42);store.finish(company,'2026-12-01');
  const db=new DatabaseSync(file);
  t.after(()=>db.close());
  db.exec(`INSERT INTO cashflow_quarters VALUES ('2026-10-01','hash');
    INSERT INTO cashflow_movements(id,period,day,cents,signature,payee,label) VALUES
    (1,'2026-10-01','2026-11-10',22412,'a','PPRO PAYMENT SERVICES','remboursement NC-23458'),
    (2,'2026-10-01','2026-11-12',-8650,'b','SPF FINANCES','amende AMENDE-2026'),
    (3,'2026-10-01','2026-11-05',-26620,'c','Cabinet Exemple','ordre permanent'),
    (4,'2026-10-01','2026-11-20',-5465,'d','IKEA','achat magasin');
    INSERT INTO peppol_purchase_invoices(id,buyer,identity,reference,supplier,day,ht,tax,gross,credit,direction) VALUES
    (10,'BE0123456789','a','NC-23458','FOURNISSEUR X','2026-11-09',-20000,-2412,-22412,1,'purchase'),
    (13,'BE0123456789','d','NOV-EXEMPLE','Cabinet Exemple SRL','2026-11-03',23000,4830,27830,0,'purchase');`);
  const app=express(), reads=[];
  app.use(express.urlencoded({extended:false}));
  app.set('view engine','ejs');
  app.set('views',path.join(__dirname,'../views'));
  const opts={render:(_req,res,view,data)=>res.render(view,{base:'',showNav:false,bodyClass:'',logoVersion:'1',formatDate:s=>s,formatMoney:s=>String(s),formatSignedMoney:require('../src/format').formatSignedMoney,drivePicker:null,...data}),
    redirect:(_req,res,to)=>res.redirect(to)};
  const bankOctopus=installBankOctopus(app,{...opts,file,credits,store,config,now:()=>'2026-12-01',
    salesConfig:()=>({clientId:'logiciel-test',user:'essai',password:'non-reel',expectedDossier:42}),
    readBookings:async args=>{
      reads.push(args);
      assert.equal(args.expectedDossier,42);
      assert.equal(args.from,'2026-07-03');
      return {cursor:'2026-12-01 12:00:00.000',loadedBookyears:[5],bookings:[
        {dossier:42,bookyear:5,journal:'A1',sequence:1,day:'2026-11-08',reference:'AMENDE-2026',comment:'',supplier:'SPF FINANCES',gross:8650,credit:0},
        {dossier:42,bookyear:5,journal:'A1',sequence:2,day:'2026-11-09',reference:'NC-23458',comment:'',supplier:'FOURNISSEUR X',gross:-22412,credit:1},
        {dossier:42,bookyear:5,journal:'A1',sequence:3,day:'2026-11-03',reference:'NOV-EXEMPLE',comment:'',supplier:'Cabinet Exemple SRL',gross:27830,credit:0},
        {dossier:42,bookyear:5,journal:'A1',sequence:4,day:'2026-11-18',reference:'IKEA-7788',comment:'',supplier:'IKEA',gross:5465,credit:0},
      ]};
    }});
  installBankReceiptRoutes(app,{...opts,credits,db:{listInvoices:()=>[]},bankOctopus});
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin='http://127.0.0.1:'+server.address().port;
  const get=async p=>await(await fetch(origin+p)).text();
  const post=(p,values)=>fetch(origin+p,{method:'POST',redirect:'manual',headers:{origin},body:new URLSearchParams(values)});
  const list='/banque/justificatifs';
  const fine=await get(list+'/2');
  assert.match(fine,/SPF FINANCES/);
  assert.match(fine,/AMENDE-2026/);
  assert.match(fine,/Confirmer le rapprochement/);
  assert.doesNotMatch(fine,/achats-peppol\/documents\/b/);
  const peppolRefund=await get(list+'/1');
  assert.match(peppolRefund,/NC-23458/);
  assert.equal((peppolRefund.match(/Confirmer le rapprochement/g)||[]).length,1);
  const gap=await get(list+'/3');
  assert.match(gap,/NOV-EXEMPLE/);
  assert.equal((gap.match(/NOV-EXEMPLE/g)||[]).length,1);
  const ikea=await get(list+'/4');
  const booking=ikea.match(/name="document" value="(b[1-9]\d*)"/)[1];
  assert.equal((await post(list+'/4',{action:'lier',document:booking})).status,302);
  assert.equal(typeof bankOctopus.link(4),'object');
  assert.match(await get(list+'/4'),/Document lié : IKEA-7788/);
  assert.equal((await post(list+'/4',{action:'annuler'})).status,302);
  assert.match(await get(list+'/4'),/IKEA-7788/);
  assert.equal((await post(list+'/2',{action:'sans_document'})).status,302);
  assert.match(await get(list+'?etat=traite'),/Sans justificatif attendu/);
  assert.equal((await post(list+'/2',{action:'annuler'})).status,302);
  assert.ok(reads.length>=1);
  assert.equal((await post(list+'/1',{action:'lier',document:10})).status,302);
  assert.equal(bankOctopus.link(1),10);
});

