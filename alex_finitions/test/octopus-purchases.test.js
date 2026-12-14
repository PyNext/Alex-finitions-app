'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readInvoice } = require('../src/octopus-ubl');
const { vatQuarter } = require('../src/dashboard');
const { formatMoney, formatSignedMoney } = require('../src/format');
const { classify,purchaseStore,purchaseConfig,createPurchaseSync } = require('../src/octopus-purchases');

const buyer='BE0800478939', seller='BE0123456789';
function xml({ day='2026-12-29', number='S-86', amount='100.00', tax='21.00', gross='121.00', client=buyer, vendor=seller, currency='EUR', credit=false }={}) {
  const root=credit?'CreditNote':'Invoice';
  const ns='urn:oasis:names:specification:ubl:schema:xsd:';
  return `<${root} xmlns="${ns}${root}-2" xmlns:c="${ns}CommonBasicComponents-2" xmlns:a="${ns}CommonAggregateComponents-2">
  <c:ID>${number}</c:ID><c:IssueDate>${day}</c:IssueDate><c:DocumentCurrencyCode>${currency}</c:DocumentCurrencyCode>
  <a:AccountingSupplierParty><a:Party><a:PartyLegalEntity><c:RegistrationName>Exemple fournisseur</c:RegistrationName></a:PartyLegalEntity>
  <a:PartyTaxScheme><c:CompanyID>${vendor}</c:CompanyID></a:PartyTaxScheme></a:Party></a:AccountingSupplierParty>
  <a:AccountingCustomerParty><a:Party><c:EndpointID schemeID="0208">${client.slice(2)}</c:EndpointID></a:Party></a:AccountingCustomerParty>
  <a:TaxTotal><c:TaxAmount currencyID="${currency}">${tax}</c:TaxAmount></a:TaxTotal>
  <a:LegalMonetaryTotal><c:TaxExclusiveAmount currencyID="${currency}">${amount}</c:TaxExclusiveAmount>
  <c:TaxInclusiveAmount currencyID="${currency}">${gross}</c:TaxInclusiveAmount></a:LegalMonetaryTotal></${root}>`;
}
const configuration = () => ({ company:buyer, credentials:{user:'test',password:'non-reel',clientId:'fictif'} });
const fakeFile = (name,day='2026-12-29')=>({fileName:name+'.xml',fileDate:day});
function api(files) {
  let dossier=53;
  const calls=[];
  const request = async (target,options) => {
    const url=new URL(target), method=options.method||'GET';
    assert.equal(url.host,'service.inaras.be');
    assert.equal(options.redirect,'error');
    calls.push({path:url.pathname,method,since:url.searchParams.get('modifiedTimeStamp')});
    if (url.pathname.endsWith('/authentication')) return Response.json({token:'test-token'});
    if (url.pathname.endsWith('/dossiers')) return Response.json([{dossierKey:{id:dossier}}]);
    if (url.pathname.endsWith('/authentication/connect')) return Response.json({Dossiertoken:'temporary'});
    assert.match(url.pathname,/\/peppolfiles$/);
    if (method==='GET') return Response.json([...files.values()].map(({file})=>file));
    const key=JSON.parse(options.body);
    const found=files.get(key.fileName);
    assert.deepEqual(key,found.file);
    if(typeof found.xml==='number') return new Response(null,{status:found.xml});
    return new Response(found.xml);
  };
  return { calls,request,setDossier(value){dossier=value;} };
}
function temp(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'peppol-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('UBL entrant : destination vérifiée, montants en centimes et aucune TVA devinée',()=> {
  const parsed = readInvoice(Buffer.from(xml()),{ purchaseMode:true });
  assert.equal(classify(parsed,buyer).tax,2100);
  const zero=readInvoice(Buffer.from(xml({tax:'0.00',gross:'100'})),{purchaseMode:true});
  assert.equal(classify(zero,buyer).tax,0);
  for(const [data,state] of [
    [{client:'BE0999999999'},'buyer'],[{vendor:buyer},'outgoing'],[{currency:'GBP'},'currency'],[{gross:'1.00'},'totals']
  ]) assert.equal(classify(readInvoice(Buffer.from(xml(data)),{purchaseMode:true}),buyer).state,state);
  assert.equal(purchaseConfig({octopus_sync:false,octopus_sync_user:'x',octopus_sync_password:'x'},buyer,'id').credentials,null);
  assert.equal(purchaseConfig({octopus_sync:true,octopus_sync_user:'x',octopus_sync_password:'x'},'mauvais','id').credentials,null);
});

test('UBL entrant : accepte la TVA sous un euro sans zéro initial, sans confondre TVAC et solde à payer', async t => {
  const parsed = readInvoice(Buffer.from(xml({amount:'4',tax:'.84',gross:'4.84'}).replace(
    '</a:LegalMonetaryTotal>', '<c:PayableAmount currencyID="EUR">0</c:PayableAmount></a:LegalMonetaryTotal>')),{purchaseMode:true});
  assert.equal(parsed.tax,'0.84');
  const {ht,tax,gross,direction} = classify(parsed,buyer);
  assert.deepEqual({ht,tax,gross,direction},{ht:400,tax:84,gross:484,direction:'purchase'});
  for (const data of [{tax:'.84',gross:'4.85'},{tax:'.',gross:'4.84'},{tax:'.841',gross:'4.84'}]) {
    assert.equal(classify(readInvoice(Buffer.from(xml({amount:'4',...data})),{purchaseMode:true}),buyer).state,'totals');
  }
  const files = new Map([['test.xml',{file:fakeFile('test'),xml:xml({amount:'4',tax:'.84',gross:'4.84'})}]]);
  const store = purchaseStore(path.join(temp(t),'db.sqlite'));
  const sync = createPurchaseSync({store,config:configuration,fetchImpl:api(files).request,now:()=>new Date('2026-12-29T12:00:00Z')});
  await sync.tick();
  await sync.tick();
  const p={...vatQuarter('2026-12-29'),today:'2026-12-29'};
  const overview=store.overview(buyer,p);
  assert.deepEqual({...overview.totals},{count:1,ht:400,tax:84,gross:484});
  assert.equal(overview.issues,0);
});

