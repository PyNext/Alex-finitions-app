'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const data=fs.mkdtempSync(path.join(os.tmpdir(),'batibot-project-billing-'));
process.env.DATA_DIR=data;
process.env.INGRESS_MODE='1';
const db=require('../src/db');
const { app }=require('../src/server');
const { summarize, formatFixed }=require('../src/format');
const { spawnSync }=require('node:child_process');
const { randomUUID }=require('node:crypto');
const { DatabaseSync }=require('node:sqlite');

let server, origin;
const base='/api/hassio_ingress/batibot_chantier123';
test.before(async()=>{
  server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  origin='http://127.0.0.1:'+server.address().port;
});
test.after(async()=>{
  await new Promise(resolve=>server.close(resolve));
  db.closeDatabase(); fs.rmSync(data,{recursive:true,force:true});
});
function request(url,params) {
  return fetch(origin+base+url,{headers:{'x-ingress-path':base},redirect:'manual',method:params?'POST':'GET',body:params});
}
const form=(obj)=>new URLSearchParams(obj);
const seq=async(promise)=>{
  const r=await promise;
  const location=r.headers.get('location');
  assert.equal(r.status,302,r.status!==302?await r.text():'');
  return Number(location.split('/').at(-1));
};
function project(name, quote=null, client=db.createClient({name:'Client '+name,billing_address:'Rue Facture 1',default_vat_rate:21})) {
  return db.chantiers().create({client,quote,name,address:'Rue Chantier 2',zone:name});
}
function billForm(id,{stamp='',date='2026-03-01',rows=db.getInvoiceLines(id),reverseConfirm=false}={}) {
  const values=form({client_id:'snapshot', action:'validate', date,due_date:'2026-03-20',
    default_vat_rate:'21',jobsite_address:'Rue Chantier 2',project_stamp:stamp});
  if (reverseConfirm) values.set('reverse_confirm','oui');
  for (const row of rows) {
    for(const [key,val] of Object.entries({type:row.line_type,description:row.description,qty:formatFixed(row.quantity_milli,3),
      unit:row.unit,price:formatFixed(row.unit_price_cents,2),vat:row.vat_rate})) values.append('line_'+key,val);
  }
  return values;
}
function create(id,kind,extra={}) { return request('/chantiers/'+id+'/facturation',form({kind,vat:'21',...extra})); }
function expense(id, day, cents) {
  db.chantiers().saveExpense(id,null,{day,description:'Marchandise',quantity:1000,supplier:'Stock',invoice:'',reference:'',net:cents,payment:'',kind:'stock',source:''});
}

