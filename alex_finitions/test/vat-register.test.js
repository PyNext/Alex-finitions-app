'use strict';

process.env.BATIBOT_VAT_ESTIMATE_ENABLED = '1';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const PDFDocument=require('pdfkit');
const {selectPeriod,previousQuarter,computeVat,readPurchase,checkBank}=require('../src/vat-register');
const {readRegisteredReceipt}=require('../src/receipt-ocr');
const {parseBelfius}=require('../src/fixed-cost-import');
const {todayISO}=require('../src/format');
const FORM=['Compte','Date de comptabilisation','Numéro d’extrait','Numéro de transaction','Nom contrepartie','Transaction','Montant','Devise'];
const csv=(rows)=>Buffer.from([FORM,...rows].map(r=>r.join(';')).join('\n'));
const monthly={id:1,title:'Téléphone Démo',frequency:'mois',vat_basis:'tvac',vat_rate_bps:2100,amount_cents:6050};
const annual={...monthly,id:2,title:'Logiciel Démo',frequency:'an',vat_month:2};
const quarterly={...monthly,id:3,title:'Dépôt Démo',frequency:'trimestre',vat_month:3};

test('cumule les mois atteints et remplace exactement l’échéance rapprochée',()=>{
  const jan=selectPeriod('2027-01-04');
  const feb=selectPeriod('2027-02-01');
  const mar=selectPeriod('2027-03-01');
  const costs=[monthly,annual,quarterly,{...annual,id:4,vat_month:null}];
  const invoices=[{id:7,date:'2027-01-02',status:'validee'},{id:8,date:'2027-01-02',status:'brouillon'},{id:9,date:'2027-04-02',status:'payee'}];
  const sum=()=>({vat6:0,vat21:1600});
  assert.equal(computeVat(invoices,jan,sum,null,costs,[]).balance,550);
  assert.equal(computeVat(invoices,feb,sum,null,costs,[]).planned,3150);
  assert.equal(computeVat(invoices,mar,sum,null,costs,[]).planned,5250);
  const dec=selectPeriod('2026-12-01');
  assert.equal(computeVat([],dec,sum,null,[monthly],[]).planned,3150);
  const p={fixed_id:1,fixed_month:'2027-02',vat_deductible:800};
  const replaced=computeVat(invoices,feb,sum,8000,costs,[p]);
  assert.equal(replaced.planned,2100);
  assert.equal(replaced.balance,-1300);
  assert.equal(replaced.unknown,1);
  assert.equal(computeVat(invoices,feb,sum,8000,costs,[]).balance,-6400);
  assert.equal(previousQuarter(jan),'2026-10-01');
  assert.equal(selectPeriod('2027-01-04','2026-10-01').today,'2026-12-31');
});

test('saisie achat : distingue zéro explicite, montant illisible et TVA déductible partielle',()=>{
  const period=selectPeriod('2026-12-22');
  const body={supplier:'Entreprise Démo',reference:'D202611',day:'2026-11-05',gross:'118,20',vat:'11,20',deductible:'5,60'};
  assert.equal(readPurchase(body,period).deductible,560);
  assert.deepEqual(readPurchase(body,period).errors,[]);
  for(const bad of [{vat:''},{deductible:''},{deductible:'11,21'},{day:'2027-01-05'},{supplier:'  '}])
    assert.ok(readPurchase({...body,...bad},period).errors.length>0);
  assert.deepEqual(readPurchase({...body,vat:'0',deductible:'0'},period).errors,[]);
});

test('proposition de TVA OCR : prélèvement mixte et absence de taux inventé',()=>{
  const raw='Fournisseur : Démo Services SA\nDate de facture : 10/11/2026\nNuméro de facture : DEMO56\nPrécompte 53,67\n509 Frais administratifs 53,33\n593 T.V.A. (TARIF 21,00%) (BASE 53,33) 11,20\nTOTAL €118,20';
  const received=readRegisteredReceipt(raw,'Entreprise Test');
  assert.match(received.vat,/11[,.]20/);
  assert.match(received.gross,/118[,.]20/);
  assert.equal(received.fields.invoice,'DEMO56');
  assert.equal(readRegisteredReceipt('Total TVAC 121,00','').vat,'');
  assert.equal(readRegisteredReceipt(raw+'\n594 T.V.A. (TARIF 6%) (BASE 10,00) 0,60','').vat,'');
});