test('Un document déjà écarté est repris seulement si son original confirme les trois montants, sans doublon',async t=>{
  const file=path.join(temp(t),'db'),store=purchaseStore(file);
  const good=xml({number:'BANQUE-1',day:'2026-10-12',amount:'4',tax:'.84',gross:'4.84'});
  const wrong=xml({number:'BANQUE-2',day:'2026-10-12',amount:'4',tax:'.84',gross:'4.85'});
  const files=new Map();
  for(const [name,source] of [['ancient',good],['second-copy',good],['not-confirmed',wrong]]) {
    const descriptor=fakeFile(name,'2026-10-12');
    files.set(descriptor.fileName,{file:descriptor,xml:source});
    store.record(buyer,descriptor,'totals',1,null,null);
  }
  const sql=new (require('node:sqlite').DatabaseSync)(file);
  sql.exec('DELETE FROM peppol_purchase_totals_recheck'); // These files were left by the old reader.
  sql.close();
  store.bind(buyer,53);
  store.finish(buyer,'2026-12-29');
  const fake=api(files),now=()=>new Date('2026-12-30T12:00Z');
  let temporary=0;
  const request=(target,options)=>{
    if(new URL(target).pathname.endsWith('/peppolfiles')) {
      if((options.method||'GET')==='GET') return Promise.resolve(Response.json([]));
      if(JSON.parse(options.body).fileName==='ancient.xml' && temporary++===0) return Promise.resolve(new Response(null,{status:503}));
    }
    return fake.request(target,options);
  };
  const period=vatQuarter('2026-12-30');
  for(let i=0;i<2;i++) await createPurchaseSync({store:purchaseStore(file),config:configuration,fetchImpl:request,now}).tick();
  assert.deepEqual({...store.overview(buyer,period).totals},{count:1,ht:400,tax:84,gross:484});
  assert.equal(store.overview(buyer,period).issues,1);
  assert.equal(store.details(buyer,period,0).problemFiles[0].name,'not-confirmed.xml');
  const calls=fake.calls.filter(c=>c.method==='POST'&&c.path.endsWith('/peppolfiles')).length;
  await createPurchaseSync({store:purchaseStore(file),config:configuration,fetchImpl:request,now}).tick();
  assert.equal(fake.calls.filter(c=>c.method==='POST'&&c.path.endsWith('/peppolfiles')).length,calls);
});

test('synchronisation incrémentale : dédoublonne, sépare les trimestres, persiste les achats et ne change pas de dossier',async t=>{
  const dir=temp(t), file=path.join(dir,'db.sqlite');
  const files=new Map();
  const put=(name,data,day)=>files.set(name+'.xml',{file:fakeFile(name,day),xml:typeof data==='string'?data:xml(data)});
  put('original',{},'2026-12-30');
  put('copie',{},'2026-12-31');
  put('conflit',{ amount:'200.00',tax:'42.00',gross:'242.00' },'2026-12-31');
  put('avoir',{ credit:true,number:'C-4',day:'2027-01-02' },'2027-01-02');
  put('vente',{vendor:buyer,client:seller},'2027-01-02');
  put('illisible','document non UBL');
  put('tardif',{day:'2026-12-31',number:'S-87',tax:'0',gross:'100'},'2027-01-02');
  const fake=api(files);
  const store=purchaseStore(file);
  const current=()=>new Date('2027-01-02T10:00:00Z');
  const sync=createPurchaseSync({store,config:configuration,fetchImpl:fake.request,now:current});
  await sync.tick();
  assert.equal(sync.status().result,'ok');
  assert.equal(fake.calls[3].since,'2027-01-01 00:00:00');
  const q4=vatQuarter('2026-12-31'),q1=vatQuarter('2027-01-02');
  assert.deepEqual({...store.overview(buyer,q4).totals},{count:2,ht:20000,tax:2100,gross:22100});
  assert.deepEqual({...store.overview(buyer,q1).totals},{count:1,ht:-10000,tax:-2100,gross:-12100});
  assert.equal(store.overview(buyer,q1).issues,2);
  assert.equal(purchaseStore(file).details(buyer,q4,0).rows[0].reference,'S-87');
  assert.deepEqual(store.details('BE9999999999',q4,0).rows,[]);
  const second=createPurchaseSync({store,config:configuration,fetchImpl:fake.request,now:current});
  const downloads=fake.calls.filter(c=>c.method==='POST' && c.path.endsWith('/peppolfiles')).length;
  await second.tick();
  assert.equal(fake.calls.at(-1).since,'2026-12-31 00:00:00');
  assert.equal(fake.calls.filter(c=>c.method==='POST'&&c.path.endsWith('/peppolfiles')).length,downloads);
  fake.setDossier(100);
  await second.tick();
  assert.equal(second.status().result,'direct-dossier-mismatch');
  assert.equal(fake.calls.at(-1).path,'/octopus-rest-api/v1/dossiers');
});

