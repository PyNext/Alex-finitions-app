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

test('liste manuelle : rassemble les journaux V de l’exercice sans interroger les achats',async()=>{
  const calls=[];
  const data={
    '/authentication':{token:'test-token'},
    '/dossiers':{Dossiertoken:'temporary-test-token'},
    '/dossiers/37/bookyears':[{bookyearKey:{id:5},startDate:'2026-01-01'}],
    '/dossiers/37/bookyears/5/journals':['A1','V1','V2','V3'].map(journalKey=>({bookyearKey:{id:5},journalKey})),
  };
  const fetchImpl=async(url)=>{
    const u=new URL(url),p=u.pathname.replace('/octopus-rest-api/v1','');
    if(p in data)return Response.json(data[p]);
    const journalKey=u.searchParams.get('journalKey');calls.push(journalKey);
    if(journalKey==='V2')return new Response(null,{status:404});
    assert.ok(['V1','V3'].includes(journalKey));
    return Response.json([{bookyearKey:{id:5},journalKey,documentSequenceNr:1,amount:123.45,currencyCode:'EUR',documentDate:date,comment:'Client démo'}]);
  };
  const out=await listHistoricalSales({fetchImpl,expectedDossier:dossier,year:2026,before:cutoff,allJournals:true,includeUnreferenced:true});
  assert.deepEqual(calls,['V1','V2','V3']);
  assert.deepEqual(out.sales.map(s=>s.journal),['V1','V3']);
  assert.equal(out.sales[1].label,'Client démo');
});

