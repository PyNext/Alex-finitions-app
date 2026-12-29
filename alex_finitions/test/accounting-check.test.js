'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const express=require('express');
const {DatabaseSync}=require('node:sqlite');
const {installAccountingCheck,compareAccountingPayments,exactAccountingMatches}=require('../src/accounting-check');
const {vatQuarter}=require('../src/dashboard');
const {todayISO}=require('../src/format');
const {listHistoricalSales}=require('../src/octopus-sales-bulk');
const {creditStore}=require('../src/credit-notes');

test('rapport comptable : conserve le sens banque, les écarts et l’incertitude',()=>{
  const doc=(journal,sequence,cents,hash='')=>({dossier:37,bookyear:5,journal,sequence,cents,hash});
  const rows=[
    {cents:-26620,sales_ref_hash:'recurring'},
    {cents:10000,sales_ref_hash:'client'},
    {cents:-10000,sales_ref_hash:'client'},
    {cents:-8000}, {cents:-4000}, {cents:4000,done:1}, {cents:5000,category:'virement'},
  ];
  const entries=[doc('A1',1,27830,'recurring'),doc('V1',2,10000,'client'),doc('A1',3,8000)];
  assert.deepEqual(compareAccountingPayments(rows,entries,['A1','V1']).map(x=>x.status),
    ['difference','found','unfound','possible','unfound','linked','classified']);
  assert.equal(compareAccountingPayments(rows,entries,['V1'])[0].status,'source');
});

test('la lecture d’audit inclut les ventes et achats mais pas les journaux financiers',async()=>{
  const calls=[];
  const fetchImpl=async raw=>{
    const url=new URL(raw),p=url.pathname;
    if(p.endsWith('/authentication'))return Response.json({token:'test'});
    if(p.endsWith('/dossiers'))return Response.json({dossierToken:'test-dossier'});
    if(p.endsWith('/bookyears'))return Response.json([{startDate:'2026-01-01',bookyearKey:{id:5}}]);
    if(p.endsWith('/journals'))return Response.json(['A1','F1','V1'].map(journalKey=>({journalKey,bookyearKey:{id:5}})));
    if(p.endsWith('/relations')) {
      assert.equal(url.searchParams.get('relationId'),'9');
      return Response.json([{relationIdentificationServiceData:{relationKey:{id:9}},name:'Fournisseur test'}]);
    }
    const journalKey=url.searchParams.get('journalKey');calls.push(journalKey);
    return Response.json([{bookyearKey:{id:5},journalKey,documentSequenceNr:1,amount:278.30,documentDate:'2026-04-04',currencyCode:'EUR',relationIdentificationServiceData:{relationKey:{id:9}}}]);
  };
  const out=await listHistoricalSales({fetchImpl,expectedDossier:37,year:2026,before:'2027-01-01',includePurchases:true,includeUnreferenced:true,allJournals:true,nameAmounts:new Set([-27830])});
  assert.deepEqual(calls,['A1','V1']);
  assert.deepEqual(out.journalKeys,calls);
  assert.deepEqual(out.sales.map(s=>s.cents),[27830,27830]);
  assert.equal(out.sales[0].partyName,'Fournisseur test');
  assert.equal(out.sales[1].partyName,undefined);
});