test('un fichier temporairement inaccessible est repris sans bloquer les autres',async t=>{
  const store=purchaseStore(path.join(temp(t),'db'));
  const f=fakeFile('attente'), g=fakeFile('valide');
  const files=new Map([[f.fileName,{file:f,xml:500}],[g.fileName,{file:g,xml:xml()}]]);
  const fake=api(files);
  const sync=createPurchaseSync({store,config:configuration,fetchImpl:fake.request,batchSize:1,now:()=>new Date('2026-12-30T12:00Z')});
  await Promise.all([sync.tick(),sync.tick()]);
  assert.equal(sync.status().result,'partial');
  assert.equal(store.sync(buyer).cursor,null);
  assert.equal(fake.calls.filter(c=>c.path.endsWith('/authentication')).length,1);
  await sync.tick();
  assert.equal(store.overview(buyer,vatQuarter('2026-12-30')).totals.count,1);
  files.set(f.fileName,{file:f,xml:xml({number:'RETRY'})});
  await sync.tick();
  assert.equal(store.sync(buyer).cursor,'2026-12-30');
  assert.equal(store.overview(buyer,vatQuarter('2026-12-30')).totals.count,2);
});

test('Accueil et Achats Peppol : ligne compacte, sans validation ni changement de trésorerie',async t=>{
  const dir=temp(t);
  fs.writeFileSync(path.join(dir,'options.json'),JSON.stringify({octopus_sync:true}));
  process.env.DATA_DIR=dir;
  process.env.INGRESS_MODE='1';
  const db=require('../src/db');
  const { app }=require('../src/server');
  const live=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>live.once('listening',resolve));
  t.after(async()=>{ await new Promise(resolve=>live.close(resolve));db.closeDatabase(); });
  const base='http://127.0.0.1:'+live.address().port;
  const store=purchaseStore(path.join(dir,'app.db'));
  const invoice=readInvoice(Buffer.from(xml({day:'2026-11-15'})),{purchaseMode:true});
  store.record(buyer,fakeFile('fournisseur'),'imported',1,invoice,classify(invoice,buyer));
  const page='/achats-peppol?trimestre=2026-10-01';
  const before=await (await fetch(base+'/solde')).text();
  const summary=await(await fetch(base+page)).text();
  assert.match(summary,/Exemple fournisseur/);
  assert.match(summary,/TVA facturée/);
  assert.match(summary,/Configuration Octopus incomplète/);
  assert.match(await(await fetch(base+'/')).text(),/Documents Octopus/);
  const action=base+'/achats-peppol/1/verifier';
  assert.match(summary,/1 document/);
  assert.match(summary,/aria-label="Retour" href="\/"/);
  assert.doesNotMatch(summary,/Écoute des notifications|Total par date|Synchronisation en lecture seule/);
  assert.match(summary,/record peppol-purchase-row/);
  assert.match(summary,/href="\/achats-peppol\/factures\/1"/);
  assert.doesNotMatch(summary,/Avec référence|peppol-issue-icon/);
  assert.match(await(await fetch(base+page+'&reference=1')).text(),/Exemple fournisseur/);
  store.record(buyer,fakeFile('exception'),'totals',1,invoice,{state:'totals'});
  const withIssue=await(await fetch(base+page)).text();
  assert.match(withIssue,/<summary><span class="proposal-badge peppol-issue-icon" aria-hidden="true">!<\/span><span>1 document non repris<\/span><\/summary>/);
  assert.ok(withIssue.indexOf('1 document non repris') < withIssue.indexOf('peppol-period-card'));
  assert.match(withIssue,/Montants non confirmés/);
  const detail=await (await fetch(base+'/achats-peppol/factures/1')).text();
  assert.match(detail,/Télécharger l’original/);
  assert.doesNotMatch(detail,/Corriger les montants/);
  assert.match(summary,/peppol-purchase-reference[^>]*>SUP|peppol-purchase-reference[^>]*>S-86/);
  assert.doesNotMatch(summary,/Marquer vérifiée|Remettre à vérifier|achats-peppol\/\d+\/verifier/);
  assert.equal((await fetch(action,{method:'POST'})).status,404);
  const after=await(await fetch(base+'/solde')).text();
  assert.equal(before,after);
});

test('signal e-mail : lance la lecture, groupe les appels et n’envoie rien',async t=>{
  const store=purchaseStore(path.join(temp(t),'db'));
  const files=new Map();
  const fake=api(files);
  const sync=createPurchaseSync({store,config:configuration,fetchImpl:fake.request,mailEnabled:true,mailDebounce:1,minInterval:0});
  t.after(()=>sync.stop());
  sync.start();
  const f=fakeFile('signal');
  files.set(f.fileName,{file:f,xml:xml()});
  sync.signal();
  sync.signal();
  for(let i=0;i<20 && sync.status().result!=='ok';i++) await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(sync.status().result,'ok');
  assert.ok(sync.status().lastSignal);
  assert.equal(fake.calls.filter(c=>c.path.endsWith('/authentication')).length,1);
  assert.equal(fake.calls.filter(c=>c.path.endsWith('/peppolfiles') && c.method==='POST').length,1);
  assert.equal(store.overview(buyer,vatQuarter('2026-12-30')).totals.count,1);
});