test('lot : aperçu sans écriture, refus du changement, confirmation atomique et retrait sans toucher aux mouvements',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'batibot-historical-')),file=path.join(dir,'app.db');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const bank=cashflowStore(file),credits=creditStore(file);
  const con=new DatabaseSync(file);t.after(()=>con.close());
  con.exec(`CREATE TABLE invoices(id INTEGER PRIMARY KEY, number TEXT, status TEXT, date TEXT);
    CREATE TABLE invoice_lines(invoice_id INTEGER, line_type TEXT, quantity_milli INTEGER, unit_price_cents INTEGER, vat_rate INTEGER);`);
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
    salesRead:async input=>{if(!input.includeUnreferenced)assert.equal(input.before,cutoff);if(input.journal===2)return {sales:[{...sales[2],journal:'V2'}]};return {sales:input.includeUnreferenced?[...sales,{...makeSale(4,10000,''),label:'Client Démo'},{...makeSale(5,15000,'2026-5','2026-04-15'),label:'Vente partielle'}]:sales};},
    render:(_req,res,view,data)=>res.render(view,{base:'',showNav:false,bodyClass:'',logoVersion:'1',formatDate:s=>s,formatMoney:s=>String(s),formatSignedMoney:String,drivePicker:null,...data}),
    redirect:(_req,res,to)=>res.redirect(to)});
  const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  t.after(()=>new Promise(r=>server.close(r)));
  const origin='http://127.0.0.1:'+server.address().port;
  const root='/banque/encaissements',search=root+'/ventes-octopus';
  const post=(route,body,o=origin)=>fetch(origin+route,{method:'POST',redirect:'manual',headers:{origin:o},body:new URLSearchParams(body)});
  const html=async url=>(await fetch(origin+url)).text();
  const opts={year:'2026',journal:'1',before:cutoff};
  const receipts=await html(root);
  assert.match(receipts,/Rechercher les correspondances Octopus/);
  assert.match(receipts,/À traiter <span class="proposal-badge" role="img" aria-label="3 entrées à traiter">3<\/span>/);
  assert.ok(receipts.includes('class="bank-receipt-row-detail" href="'+root+'/'+by(1)+'"'));
  assert.ok(receipts.includes('href="'+root+'/'+by(1)+'/ventes-octopus">Ventes Octopus</a>'));
  assert.doesNotMatch(receipts, />Ouvrir<\/a>/);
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
  assert.doesNotMatch(await html(root+'/'+by(3)+'/ventes-octopus'),/V1\/1[\s<]/);
  assert.match(await html(root+'/'+by(1)),/Lié à l’ancienne vente Octopus/);
  assert.equal(credits.explain(by(1),{category:'autre',note:''}).error.includes('déjà lié'),true);
  assert.equal((await post(search+'/confirmer',{batch:newToken,selected:by(1)})).status,409);
  assert.equal(bank.summary(period).entries,30000);
  assert.equal((await post(root+'/'+by(1)+'/annuler-vente-octopus',{confirm:'oui'})).status,302);
  assert.equal(credits.bankCount(),2);
  con.prepare("UPDATE cashflow_movements SET sales_ref_hash='' WHERE id=?").run(by(1));
  con.exec("INSERT INTO invoices VALUES(1,'2026-001','payee','2026-04-04'); INSERT INTO invoice_lines VALUES(1,'poste',1000,9434,6);");
  con.exec("INSERT INTO invoices VALUES(2,'2026-005','payee','2026-11-15'); INSERT INTO invoice_lines VALUES(2,'poste',1000,100,6);");
  con.prepare("UPDATE cashflow_movements SET invoice_ref_hash=? WHERE id=?").run(require('../src/bank-references').invoiceBankHash('2026-005'),by(1));
  const target=root+'/'+by(1)+'/ventes-octopus';
  assert.match(await html(root),new RegExp(target));
  const manual=await html(target);
  assert.match(manual,/Ventes Octopus/);
  assert.doesNotMatch(manual,/verifier dans Octopus/i);
  assert.doesNotMatch(manual,/name="vente" value="37:5:V1:1"/);
  assert.match(manual,/Même facture dans Batibot/);
  assert.match(manual,/href="\/factures\/1">Voir la facture Batibot/);
  assert.match(manual,/name="vente" value="37:5:V1:5" required/);
  assert.match(manual,/label class="bank-sales-choice bank-sale-selectable" for="octopus-sale-V1-5">\s*<input id="octopus-sale-V1-5"/);
  assert.match(manual,/Paiement partiel · 5000 non rapprochés/);
  assert.match(manual,/Virement reçu avant la facture/);
  assert.match(manual,/Montants croissants/);
  assert.match(manual,/Montant restant inférieur au virement/);
  assert.ok(manual.indexOf('V1/3')<manual.indexOf('V1/1'));
  assert.ok(manual.indexOf('V1/1')<manual.indexOf('V1/5'));
  assert.doesNotMatch(manual,/name="vente" value="37:5:V1:3"/);
  const mismatchOnly=await html(root+'/'+by(3)+'/ventes-octopus?journal=2');
  assert.match(mismatchOnly,/Aucune vente sélectionnable sur cette page pour ce virement de <strong>10000<\/strong>/);
  assert.doesNotMatch(mismatchOnly,/name="vente"|Confirmer le rapprochement/);
  assert.doesNotMatch(manual,/name="vente"[^>]+checked/);
  const manualToken=manual.match(/name="batch" value="([a-f0-9]+)"/)[1];
  assert.equal(credits.historicalKeys().size,0);
  assert.equal((await post(target+'/confirmer',{batch:manualToken,vente:'37:5:V1:1'},'https://extérieur.example')).status,403);
  assert.equal((await post(root+'/'+by(3)+'/ventes-octopus/confirmer',{batch:manualToken,vente:'37:5:V1:1'})).status,409);
  assert.equal((await post(target+'/confirmer',{batch:manualToken,vente:'37:5:V1:3'})).status,409);
  con.exec("UPDATE invoices SET date='2026-04-15' WHERE id=2; UPDATE invoice_lines SET unit_price_cents=14151 WHERE invoice_id=2;");
  assert.equal((await post(target+'/confirmer',{batch:manualToken,vente:'37:5:V1:5'})).status,409);
  assert.equal(credits.historicalKeys().size,0);
  con.exec("UPDATE invoices SET date='2026-11-15' WHERE id=2; UPDATE invoice_lines SET unit_price_cents=100 WHERE invoice_id=2;");
  const freshManual=await html(target);
  const freshManualToken=freshManual.match(/name="batch" value="([a-f0-9]+)"/)[1];
  assert.equal((await post(target+'/confirmer',{batch:freshManualToken,vente:'37:5:V1:5'})).status,302);
  assert.equal(credits.bankDetail(by(1)).sale_sequence,5);
  const linkedPartial=await html(root+'/'+by(1));
  assert.match(linkedPartial,/5000<\/strong> restent à rapprocher/);
  assert.match(linkedPartial,/Virement reçu avant la facture/);
  const remaining=await html(root+'/'+by(3)+'/ventes-octopus');
  assert.match(remaining,/Tous les journaux de ventes/);
  assert.match(remaining,/V1\/5/);
  assert.equal(bank.summary(period).entries,30000);
  con.exec('DELETE FROM invoice_lines; DELETE FROM invoices;');
  con.prepare("UPDATE cashflow_movements SET invoice_ref_hash='' WHERE id=?").run(by(1));
  const later=await post(root+'/'+by(1)+'/annuler-vente-octopus',{confirm:'oui'});
  assert.equal(later.status,302);
  now+=31000;
  const namePreview=await (await post(search,{...opts,names:'oui'})).text();
  assert.match(namePreview,/Nom et montant à vérifier · Client Démo/);
  assert.match(namePreview,new RegExp('name="selected" value="'+by(1)+'" >'));
  assert.equal(credits.historicalKeys().size,0);
});