test('contrôle Belfius sans ambiguïté automatique ni double rapprochement',()=>{
  const period=selectPeriod('2026-12-15');
  const records=[['BEDEMO','02/11/2026','5','1','Démo Services','VIR','-64,53','EUR'],
    ['BEDEMO','04/11/2026','5','2','Inconnu','VIR','-40','EUR']];
  assert.equal(parseBelfius(csv(records)).length,2);
  const entry={id:1,supplier:'Démo Services',day:'2026-10-28',gross:6453};
  let rows=checkBank([csv(records),csv(records)],period,[entry],new Set());
  assert.equal(rows.length,2);
  assert.equal(rows[0].candidate.id,1);
  assert.equal(rows[1].candidate,null);
  assert.equal(checkBank([csv(records)],period,[entry],new Set([rows[0].hash])).at(-1).checked,true);
  const repeated=['BEDEMO','04/11/2026','5','3','Démo Services','VIR','-64,53','EUR'];
  rows=checkBank([csv([...records,repeated])],period,[entry],new Set());
  assert.equal(rows.filter(row=>row.candidate).length,0);
});

test('parcours HTTP : lecture PDF, achat confirmé, doublon, CSV et clôture persistante',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'batibot-vat-workflow-'));
  process.env.DATA_DIR=dir;
  process.env.INGRESS_MODE='1';
  const {app}=require('../src/server');
  const db=require('../src/db');
  const kathleen=db.createClient({name:'Kathleen Exemple'});
  const lea=db.createClient({name:'Léa Démo'});
  const first=db.chantiers().create({client:kathleen,quote:null,name:'Salle de bain Kathleen',address:'Rue Démo 12, 1410 Waterloo',zone:'demo-kath'});
  const second=db.chantiers().create({client:lea,quote:null,name:'Façade Léa',address:'Avenue Exemple 37, 1410 Waterloo',zone:'demo-lea'});
  const unlinked=db.insertQuote({number:'DB-408',date:'2026-10-12',validity_days:30,reference:'Devis extension Démo',
    client_id:lea,client_name:'Léa Démo',jobsite_address:'Rue des Travaux 14, 1310 La Hulpe',default_vat_rate:21,
    status:'brouillon',created_at:'2026-10-12',updated_at:'2026-10-12'});
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>{server.close();fs.rmSync(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const period=selectPeriod(todayISO());
  const prev=previousQuarter(period);
  const get=route=>fetch(base+route);
  const send=(route,body)=>fetch(base+route,{method:'POST',body,redirect:'manual'});
  const invoice=new PDFDocument();
  const pdf=new Promise(resolve=>{
    const chunks=[];invoice.on('data',c=>chunks.push(c));invoice.on('end',()=>resolve(Buffer.concat(chunks)));
  });
  invoice.text('Fournisseur : Démo Services SA');
  invoice.text('Numéro de facture : DTEST1');
  invoice.text('Référence client : Catleen');
  invoice.text('Date de facture : '+period.from);
  invoice.text('Total TVA : 11,20');
  invoice.text('Total TVAC : 118,20');
  invoice.end();
  const doc=new Blob([await pdf],{type:'application/pdf'});
  const read=new FormData();read.append('document',doc,'demo.pdf');
  const parsed=await send('/tva-estimee/achats/lire',read);
  assert.equal(parsed.status,200);
  const fields=await parsed.json();
  assert.match(fields.vat,/11[,.]20/);
  assert.match(fields.gross,/118[,.]20/);
  assert.equal(fields.job_reference,'Catleen');
  const purchase=(extra={})=>{const f=new FormData();
    for(const [k,v] of Object.entries({period:period.from,day:period.from,supplier:'Démo Services SA',reference:'DTEST1',gross:'118,20',vat:'11,20',deductible:'11,20',job_reference:'Catleen',...extra}))f.set(k,v);
    f.set('document',doc,'demo.pdf');return f;};
  assert.equal((await send('/tva-estimee/achats',purchase())).status,302);
  assert.equal((await send('/tva-estimee/achats',purchase())).status,400);
  const page=await(await get('/tva-estimee')).text();
  assert.match(page,/DTEST1/);
  assert.match(page,/11,20\s+€ à récupérer/);
  const stored=await get('/tva-estimee/achats/1/document');
  assert.equal(stored.headers.get('content-type'),'application/pdf');
  assert.deepEqual(Buffer.from(await stored.arrayBuffer()),await pdf);
  const pending=await(await get('/tva-estimee/achats-a-classer')).text();
  assert.match(pending,/Catleen/);
  assert.match(pending,/Salle de bain Kathleen/);
  assert.match(await(await get('/')).text(),/Factures à classer/);
  const suggest=async value=>(await(await send('/tva-estimee/suggestions-chantier',new URLSearchParams({job_reference:value}))).json()).matches;
  assert.deepEqual((await suggest('Catleen')).map(x=>x.id),[first]);
  assert.deepEqual((await suggest('chantier Waterloo')).map(x=>x.id).sort(),[first,second].sort());
  assert.equal((await suggest('La Hulpe'))[0].draftQuoteId,unlinked);
  assert.deepEqual(db.chantiers().expenses(first),[]);
  assert.doesNotMatch(await(await get('/chantiers/'+first)).text(),/DTEST1/);
  assert.equal((await send('/tva-estimee/achats/1',purchase({bucket:'chantier',project_id:'123456789'}))).status,400);
  assert.equal((await send('/tva-estimee/achats/1',purchase({bucket:'chantier',project_id:String(first)}))).status,302);
  assert.ok(!(await(await get('/tva-estimee/achats-a-classer')).text()).includes('DTEST1'));
  assert.match(await(await get('/chantiers/'+first)).text(),/DTEST1/);
  assert.doesNotMatch(await(await get('/chantiers/'+second)).text(),/DTEST1/);
  assert.match((await(await get('/chantiers/'+first+'/synthese')).json()).materials,/107,00/);
  assert.equal(db.chantiers().expenses(first).length,0);
  assert.equal((await send('/tva-estimee/achats/1',purchase({bucket:'stock',project_id:''}))).status,302);
  assert.doesNotMatch(await(await get('/chantiers/'+first)).text(),/DTEST1/);
  assert.ok(!(await(await get('/tva-estimee/achats-a-classer')).text()).includes('DTEST1'));

  const bank=new FormData();
  bank.set('period',period.from);
  const [y,m,d]=period.from.split('-');
  bank.append('statements',new Blob([csv([['BEDEMO',d+'/'+m+'/'+y,'5','1','Démo Services SA','VIR','-118,20','EUR']])]),'demo.csv');
  const compared=await send('/tva-estimee/banque',bank);
  const checked=await compared.text();
  assert.equal(compared.status,200,checked.match(/alert[^]*?\<\/ul>/)?.[0].slice(0,600));
  assert.match(checked,/Facture possible/);
  const hash=/name="hash" value="([a-f0-9]{64})"/.exec(checked)[1];
  assert.equal((await send('/tva-estimee/banque/verifier',new URLSearchParams({period:period.from,hash}))).status,200);
  assert.equal((await send('/tva-estimee/controle',new URLSearchParams({period:period.from,checked:'1'}))).status,400);
  assert.equal((await send('/tva-estimee/controle',new URLSearchParams({period:prev,checked:'1'}))).status,302);
  assert.match(await(await get('/tva-estimee?periode='+prev)).text(),/Contrôle TVA du trimestre · terminé/);
  assert.equal((await send('/tva-estimee/achats/1/supprimer',new URLSearchParams())).status,302);
  assert.equal((await get('/tva-estimee/achats/1/document')).status,404);
  const fixed = (date) => send('/frais-fixes', new URLSearchParams({ title:'Contrat daté Démo', amount:'60,50',
    frequency:'trimestre', vat_basis:'tvac', vat_rate:'21', vat_invoice_date:date }));
  assert.equal((await fixed('2026-02-31')).status,400);
  assert.equal((await fixed(period.from)).status,302);
  assert.match(await(await get('/tva-estimee')).text(),/Contrat daté Démo/);
  const fixedList = await(await get('/frais-fixes')).text();
  const fixedId = /href="\/frais-fixes\/(\d+)"/.exec(fixedList)[1];
  assert.ok((await(await get('/frais-fixes/'+fixedId)).text()).includes('value="'+period.from+'"'));
  const df=await(await get('/factures')).text();
  const rawBank=new FormData();
  const date=d+'/'+m+'/'+y;
  const fullHeader=[...FORM,'Code pays'].join(';');
  const fullCsv=[fullHeader,
    ['BEDEMO',date,'5','2','Amazon Démo','Carte','-100,00','EUR','BE'].join(';'),
    ['BEDEMO',date,'5','3','Vendeur Démo','VIR','-90,00','EUR','NL'].join(';'),
    ['BEDEMO',date,'5','4','Client Démo','VIR','121,00','EUR','BE'].join(';'),
  ].join('\n');
  rawBank.append('statements',new Blob([fullCsv]),'belfius.csv');
  assert.equal((await send('/banque/import',rawBank)).status,200);
  const control=await(await get('/tva-estimee?periode='+period.from+'&banque=1')).text();
  assert.match(control,/TVA particulière ou débours à vérifier \(2\)/);
  assert.match(control,/Indice bancaire : NL/);
  const matched=/Amazon Démo[\s\S]*?mouvement=([a-f0-9]{64})/.exec(control)[1];
  const entry=await(await get('/tva-estimee/achats/nouveau?periode='+period.from+'&mouvement='+matched)).text();
  assert.match(entry,/Recopie les chiffres de la facture/);
  assert.doesNotMatch(entry,/Proposer 21 %/);
  const declaration={bank_hash:matched,reference:'AMAZON-DEMO',supplier:'Amazon Démo',vat_regime:'autoliquidation',gross:'100',vat:'0',deductible:'0',job_reference:''};
  assert.equal((await send('/tva-estimee/achats',purchase(declaration))).status,400);
  assert.equal((await send('/tva-estimee/achats',purchase({...declaration,vat_confirmed:'oui'}))).status,302);
  assert.equal((await send('/tva-estimee/achats',purchase({...declaration,vat_confirmed:'oui'}))).status,400);
  const after=await(await get('/tva-estimee?periode='+period.from+'&banque=1')).text();
  assert.match(after,/1 autoliquidation à revoir/);
  assert.match(after,/Débits traités/);
  const demo=await(await get('/tva-estimee/demo?periode='+period.from)).text();
  assert.match(demo,/DEMO-001/);
  assert.match(demo,/121,00\s+€ TVAC/);
  assert.match(demo,/6,85\s+€ de TVA/);
  assert.doesNotMatch(demo,/Client Démo/);
  assert.doesNotMatch(df,/DEMO-001/);
  assert.doesNotMatch(await(await get('/factures')).text(),/DEMO-001/);
  assert.equal(db.listInvoices().length,0);


});