test('facture non reprise : fiche, original sans copie, correction locale explicite et anti-doublon',async t=>{
  const dir=temp(t), file=path.join(dir,'db');
  const store=purchaseStore(file);
  const filename='20261229_Invoice_BE0123.456.789_ORANGE.reference-longue.xml';
  const descriptor={fileName:filename,fileDate:'2026-12-29'};
  const bad=xml({gross:'122.00'});
  const data=new Map([[filename,{file:descriptor,xml:bad}]]);
  const fake=api(data);
  const clock=()=>new Date('2026-12-30T12:00Z');
  const sync=createPurchaseSync({store,config:configuration,fetchImpl:fake.request,now:clock});
  await sync.tick();
  const period=vatQuarter('2026-12-30');
  assert.equal(store.overview(buyer,period).totals.count,0);
  assert.equal(store.overview(buyer,period).issues,1);
  const id=store.details(buyer,period,0).problemFiles[0].id;
  const {installPurchaseFiles,fileLabel}=require('../src/octopus-purchase-files');
  assert.equal(fileLabel(filename),'ORANGE');
  const express=require('express'),app=express();
  app.use(express.urlencoded({extended:false}));
  installPurchaseFiles(app,{config:configuration,store,fetchImpl:fake.request,now:()=>clock().toISOString().slice(0,10),
    render:(_req,res,_view,model)=>res.json(model),redirect:(_req,res,to)=>res.redirect(to)});
  const live=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>live.once('listening',resolve));
  t.after(()=>new Promise(resolve=>live.close(resolve)));
  const base='http://127.0.0.1:'+live.address().port, link=base+'/achats-peppol/documents/'+id;
  const viewed=await (await fetch(link)).json();
  assert.equal(viewed.canCorrect,true);
  assert.doesNotMatch(JSON.stringify(viewed),/dossierToken|non-reel|temporary/);
  const fetched=await fetch(link+'/original');
  assert.equal(fetched.headers.get('content-type'),'application/octet-stream');
  assert.match(fetched.headers.get('content-disposition'),/^attachment;/);
  assert.equal(await fetched.text(),bad);
  const post=(body,origin=base)=>fetch(link,{method:'POST',headers:{origin},body:new URLSearchParams(body),redirect:'manual'});
  assert.equal((await post({ht:'100',tax:'21',gross:'121'},'https://cross-site.invalid')).status,403);
  assert.equal((await post({ht:'100',tax:'',gross:'121'})).status,400);
  assert.equal((await post({ht:'100',tax:'21',gross:'122'})).status,400);
  const ok=await post({ht:'100,00',tax:'21,00',gross:'121,00'});
  assert.equal(ok.status,302);
  assert.match(ok.headers.get('location'),/trimestre=2026-10-01/);
  assert.equal(store.overview(buyer,period).issues,0);
  assert.equal(store.overview(buyer,period).totals.gross,12100);
  assert.equal((await post({ht:'100',tax:'21',gross:'121'})).status,404);
  const row=store.details(buyer,period,0).rows[0];
  const info=await (await fetch(base+'/achats-peppol/factures/'+row.id)).json();
  assert.equal(info.fileId,id);
  assert.equal(info.invoice.corrected,1);
  assert.ok(fake.calls.every(c=>/\/(?:authentication|dossiers|connect|peppolfiles)$/.test(c.path)));
  assert.equal(data.get(filename).xml,bad);
});

test('liens des anciennes factures : réindexation sans modifier les totaux ni stocker de fichier', async t=>{
  const dir=temp(t), file=path.join(dir,'db'), store=purchaseStore(file);
  const input=xml(), descriptor=fakeFile('ancien');
  const data=new Map([[descriptor.fileName,{file:descriptor,xml:input}]]);
  const fake=api(data);
  const now=()=>new Date('2026-12-30T12:00Z');
  const sync=createPurchaseSync({store,config:configuration,fetchImpl:fake.request,now});
  await sync.tick();
  const prior=store.overview(buyer,vatQuarter('2026-12-30'));
  const sql=new (require('node:sqlite').DatabaseSync)(file);
  sql.exec('DELETE FROM peppol_purchase_sources');
  sql.close();
  assert.equal(store.invoice(buyer,1).file_id,null);
  await sync.tick();
  assert.equal(store.invoice(buyer,1).file_id,1);
  assert.deepEqual(store.overview(buyer,vatQuarter('2026-12-30')),prior);
  assert.deepEqual(fs.readdirSync(dir),['db']);
});