test('chantier sans devis : un acompte, deux avancements, facture finale qui déduit sans doubler et archive',async()=>{
  const id=project('Chantier sans devis');
  const root='/chantiers/'+id;
  assert.match(await(await request(root)).text(),/Créer une facture/);
  assert.match(await(await request(root+'/facturation')).text(),/Aucun acompte n’est déduit/);
  const a=await seq(create(id,'acompte',{amount:'2000,00'}));
  assert.equal(await seq(create(id,'acompte',{amount:'2000,00'})),a);
  assert.equal(db.getInvoice(a).quote_id,null);
  assert.equal(db.getInvoice(a).number,null);
  assert.equal(db.getInvoice(a).jobsite_address,'Rue Chantier 2');
  assert.equal(db.getInvoice(a).client_billing_address,'Rue Facture 1');
  assert.equal((await request('/factures/'+a,billForm(a))).status,302);
  assert.equal(db.chantiers().get(id).archived,0);
  for (const [d,h,amount] of [['2026-01-08',8,10000],['2026-01-10',5,20000]]) {
    expense(id,d,amount);
    db.chantiers().saveDay(id,d,{arrival:Date.parse(d+'T08:00:00+01:00'),departure:Date.parse(d+'T'+(8+h)+':00:00+01:00'),people:1});
  }
  const b=await seq(create(id,'avancement',{from:'2026-01-08',to:'2026-01-08'}));
  assert.equal(summarize(db.getInvoiceLines(b)).htva,47500);
  assert.equal((await request('/factures/'+b,billForm(b))).status,302);
  const overlap=await create(id,'avancement',{from:'2026-01-07',to:'2026-01-09'});
  assert.equal(overlap.status,400);
  assert.match(await overlap.text(),/recoupe un avancement/);
  const c=await seq(create(id,'avancement',{from:'2026-01-10',to:'2026-01-10'}));
  assert.equal(summarize(db.getInvoiceLines(c)).htva,45500);
  assert.equal((await request('/factures/'+c,billForm(c))).status,302);
  assert.equal(db.chantiers().get(id).archived,0);
  const final=await seq(create(id,'finale'));
  assert.equal(summarize(db.getInvoiceLines(final)).htva,93000);
  const priorPath=root+'/facturation/anterieure';
  let html=await(await request('/factures/'+final)).text();
  const oldStamp=html.match(/name="project_stamp" value="([^"]+)"/)[1];
  assert.match(html,/Acompte déjà facturé/);
  assert.match(html,/Avancement déjà facturé/);
  assert.equal((await request(priorPath,form({priorKind:'acompte',date:'2026-01-02',ref:'EXT-12',amount:'500',vat:'21'}))).status,302);
  assert.equal((await request(priorPath,form({priorKind:'acompte',date:'2026-01-02',ref:'ext-12',amount:'500',vat:'21'}))).status,400);
  const fullWorks=[{line_type:'poste',description:'Ensemble des travaux',quantity_milli:1000,unit:'forfait',unit_price_cents:800000,vat_rate:21}];
  const stale=await request('/factures/'+final,billForm(final,{stamp:oldStamp,rows:fullWorks}));
  assert.equal(stale.status,409);
  assert.match(await stale.text(),/factures précédentes ont changé/);
  assert.equal(db.getInvoice(final).number,null);
  assert.equal(summarize(db.getInvoiceLines(final)).htva,93000); // Transaction annulée.
  html=await(await request('/factures/'+final)).text();
  const stamp=html.match(/name="project_stamp" value="([^"]+)"/)[1];
  assert.match(html,/EXT-12/);
  const badRate=await request('/factures/'+final,billForm(final,{stamp,rows:[{...fullWorks[0],vat_rate:6}]}));
  assert.equal(badRate.status,409);
  const saved=await request('/factures/'+final,billForm(final,{stamp,rows:fullWorks}));
  assert.equal(saved.status,302,saved.status!==302?await saved.text():'');
  const finalLines=db.getInvoiceLines(final);
  assert.equal(summarize(finalLines).htva,457000);
  assert.equal(finalLines.filter(l=>l.unit_price_cents<0).length,4);
  assert.equal(db.getInvoice(a).status,'validee'); // Toujours à encaisser.
  assert.equal(db.chantiers().get(id).archived,1);
  assert.doesNotMatch(await(await request('/chantiers')).text(),/Chantier sans devis/);
  assert.match(await(await request('/chantiers?anciens=1')).text(),/Chantier sans devis/);
  assert.match(await(await request(root)).text(),/Archivé/);
  assert.match(await(await request('/factures/'+final)).text(),/-2\s000,00\s€/);
  assert.equal((await request('/factures/'+final+'/pdf')).headers.get('content-type'),'application/pdf');
  assert.equal((await create(id,'finale')).status,400);
  const p=db.chantiers();
  assert.equal(p.event(id,p.token(id),{zone:'Chantier sans devis',event:'enter'}).status,409);
});

test('un régime sans TVA non identifié bloque la finale, sans mélange avec le devis',async()=>{
  const client=db.createClient({name:'Méthodes séparées',default_vat_rate:21});
  const quote=db.insertQuote({number:'2026-898',date:'2026-01-01',validity_days:30,status:'accepte',client_id:client,client_name:'Méthodes séparées',default_vat_rate:21,
    created_at:'2026-01-01T10:00:00Z',updated_at:'2026-01-01T10:00:00Z'});
  const id=project('Chantier avec acompte antérieur',quote,client);
  const path='/chantiers/'+id+'/facturation/anterieure';
  assert.equal((await request(path,form({priorKind:'acompte',date:'2026-01-01',ref:'ANCIEN-1',amount:'2000',vat:'0'}))).status,302);
  assert.equal((await request('/devis/'+quote+'/facturer',form({}))).status,409);
  const inv=await seq(create(id,'finale'));
  const r=await request('/factures/'+inv,billForm(inv,{stamp:db.chantiers().billing.deductions(id).stamp,
    rows:[{line_type:'poste',description:'Travaux',quantity_milli:1000,unit:'forfait',unit_price_cents:800000,vat_rate:21}]}));
  assert.equal(r.status,409);
  assert.match(await r.text(),/sans TVA, hors autoliquidation/);
  assert.equal(db.getInvoice(inv).number,null);
  assert.equal(db.chantiers().get(id).archived,0);
});