test('date de référence : début inclus, fin de mois ajustée et échéance remplacée même au trimestre voisin',()=>{
  const cost={...monthly,vat_invoice_date:'2027-01-31',vat_month:4};
  const calc=(today,c=cost,matched=[])=>computeVat([],selectPeriod(today),()=>null,null,[c],[],matched);
  assert.equal(calc('2026-12-31').planned,0);
  assert.deepEqual(calc('2027-02-01').occurrences.map(r=>r.day),['2027-01-31','2027-02-28']);
  assert.deepEqual(calc('2027-03-01').occurrences.map(r=>r.day),['2027-01-31','2027-02-28','2027-03-31']);
  assert.deepEqual(calc('2028-02-29').occurrences.map(r=>r.day),['2028-01-31','2028-02-29']);
  assert.deepEqual(calc('2027-04-04',{...cost,frequency:'trimestre'}).occurrences.map(r=>r.day),['2027-04-30']);
  assert.deepEqual(calc('2027-04-04',{...cost,frequency:'an'}).occurrences,[]);
  assert.equal(calc('2027-03-31',cost,[{fixed_id:1,fixed_month:'2027-03'}]).planned,2100);
  assert.equal(calc('2026-12-31',{...cost,vat_invoice_date:'2026-12-15'},[{fixed_id:1,fixed_month:'2026-12'}]).planned,0);
});