test('vérification depuis l’écran Batibot : rendu sans modification de l’extrait',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'batibot-audit-')),file=path.join(dir,'app.db');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const sql=new DatabaseSync(file);t.after(()=>sql.close());
  const today=todayISO(),period=vatQuarter(today);
  sql.exec(`CREATE TABLE cashflow_movements(id INTEGER PRIMARY KEY,day TEXT,cents INTEGER,payee TEXT,label TEXT,sales_ref_hash TEXT,signature TEXT,invoice_ref_hash TEXT);
    CREATE TABLE bank_octopus_reviews(bank_id INTEGER,invoice_id INTEGER,booking_id INTEGER);
    CREATE TABLE invoices(id INTEGER PRIMARY KEY,number TEXT,date TEXT,status TEXT);
    CREATE TABLE invoice_lines(invoice_id INTEGER, line_type TEXT, quantity_milli INTEGER, unit_price_cents INTEGER, vat_rate INTEGER);`);
  const credits=creditStore(file);
  credits.historicalKeys();
  sql.prepare("INSERT INTO cashflow_movements VALUES(1,?,-26620,'Fournisseur test','','ref-a','s1','')").run(today);
  sql.prepare("INSERT INTO cashflow_movements VALUES(2,?,-2457,'HUBO GOSSELIES','','','s2','')").run(today);
  sql.prepare("INSERT INTO cashflow_movements VALUES(3,?,-6662,'Sans référence','','','s3','')").run(today);
  const app=express();app.use(express.urlencoded({extended:false}));
  app.set('view engine','ejs');app.set('views',path.join(__dirname,'../views'));
  let reads=0;
  installAccountingCheck(app,{file,credits,salesConfig:()=>({expectedDossier:37}),
    read:async opts=>{
      reads++;
      assert.equal(opts.includePurchases,true);
      assert.equal(opts.year,Number(today.slice(0,4)));
      return {journalKeys:['A1','V1'],sales:[
        {dossier:37,bookyear:5,journal:'A1',sequence:1,cents:27830,day:today,hash:'ref-a',numberKeys:[]},
        {dossier:37,bookyear:5,journal:'A1',sequence:2,cents:2457,day:today,hash:'',partyName:'Hubo Gosselies SA',numberKeys:[]},
      ]};
    },
    render:(_req,res,view,data)=>res.render(view,{base:'',showNav:false,bodyClass:'',logoVersion:'1',formatDate:String,formatMoney:String,formatSignedMoney:String,...data})});
  const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  t.after(()=>new Promise(r=>server.close(r)));
  const origin='http://127.0.0.1:'+server.address().port,url=origin+'/banque/verification-comptable';
  assert.match(await (await fetch(url)).text(),/Comparer les extraits et Octopus/);
  assert.equal(reads,0);
  const post=origin=>fetch(url,{method:'POST',headers:{origin},body:new URLSearchParams({period:period.from})});
  assert.equal((await post('https://externe.example')).status,403);
  const report=await (await post(origin)).text();
  assert.equal(reads,1);
  assert.ok(report.includes('Banque à jour au <time datetime="'+today+'">'));
  assert.match(report,/Même référence, montant différent/);
  assert.match(report,/Octopus A1\/1/);
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM bank_octopus_sale_matches').get().n,0);
  assert.match(report,/Lier la correspondance exacte/);
  assert.ok(report.indexOf('accounting-result--missing')<report.indexOf('accounting-result--review'));
  assert.ok(report.indexOf('accounting-result--review')<report.indexOf('accounting-result--exact'));
  const batch=report.match(/name="batch" value="([a-f0-9]+)"/)[1];
  const confirm=(o)=>fetch(url+'/confirmer',{method:'POST',headers:{origin:o},body:new URLSearchParams({batch})});
  assert.equal((await confirm('https://externe.example')).status,403);
  const confirmed=await confirm(origin);
  assert.equal(confirmed.status,200);
  assert.match(await confirmed.text(),/1 rapprochement enregistré dans Batibot/);
  assert.equal(sql.prepare('SELECT bank_id FROM bank_octopus_sale_matches').get().bank_id,2);
  assert.equal((await confirm(origin)).status,409);
  assert.equal(sql.prepare('SELECT SUM(cents) AS total FROM cashflow_movements').get().total,-35739);
  const undo=await fetch(url+'/annuler',{method:'POST',headers:{origin},body:new URLSearchParams({id:'2'})});
  assert.equal(undo.status,200);
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM bank_octopus_sale_matches').get().n,0);
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM bank_octopus_reviews').get().n,0);
});


test('lot exact : garde les noms proches, les doublons et les paiements partiels à vérifier',()=>{
  const row={id:1,cents:-2457,payee:'HUBO GOSSELIES',day:'2026-09-29'};
  const d={dossier:1,bookyear:2,journal:'A1',sequence:3,cents:2457,day:row.day,partyName:'Hubo Gosselies SA',numberKeys:[]};
  const match=(rows,docs)=>exactAccountingMatches(rows,docs,new Set(),new Map());
  assert.equal(match([row],[d]).length,1);
  assert.equal(match([row],[{...d,partyName:'Hubo'}]).length,0);
  assert.equal(match([row],[{...d,cents:6621}]).length,0);
  assert.equal(match([row,{...row,id:2}],[d]).length,0);
  assert.equal(match([row],[d,{...d,sequence:4}]).length,0);
  assert.equal(match([row],[{...d,day:'2026-09-30'}]).length,0);
});