test('migration de la contrainte devis obligatoire : ni perte de lignes ni perte de références',()=>{
  const dir=path.join(data,'migration');
  fs.mkdirSync(dir);
  const sql=new DatabaseSync(path.join(dir,'app.db'));
  const source=new DatabaseSync(path.join(data,'app.db'));
  try {
    const ddl=name=>source.prepare('SELECT sql FROM sqlite_master WHERE name=?').get(name).sql;
    sql.exec(ddl('clients')+';'+ddl('quotes')+';'+ddl('invoices').replace('quote_id INTEGER UNIQUE','quote_id INTEGER NOT NULL UNIQUE')+';'+ddl('invoice_lines').replace('vat_rate IN (0, 6, 21)','vat_rate IN (6, 21)')+';');
    sql.exec(`INSERT INTO quotes (id,number,date,created_at,updated_at,validity_days,default_vat_rate,status) VALUES (10,'2026-010','2026-02-01','2026-02-01','2026-02-01',30,21,'accepte');
      INSERT INTO invoices (id,quote_id,quote_number,date,due_date,default_vat_rate) VALUES (9,10,'2026-010','2026-02-01','2026-02-20',21);
      INSERT INTO invoice_lines VALUES(9,0,'poste','Ligne historique',1000,'forfait',12345,21);
      CREATE TABLE fixture_reference (invoice_id INTEGER REFERENCES invoices(id)); INSERT INTO fixture_reference VALUES (9);`);
  } finally { sql.close();source.close(); }
  try {
    for (let i=0;i<2;i++) {
      const connection=db.openDatabase(dir);
      assert.equal(connection.prepare("PRAGMA table_info(invoices)").all().find(c=>c.name==='quote_id').notnull,0);
      assert.equal(db.getInvoice(9).quote_id,10);
      assert.equal(db.getInvoiceLines(9)[0].unit_price_cents,12345);
      assert.match(connection.prepare("SELECT sql FROM sqlite_master WHERE name='invoice_lines'").get().sql,/vat_rate IN \(0, 6, 21\)/);
      assert.equal(connection.prepare('SELECT invoice_id FROM fixture_reference').get().invoice_id,9);
      assert.deepEqual(connection.prepare('PRAGMA foreign_key_check').all(),[]);
    }
  } finally { db.openDatabase(data); }
});