test('contrôle TVA : groupe les cas particuliers sans leur appliquer 21 %, démo isolée',()=>{
  const {groupReview,demoVat}=require('../src/vat-bank-review');
  const rows=[
    {hash:'1',payee:'Orange Belgium',cents:5100,day:'2026-10-01'},
    {hash:'2',payee:'AMZN Marketplace',cents:10000,day:'2026-10-02'},
    {hash:'3',payee:'Vendeur Démo',label:'btw verlegd',cents:9900,day:'2026-10-03'},
    {hash:'4',payee:'Hubo Démo',cents:12100,day:'2026-10-04'},
    {hash:'5',payee:'Virement interne',cents:30000,day:'2026-10-05'},
  ];
  const costs=[{id:10,title:'Orange Internet'}];
  assert.deepEqual(groupReview(rows,costs,new Map()).map(x=>[x.group,x.defaultRate]),[
    ['fixed',null],['special',null],['special',null],['usual',21],['special',null],
  ]);
  assert.equal(groupReview(rows,costs,new Map([['5',{kind:'not_purchase'}]])).at(-1).group,'done');
  const input={day:'2026-10-04',supplier:'Vendeur Démo',reference:'ABC1',gross:'121',vat:'0',deductible:'0',vat_regime:'autoliquidation'};
  assert.equal(readPurchase(input,selectPeriod('2026-10-31')).regime,'autoliquidation');
  assert.equal(readPurchase(input,selectPeriod('2026-10-31')).errors.length,0);
  assert.notEqual(readPurchase({...input,vat:'21'},selectPeriod('2026-10-31')).errors.length,0);
  const demo=demoVat([{payee:'Nom à ne pas copier',cents:12100,day:'2026-10-31'}],'2026-10-31');
  assert.equal(demo.total,685);
  const many=demoVat(Array.from({length:61},()=>({cents:10600,day:'2026-10-31'})),'2026-10-31');
  assert.equal(many.invoices.length,61);
  assert.equal(many.total,61*600);
  assert.ok(many.invoices.every(row=>row.rate===6));
  assert.equal(demo.invoices[0].number,'DEMO-001');
  assert.doesNotMatch(JSON.stringify(demo),/Nom à ne pas copier/);
});