test('nom et montant : propose une faute simple, distingue le montant et protège les cas ambigus',()=>{
  const row=(id,payee,cents=10000,day='2026-04-08')=>({id,cents,day,payee});
  const sale=(seq,label,cents=10000,day=date)=>({...makeSale(seq,cents,'',day),label});
  const sales=[sale(4,'M. Vignoble Q.'),sale(5,'M. Loze E.',12000),sale(6,'Matthieu Delport',12000)];
  const rows=[row(1,'VIGNOBLÉ QUENTIN'),row(2,'Loze - CHARLEZ',12000),row(3,'Delporte Matthieu',12000),row(4,'Vignoblé',9900)];
  const suggest=(bank,docs)=>proposeHistoricalSales(bank,docs,[],new Set(),{names:true});
  assert.deepEqual(suggest(rows,sales).map(i=>[i.bank.id,i.sale.sequence,i.method]),[[1,4,'name'],[2,5,'name'],[3,6,'name']]);
  assert.deepEqual(suggest([rows[0]],[sales[0],sale(7,'Vignoble QC')]),[]);
  assert.deepEqual(suggest([rows[0],row(8,'VIGNOBLE')],[sales[0]]),[]);
  assert.deepEqual(suggest([row(1,'Client divers')],[sale(4,'Clients divers')]),[]);
  assert.deepEqual(suggest([rows[0]],[sale(4,'Vignoble',10000,'2026-04-09')]),[]);
});


test('paiements partiels Octopus : migration, cumul, refus du dépassement et annulation',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'batibot-historical-partial-')),file=path.join(dir,'app.db');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const bank=cashflowStore(file),credits=creditStore(file),con=new DatabaseSync(file);
  t.after(()=>con.close());
  con.exec(`CREATE TABLE invoices(id INTEGER PRIMARY KEY, number TEXT, status TEXT, date TEXT);
    CREATE TABLE invoice_lines(invoice_id INTEGER, line_type TEXT, quantity_milli INTEGER, unit_price_cents INTEGER, vat_rate INTEGER);
    CREATE TABLE bank_octopus_sale_matches (
      bank_id INTEGER PRIMARY KEY REFERENCES cashflow_movements(id) ON DELETE RESTRICT,
      sale_key TEXT NOT NULL UNIQUE, journal TEXT NOT NULL, sequence INTEGER NOT NULL,
      sale_day TEXT NOT NULL, cents INTEGER NOT NULL CHECK(cents>0)
    );`);
  const period=cashflowPeriod('2026-05-06','trimestre');
  const hdr="Compte;Date de comptabilisation;Numéro d'extrait;Numéro de transaction;Nom contrepartie;Transaction;Montant;Devise;Communications";
  const values=['6673,60','9200,00','9200,01','299,00'];
  const csv=values.map((amount,i)=>['BE00000000000000','2026-04-08',1,i+1,'Client démo','Virement',amount,'EUR',''].join(';'));
  assert.equal(bank.add(period,reviewCashflowFiles([Buffer.from([hdr,...csv].join('\n'))],period)).added,4);
  const old=con.prepare('SELECT id FROM cashflow_movements WHERE cents=29900').get().id;
  con.prepare('INSERT INTO bank_octopus_sale_matches VALUES (?,?,?,?,?,?)').run(old,'37:5:V1:3','V1',3,date,29900);
  const rows=credits.historicalRows({includeUnreferenced:true});
  assert.equal(credits.bankDetail(old).sale_sequence,3);
  assert.equal(credits.historicalBalances('37:5:V1:3').linked,29900);
  assert.equal(con.prepare("PRAGMA index_list('bank_octopus_sale_matches')").all().some(i=>i.origin==='u'),false);
  const sale=makeSale(9,1587360,'','2026-04-16');
  const key='37:5:V1:9', propose=(cents,alreadyLinked)=>({bank:rows.find(r=>r.cents===cents),sale,key,method:'manual',alreadyLinked});
  assert.equal(credits.matchHistoricalSales([{...propose(667360,0),method:'name',sale:{...sale,cents:667360}}]),false);
  assert.equal(credits.matchHistoricalSales([propose(667360,0)]),true);
  assert.equal(credits.historicalBalances(key).linked,667360);
  assert.equal(credits.matchHistoricalSales([propose(920000,0)]),false);
  assert.equal(credits.matchHistoricalSales([propose(920001,667360)]),false);
  assert.equal(credits.matchHistoricalSales([propose(920000,667360)]),true);
  assert.equal(credits.historicalBalances(key).linked,1587360);
  assert.equal(credits.historicalKeys().has(key),true);
  assert.equal(credits.bankDetail(propose(667360,0).bank.id).sale_total,1587360);
  assert.equal(credits.unlinkHistoricalSale(propose(920000,0).bank.id),true);
  assert.equal(credits.historicalBalances(key).linked,667360);
  assert.equal(bank.summary(period).entries,2537261);
});