test('autoliquidation : régime explicite, acompte repris, validation confirmée, PDF et note de crédit sans TVA',async()=>{
  const invalid=project('Sans TVA client valide');
  const rejected=await create(invalid,'acompte',{vat:'reverse',amount:'2000'});
  assert.equal(rejected.status,400);
  assert.match(await rejected.text(),/numéro de TVA belge valide/);

  const rootDigits='01234567';
  const clientVat='BE'+rootDigits+String(97-Number(rootDigits)%97).padStart(2,'0');
  const client=db.createClient({name:'Société fictive',vat_number:clientVat,default_vat_rate:21});
  const projectId=project('Travaux fictifs bureaux',null,client);
  const route='/chantiers/'+projectId;
  assert.equal((await request(route+'/facturation/anterieure',form({priorKind:'acompte',date:'2026-01-02',ref:'EXT-REV-1',amount:'2000',vat:'reverse'}))).status,302);

  expense(projectId,'2026-02-01',10000);
  const advance=await seq(create(projectId,'avancement',{vat:'reverse',from:'2026-02-01',to:'2026-02-01'}));
  const advancePath='/factures/'+advance;
  assert.equal(summarize(db.getInvoiceLines(advance)).base0,11500);
  let page=await(await request(advancePath)).text();
  assert.match(page,/name="reverse_confirm"/);
  assert.doesNotMatch(page,/name="line_vat"[^>]*>\s*<option/);
  const blocked=await request(advancePath,billForm(advance));
  assert.equal(blocked.status,409);
  assert.match(await blocked.text(),/Confirme que les travaux sont éligibles/);
  assert.equal(db.getInvoice(advance).number,null);
  assert.equal((await request(advancePath,billForm(advance,{reverseConfirm:true}))).status,302);
  assert.equal(db.chantiers().get(projectId).archived,0);

  const note=await request(advancePath+'/note-de-credit',form({date:'2026-03-02',mode:'partial',base0:'15,00',reason:'Correction des matériaux',confirm:'oui',token:randomUUID()}));
  assert.equal(note.status,302,note.status!==302?await note.text():'');
  page=await(await request(advancePath)).text();
  assert.match(page,/15,00\s€/);
  assert.match(page,/100,00\s€/);
  const notePDFPath=page.match(/href="[^"]*?(\/factures\/\d+\/notes-de-credit\/\d+\/pdf)"/)[1];
  assert.equal((await request(notePDFPath)).headers.get('content-type'),'application/pdf');

  const finalId=await seq(create(projectId,'finale',{vat:'reverse'}));
  const finalPath='/factures/'+finalId;
  const recap=await(await request(finalPath)).text();
  assert.match(recap,/EXT-REV-1/);
  const stamp=recap.match(/name="project_stamp" value="([^"]+)"/)[1];
  // Browser or an old request cannot introduce a taxable line in a reverse-charge invoice.
  const works=[{line_type:'poste',description:'Travaux fictifs',quantity_milli:1000,unit:'forfait',unit_price_cents:800000,vat_rate:21}];
  const saved=await request(finalPath,billForm(finalId,{stamp,rows:works,reverseConfirm:true}));
  assert.equal(saved.status,302,saved.status!==302?await saved.text():'');
  const lines=db.getInvoiceLines(finalId);
  assert.deepEqual(lines.map(l=>[l.unit_price_cents,l.vat_rate]),[[800000,0],[-10000,0],[-200000,0]]);
  const sums=summarize(lines);
  assert.equal(sums.htva,590000);
  assert.equal(sums.tvac,590000);
  assert.equal(sums.vat6+sums.vat21,0);
  assert.equal(db.chantiers().get(projectId).archived,1);
  const pdf=await request(finalPath+'/pdf');
  assert.match(pdf.headers.get('content-type'),/application\/pdf/);
  const extract=spawnSync('pdftotext',['-layout','-','-'],{input:Buffer.from(await pdf.arrayBuffer()),encoding:'utf8'});
  if (extract.error?.code!=='ENOENT') {
    assert.equal(extract.status,0,extract.stderr);
    assert.match(extract.stdout,/En l'absence de contestation par écrit/);
    assert.match(extract.stdout,/EXT-REV-1/);
    assert.match(extract.stdout,/5\s900,00/);
    assert.doesNotMatch(extract.stdout,/TVA (?:6|21|0)\s*%/);
  }
  assert.equal((await request(finalPath+'/payer',form({paid_on:'2026-03-03'}))).status,302);
  assert.equal(db.getInvoice(finalId).status,'payee');
});

test('la finale ne recalcule pas un acompte en autoliquidation au taux normal',async()=>{
  const id=project('Régimes incompatibles');
  const root='/chantiers/'+id;
  assert.equal((await request(root+'/facturation/anterieure',form({priorKind:'acompte',date:'2026-01-02',ref:'REV-2',amount:'2000',vat:'reverse'}))).status,302);
  const inv=await seq(create(id,'finale'));
  const r=await request('/factures/'+inv,billForm(inv,{stamp:db.chantiers().billing.deductions(id).stamp,
    rows:[{line_type:'poste',description:'Travaux',quantity_milli:1000,unit:'forfait',unit_price_cents:800000,vat_rate:21}]}));
  assert.equal(r.status,409);
  assert.match(await r.text(),/même régime/);
  assert.equal(db.getInvoice(inv).number,null);
});
