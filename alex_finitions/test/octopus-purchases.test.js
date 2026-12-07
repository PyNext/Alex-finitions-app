'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readInvoice } = require('../src/octopus-ubl');
const { vatQuarter } = require('../src/dashboard');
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

test('synchronisation incrémentale : dédoublonne, sépare les trimestres, persiste le contrôle et ne change pas de dossier',async t=>{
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
  assert.deepEqual({...store.overview(buyer,q4).totals},{count:2,ht:20000,tax:2100,gross:22100,pending:2});
  assert.deepEqual({...store.overview(buyer,q1).totals},{count:1,ht:-10000,tax:-2100,gross:-12100,pending:1});
  assert.equal(store.overview(buyer,q1).issues,2);
  const first=store.details(buyer,q4,0).rows[0];
  assert.ok(store.review(buyer,first.id,true));
  assert.equal(store.review('BE9999999999',first.id,false),false);
  assert.equal(purchaseStore(file).overview(buyer,q4).totals.pending,1);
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

test('Accueil et Achats Peppol : le relevé ne change pas la trésorerie et le contrôle est authentifié',async t=>{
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
  assert.match(summary,/Configuration incomplète/);
  assert.match(await(await fetch(base+'/')).text(),/Achats Peppol/);
  const action=base+'/achats-peppol/1/verifier';
  const body=new URLSearchParams({reviewed:'1',period:'2026-10-01'});
  assert.equal((await fetch(action,{method:'POST',body,headers:{Origin:'https://ailleurs.invalid'}})).status,403);
  const review=await fetch(action,{method:'POST',body,headers:{Origin:base},redirect:'manual'});
  assert.ok([302,303].includes(review.status));
  assert.match(await(await fetch(base+page)).text(),/0 à vérifier/);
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