test('relevé Peppol : achats, ventes et notes de crédit séparés sans gonfler les achats',async t=>{
  const store=purchaseStore(path.join(temp(t),'db'));
  const compose=(number, vendor, client, credit=false)=>xml({number,vendor,client,credit}).replace(
    '<a:AccountingCustomerParty><a:Party>', '<a:AccountingCustomerParty><a:Party><a:PartyLegalEntity><c:RegistrationName>Client test</c:RegistrationName></a:PartyLegalEntity>');
  const lines=[
    ['achat',compose('ACHAT-1',seller,buyer)],
    ['vente',compose('VENTE-1',buyer,seller)],
    ['note-achat',compose('AV-A',seller,buyer,true)],
    ['note-vente',compose('AV-V',buyer,seller,true)],
  ].map(([label,xml])=>{ const file=fakeFile(label); return [file.fileName,{file,xml}]; });
  const fake=api(new Map(lines));
  const now=()=>new Date('2026-12-30T12:00Z');
  const sync=createPurchaseSync({store,config:configuration,fetchImpl:fake.request,now});
  await sync.tick();
  const period=vatQuarter('2026-12-30');
  assert.deepEqual(store.details(buyer,period,0,'achats').rows.map(r=>r.reference),['ACHAT-1']);
  const sales=store.details(buyer,period,0,'ventes');
  assert.deepEqual(sales.rows.map(r=>[r.reference,r.supplier]),[['VENTE-1','Client test']]);
  assert.equal(sales.stats[0].gross,12100);
  const credits=store.details(buyer,period,0,'avoirs');
  assert.equal(credits.shown,2);
  assert.deepEqual(credits.stats.map(s=>[s.direction,s.gross]),[['purchase',-12100],['sale',-12100]]);
  assert.equal(store.overview(buyer,period).totals.count,2);
  assert.equal(store.overview(buyer,period).totals.gross,0);
  assert.equal(store.fixedDocuments(buyer,period.from,period.today).length,1);
  for(const [category,amounts] of [['achats',['-']],['ventes',['+']],['avoirs',['-','+']]]) {
    const markup=await require('ejs').renderFile(path.join(__dirname,'../views/octopus-purchases.ejs'),{
      base:'',title:'Documents Peppol',showNav:false,bodyClass:'',logoVersion:'1',formatMoney,formatSignedMoney,formatDate:String,
      period,current:period,previous:'2026-07-01',category,active:true,result:'ok',lastChecked:null,lastSignal:null,mailListening:false,page:1,issues:0,
      ...store.details(buyer,period,0,category),
    });
    assert.deepEqual([...markup.matchAll(/class="peppol-purchase-amount" aria-label="([+-])121,00/g)].map(m=>m[1]),amounts);
  }
});

test('aperçu Peppol : PDF joint ou détail UBL, jamais de lien externe',async t=>{
  const dir=temp(t),store=purchaseStore(path.join(dir,'db'));
  const PDFDocument=require('pdfkit');
  const bytes=await new Promise(resolve=>{
    const pdf=new PDFDocument(), chunks=[];
    pdf.on('data',chunk=>chunks.push(chunk));
    pdf.on('end',()=>resolve(Buffer.concat(chunks)));
    pdf.text('Document de test');pdf.end();
  });
  const inject=(s,extra)=>s.replace(/<\/Invoice>$/,extra+'</Invoice>');
  const extras='<a:OrderReference><c:ID>CATHLEENE</c:ID></a:OrderReference>'+
    '<c:BuyerReference>N/A</c:BuyerReference><a:InvoiceLine><c:InvoicedQuantity>2</c:InvoicedQuantity>'+
    '<c:LineExtensionAmount currencyID="EUR">100.00</c:LineExtensionAmount>'+
    '<a:Item><c:Name>Test &lt;matériel&gt;</c:Name></a:Item></a:InvoiceLine>';
  const attachment=(mime,data)=>
    '<a:AdditionalDocumentReference><a:Attachment><c:EmbeddedDocumentBinaryObject mimeCode="'+mime+'">'+data+
    '</c:EmbeddedDocumentBinaryObject></a:Attachment></a:AdditionalDocumentReference>';
  const withPdf=inject(xml(),extras+attachment('application/pdf',bytes.toString('base64')));
  const withoutPdf=inject(xml({number:'NO-PDF'}),extras+attachment('application/pdf',Buffer.from('not a PDF').toString('base64')));
  assert.deepEqual(readInvoice(Buffer.from(withPdf),{purchaseMode:true}).jobRefs,['CATHLEENE']);
  assert.equal(readInvoice(Buffer.from(withPdf),{purchaseMode:true}).pdf,undefined);
  const files=new Map([['pdf.xml',{file:fakeFile('pdf'),xml:withPdf}],['xml.xml',{file:fakeFile('xml'),xml:withoutPdf}]]);
  const fake=api(files), clock=()=>new Date('2026-12-30T12:00Z'), period=vatQuarter('2026-12-30');
  await createPurchaseSync({store,config:configuration,fetchImpl:fake.request,now:clock}).tick();
  const app=require('express')();
  app.set('view engine','ejs');
  app.set('views',path.join(__dirname,'../views'));
  const projects=[{id:1,name:'Cathleen',address:'Rue du test, Waterloo',client_name:'Cathleen',quote_number:'2026-003'}];
  require('../src/octopus-purchase-files').installPurchaseFiles(app,{config:configuration,store,fetchImpl:fake.request,
    projects:()=>projects,pdfJsPath:'/moteur-pdf',render:(_req,res,view,model)=>res.render(view,{base:'',showNav:false,bodyClass:'',
      logoVersion:'1',formatMoney:String,formatDate:String,...model})});
  const live=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>live.once('listening',resolve));
  t.after(()=>new Promise(resolve=>live.close(resolve)));
  const base='http://127.0.0.1:'+live.address().port+'/achats-peppol/factures/';
  const rows=store.details(buyer,period,0).rows;
  const first=base+rows.find(row=>row.reference==='S-86').id;
  const second=base+rows.find(row=>row.reference==='NO-PDF').id;
  const opened=await (await fetch(first)).text();
  assert.match(opened,/PDF d’origine/);
  assert.match(opened,/data-peppol-pdf/);
  assert.match(opened,/Cathleen · Rue du test, Waterloo · 2026-003 · Nom proche à confirmer/);
  assert.match(opened,/option value="" selected/);
  assert.match(opened,/Télécharger l’original/);
  const served=await fetch(first+'/pdf');
  assert.equal(served.headers.get('cache-control'),'no-store');
  assert.equal(served.headers.get('content-type'),'application/pdf');
  assert.deepEqual(Buffer.from(await served.arrayBuffer()),bytes);
  const fallback=await (await fetch(second)).text();
  assert.match(fallback,/Aperçu de la facture Peppol/);
  assert.match(fallback,/Test &lt;matériel&gt;/);
  assert.doesNotMatch(fallback,/data-peppol-pdf/);
  assert.equal((await fetch(second+'/pdf')).status,404);
});

test('rattachement d’achat : confirmation, choix de Waterloo, protection des doublons et retrait',async t=>{
  const dir=temp(t),file=path.join(dir,'db'),store=purchaseStore(file);
  const db=new (require('node:sqlite').DatabaseSync)(file);
  db.exec(`CREATE TABLE chantiers(id INTEGER PRIMARY KEY);
    INSERT INTO chantiers VALUES (1),(2);
    CREATE TABLE chantier_expenses(id INTEGER PRIMARY KEY,chantier_id,supplier,invoice_number,kind);
    CREATE TABLE vat_purchase_register(id INTEGER PRIMARY KEY,supplier,reference,project_id,chantier_expense_id);`);
  t.after(()=>db.close());
  function add(name,credit=false,client=buyer,ref='Waterloo') {
    const invoice=readInvoice(Buffer.from(xml({number:name,credit,client}).replace(/(<c:ID>[^<]+<\/c:ID>)/,'$1<c:BuyerReference>'+ref+'</c:BuyerReference>')),{purchaseMode:true});
    const owner=client===buyer?buyer:client;
    const values=classify(invoice,owner,true);
    store.record(owner,fakeFile(name),'imported',1,invoice,values);
    return store.details(owner,vatQuarter('2026-12-30'),0,credit?'avoirs':'achats').rows.find(row=>row.reference===name).id;
  }
  const id=add('W-01'), credit=add('W-02',true), other=add('W-03',false,'BE0234567891'), duplicate=add('W-04');
  db.exec("INSERT INTO chantier_expenses VALUES (1,1,'SRL exemple Fournisseur','W - 04','facture')");
  const projects=[1,2].map(n=>({id:n,name:'Chantier '+n,address:n+' rue du Test, Waterloo',client_name:'Client '+n,quote_number:'2026-00'+n,reference:'C260'+n}));
  const express=require('express'),app=express();
  app.use(express.urlencoded({extended:false}));
  require('../src/octopus-purchase-files').installPurchaseFiles(app,{config:()=>({company:buyer}),store,
    projects:()=>projects,now:()=>'2026-12-30',render:(_req,res,_view,model)=>res.json(model),redirect:(_req,res,to)=>res.redirect(to)});
  app.set('view engine','ejs');
  app.set('views',path.join(__dirname,'../views'));
  require('../src/octopus-purchases').installPurchasePages(app,{store,config:()=>({company:buyer}),projects:()=>projects,
    now:()=>'2026-12-30',sync:{status:()=>({result:'ok',lastSignal:null,lastChecked:null})},
    render:(_req,res,view,model)=>res.render(view,{base:'',showNav:false,bodyClass:'',logoVersion:'1',formatMoney:String,formatSignedMoney,formatDate:String,...model})});
  const live=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>live.once('listening',resolve));
  t.after(()=>new Promise(resolve=>live.close(resolve)));
  const origin='http://127.0.0.1:'+live.address().port;
  const base=origin+'/achats-peppol/factures/';
  const send=(i,action,project,auth=origin,extra={})=>fetch(base+i+'/chantier',{redirect:'manual',method:'POST',
    headers:{origin:auth},body:new URLSearchParams({action,project,...extra})});
  const period=vatQuarter('2026-12-30');
  assert.deepEqual(store.projectProposals(buyer,period,projects),[id]);
  const filtered=store.details(buyer,period,0,'achats',[id]);
  assert.equal(filtered.totalDocs,2);
  assert.equal(filtered.shown,1);
  assert.equal(filtered.rows[0].id,id);
  const before=await (await fetch(base+id)).json();
  assert.deepEqual(before.matches.map(x=>x.id),[1,2]);
  assert.equal(store.projectPurchases(buyer,1).length,0);
  assert.equal((await send(id,'attach','1','https://outside.invalid')).status,403);
  assert.equal((await send(id,'attach','3')).status,400);
  assert.equal((await send(credit,'attach','1')).status,404);
  assert.equal((await send(other,'attach','1')).status,404);
  const already=await (await fetch(base+duplicate)).json();
  assert.equal(already.existingProject,1);
  assert.deepEqual(already.matches,[]);
  assert.equal((await send(duplicate,'attach','1')).status,409);
  assert.equal((await send(id,'ignore','')).status,302);
  assert.deepEqual(store.projectProposals(buyer,period,projects),[]);
  assert.equal((await (await fetch(base+id)).json()).invoice.project_ignored,1);
  assert.equal((await send(id,'restore','')).status,302);
  assert.deepEqual(store.projectProposals(buyer,period,projects),[id]);
  const last=add('W-05',false,buyer,'C2601');
  const codeMatch=await (await fetch(base+last)).json();
  assert.deepEqual(codeMatch.matches.map(x=>[x.id,x.reason]),[[1,'Référence du chantier']]);
  assert.equal(store.projectPurchases(buyer,1).length,0);
  const accepted=await send(id,'attach','2');
  assert.equal(accepted.status,302);
  assert.equal(accepted.headers.get('location'),'/achats-peppol?trimestre=2026-10-01&type=achats&chantiers=1&rattache=1');
  const returned=await (await fetch(origin+accepted.headers.get('location'))).text();
  assert.match(returned,/Dépense ajoutée au chantier/);
  assert.match(returned,/W-05/);
  assert.doesNotMatch(returned,/W-01/);
  assert.deepEqual(store.projectProposals(buyer,period,projects),[last]);
  const final=await send(last,'attach','1');
  assert.equal(final.status,302);
  assert.equal(final.headers.get('location'),'/achats-peppol?trimestre=2026-10-01&type=achats&rattache=1');
  const main=await (await fetch(origin+final.headers.get('location'))).text();
  assert.match(main,/Dépense ajoutée au chantier/);
  assert.match(main,/W-01/);
  assert.match(main,/W-05/);
  assert.doesNotMatch(main,/Aucun chantier proposé/);
  assert.deepEqual(store.projectProposals(buyer,period,projects),[]);
  assert.equal((await send(id,'attach','2')).status,302);
  assert.equal((await send(id,'attach','1')).status,409);
  assert.deepEqual(store.projectPurchases(buyer,2).map(p=>[p.id,p.net_cents,p.peppol]),[[id,10000,1]]);
  assert.equal((await send(id,'detach','2')).status,302);
  assert.equal(store.projectPurchases(buyer,2).length,0);
  assert.deepEqual(store.projectProposals(buyer,period,projects),[id]);
  const totalsBefore=store.details(buyer,period,0,'achats').stats;
  const amount=(p,value)=>send(id,'attach',String(p),origin,{mode:'amount',amount:value});
  assert.equal((await amount(1,'60,00')).status,302);
  assert.equal((await amount(1,'60,00')).status,302);
  assert.equal((await amount(2,'40,01')).status,409);
  assert.equal((await amount(2,'-1')).status,409);
  assert.equal((await send(id,'attach','2')).status,409);
  assert.equal((await amount(2,'40')).status,302);
  assert.deepEqual(store.details(buyer,period,0,'achats').stats,totalsBefore);
  assert.deepEqual(store.projectPurchases(buyer,2).map(p=>p.net_cents),[4000]);
  assert.equal(store.projectPurchases(buyer,1).find(p=>p.id===id).net_cents,6000);
  assert.equal((await (await fetch(base+id)).json()).remaining,0);
  assert.equal((await send(id,'detach','2')).status,302);
  assert.equal((await (await fetch(base+id)).json()).remaining,4000);
  assert.equal(store.projectPurchases(buyer,1).find(p=>p.id===id).net_cents,6000);
});

test('répartition Peppol par articles : lecture du document, doublons et facture inchangée',async t=>{
  const file=path.join(temp(t),'db'),store=purchaseStore(file);
  const db=new (require('node:sqlite').DatabaseSync)(file);
  db.exec('CREATE TABLE chantiers(id INTEGER PRIMARY KEY); INSERT INTO chantiers VALUES (1),(2)');
  t.after(()=>db.close());
  const line=(name,value)=>'<a:InvoiceLine><c:LineExtensionAmount currencyID="EUR">'+value+'</c:LineExtensionAmount>'+
    '<a:Item><c:Name>'+name+'</c:Name></a:Item></a:InvoiceLine>';
  const supplier=fakeFile('split'),fake=api(new Map([[supplier.fileName,{file:supplier,
    xml:xml().replace('</Invoice>',line('Câble','60.0000')+line('Prise','40.00')+'</Invoice>')}]]));
  const period=vatQuarter('2026-12-30');
  await createPurchaseSync({store,config:configuration,fetchImpl:fake.request,now:()=>new Date('2026-12-30T12:00Z')}).tick();
  const id=store.details(buyer,period,0,'achats').rows[0].id;
  const app=require('express')();
  app.use(require('express').urlencoded({extended:false}));
  require('../src/octopus-purchase-files').installPurchaseFiles(app,{config:configuration,store,fetchImpl:fake.request,
    projects:()=>[{id:1,name:'Un'},{id:2,name:'Deux'}],render:(_req,res,_view,model)=>res.json(model),redirect:(_req,res,to)=>res.redirect(to)});
  const live=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>live.once('listening',resolve));
  t.after(()=>new Promise(resolve=>live.close(resolve)));
  const origin='http://127.0.0.1:'+live.address().port,href=origin+'/achats-peppol/factures/'+id;
  const model=await (await fetch(href)).json();
  assert.deepEqual(model.linePicker.lines.map(p=>[p.label,p.amount]),[['Câble',6000],['Prise',4000]]);
  const send=(project,line,digest=model.linePicker.digest)=>fetch(href+'/chantier',{redirect:'manual',method:'POST',headers:{origin},
    body:new URLSearchParams({mode:'lines',action:'attach',project,line,digest})});
  assert.equal((await send('1','0','incorrect')).status,409);
  assert.equal((await send('1','0')).status,302);
  assert.equal((await send('2','0')).status,409);
  assert.equal((await send('2','1')).status,302);
  assert.deepEqual(store.allocations(buyer,id).map(p=>p.amount),[6000,4000]);
  assert.equal(store.invoice(buyer,id).gross,12100);
  assert.equal(store.invoice(buyer,id).ht,10000);
});

test('propositions dans le chantier : bon code, choix présélectionnés, retour et protection des répartitions',async t=>{
  const file=path.join(temp(t),'db'),store=purchaseStore(file);
  const db=new (require('node:sqlite').DatabaseSync)(file);
  db.exec('CREATE TABLE chantiers(id INTEGER PRIMARY KEY); INSERT INTO chantiers VALUES (1),(2)');
  t.after(()=>db.close());
  const projects=[{id:1,name:'Client démo',reference:'C2601'},{id:2,name:'Autre client',reference:'C2602'}];
  const line=(name,value,qty)=>'<a:InvoiceLine><c:LineExtensionAmount currencyID="EUR">'+value+'</c:LineExtensionAmount>'+
    '<c:InvoicedQuantity>'+qty+'</c:InvoicedQuantity><a:Item><c:Name>'+name+'</c:Name></a:Item></a:InvoiceLine>';
  const entries=['entier','partiel','sans-lignes','autre','historique'].map(name=>{
    const day=name==='historique'?'2026-09-20':'2026-12-29';
    const file=fakeFile(name,day);
    return [file.fileName,{file,xml:xml({number:name,day}).replace('</Invoice>',
      '<c:BuyerReference>'+(name==='autre'?'C2602':'C2601')+'</c:BuyerReference>'
      +(name==='sans-lignes'?'':line('Câble','60.00',50)+line('Prise','40.00',2))+'</Invoice>')}];
  });
  const fake=api(new Map(entries));
  const now=()=>'2026-12-30';
  await createPurchaseSync({store,config:configuration,fetchImpl:fake.request,now:()=>new Date(now()+'T12:00Z')}).tick();
  const suggestions=store.projectProposalDetails(buyer,now(),projects,1);
  assert.deepEqual(suggestions.map(row=>row.reference).sort(),['entier','historique','partiel','sans-lignes']);
  assert.deepEqual(store.projectProposalDetails(buyer,now(),projects,2).map(row=>row.reference),['autre']);
  assert.deepEqual([...store.projectProposalCounts(buyer,now(),projects)].sort(),[[1,4],[2,1]]);
  const ids=Object.fromEntries(suggestions.map(row=>[row.reference,row.id]));
  const express=require('express'),app=express();
  app.use(express.urlencoded({extended:false}));
  app.set('view engine','ejs');
  app.set('views',path.join(__dirname,'../views'));
  require('../src/octopus-purchase-files').installPurchaseFiles(app,{config:configuration,store,projects:()=>projects,now,fetchImpl:fake.request,
    render:(_req,res,view,model)=>res.render(view,{base:'',showNav:false,bodyClass:'',logoVersion:'1',formatMoney:String,formatDate:String,...model}),redirect:(_req,res,to)=>res.redirect(to)});
  const live=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>live.once('listening',resolve));
  t.after(()=>new Promise(resolve=>live.close(resolve)));
  const origin='http://127.0.0.1:'+live.address().port;
  const href=(name,project=1)=>origin+'/chantiers/'+project+'/achats-peppol/'+ids[name];
  const page=async name=>(await fetch(href(name))).text();
  const form=await page('partiel');
  assert.match(form,/Câble/);
  assert.match(form,/Prise/);
  assert.equal((form.match(/name="line"[^>]+ checked/g)||[]).length,2);
  assert.doesNotMatch(form,/name="project"|Choisir le chantier/);
  const digest=form.match(/name="digest" value="([^"]+)"/)[1];
  const send=(name,lines,project=1,hash=digest)=>fetch(href(name,project),{redirect:'manual',method:'POST',
    headers:{origin},body:new URLSearchParams([['action','attach'],['mode','lines'],['digest',hash],['project','2'],...lines.map(id=>['line',id])])});
  assert.equal((await send('partiel',[0],2)).status,302);
  assert.equal((await send('partiel',[])).status,409);
  assert.deepEqual(store.allocations(buyer,ids.partiel),[]);
  assert.equal((await send('partiel',[0],1,'obsolète')).status,409);
  const postQuantity=(target,fields)=>fetch(target,{redirect:'manual',method:'POST',
    headers:{origin},body:new URLSearchParams({action:'attach',mode:'lines',line:'0',digest,...fields})});
  for(const qty of ['51','0','-1','1,0000001','abc'])
    assert.equal((await postQuantity(href('partiel'),{qty_0:qty})).status,409);
  assert.deepEqual(store.allocations(buyer,ids.partiel),[]);
  const ok=await postQuantity(href('partiel'),{qty_0:'10'});
  assert.equal(ok.headers.get('location'),'/chantiers/1?achat=ajoute#depenses');
  assert.deepEqual(store.allocations(buyer,ids.partiel).map(row=>[row.project_id,row.amount,row.full]),[[1,1200,0]]);
  await send('partiel',[1]);
  assert.deepEqual(store.allocations(buyer,ids.partiel).map(row=>row.amount),[1200]);
  const shared=origin+'/achats-peppol/factures/'+ids.partiel;
  const sharedHtml=await (await fetch(shared)).text();
  assert.match(sharedHtml,/Câble × 10/);
  assert.match(sharedHtml,/name="qty_0"[^>]+value="40"/);
  assert.equal((await postQuantity(shared+'/chantier',{project:'2',qty_0:'41'})).status,409);
  assert.equal((await postQuantity(shared+'/chantier',{project:'2',qty_0:'40'})).status,302);
  assert.deepEqual(store.allocations(buyer,ids.partiel).map(row=>row.amount),[1200,4800]);
  assert.equal(store.invoice(buyer,ids.partiel).ht,10000);
  assert.equal((await send('entier',[0,1])).status,302);
  assert.deepEqual(store.allocations(buyer,ids.entier).map(row=>[row.project_id,row.amount,row.full]),[[1,10000,1]]);
  assert.match(await page('sans-lignes'),/Ajouter la facture entière/);
  store.ignoreProject(buyer,ids['sans-lignes'],true);
  assert.deepEqual(store.projectProposalDetails(buyer,now(),projects,1).map(row=>row.reference),['historique']);
  assert.deepEqual([...store.projectProposalCounts(buyer,now(),projects)].sort(),[[1,1],[2,1]]);
});
