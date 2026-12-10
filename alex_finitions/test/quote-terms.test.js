'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const PDFDocument=require('pdfkit');
const data=fs.mkdtempSync(path.join(os.tmpdir(),'batibot-quote-terms-'));
process.env.DATA_DIR=data;
process.env.INGRESS_MODE='1';
const db=require('../src/db');
const mailer=require('../src/mail');
const { app }=require('../src/server');

let server, origin;
const base='/api/hassio_ingress/batibot_reservation';
test.before(async()=>{
  server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  origin='http://127.0.0.1:'+server.address().port;
});
test.after(async()=>{
  mailer.resetTransportFactory();
  await new Promise(resolve=>server.close(resolve));
  db.closeDatabase(); fs.rmSync(data,{recursive:true,force:true});
});
const request=(url,body)=>fetch(origin+base+url,{headers:{'x-ingress-path':base},redirect:'manual',method:body?'POST':'GET',body});
const cfg='/devis/reglages';
const payment='Acompte à la signature, payable par virement au plus tard le 17/12/2026. La date de démarrage est confirmée par écrit après réception de l’acompte, déduit de la facture finale.';
function demoPdf(watermark) {
  return new Promise((resolve,reject)=>{
    const doc=new PDFDocument();
    const parts=[];
    doc.on('data',part=>parts.push(part)).on('end',()=>resolve(Buffer.concat(parts))).on('error',reject);
    doc.text('DOCUMENT FICTIF – NE PAS UTILISER').text(watermark).end();
  });
}
function upload(pdf){
  const body=new FormData();
  body.append('terms',new Blob([pdf],{type:'application/pdf'}),'annexe-de-test.pdf');
  return request(cfg,body);
}

test('devis fictif : roue Réglages, PDF valide, aperçu et deux pièces jointes dans un envoi simulé',async t=>{
  const at=new Date().toISOString();
  const client=db.createClient({name:'Client fictif',billing_address:'Rue Exemple',default_vat_rate:21});
  const id=db.insertQuote({number:'2026-099',date:'2026-12-10',validity_days:30,reference:'TEST',responsable:'Démo',
    client_id:client,client_name:'Client fictif',client_vat:'',client_email:'test@example.invalid',client_phone:'',client_billing_address:'Rue Exemple',
    jobsite_address:'Rue Démo',default_vat_rate:21,payment_conditions:payment,remarks:'Semaine envisagée : du 11 au 15 janvier 2027.',
    status:'brouillon',created_at:at,updated_at:at});
  db.replaceLines(id,[
    {line_type:'poste',description:'Chantier fictif',quantity_milli:1000,unit:'u',unit_price_cents:1000000,vat_rate:21},
    {line_type:'poste',description:'Option non retenue',quantity_milli:1000,unit:'u',unit_price_cents:400000,vat_rate:21,is_optional:1},
  ]);
  assert.match(await(await request('/devis')).text(), /class="document-title-row"><h1>[^]*?Devis<\/h1>\s*<a class="document-settings-link" href="[^"]+\/devis\/reglages" aria-label="Réglages des devis"/);
  assert.match(await(await request(cfg)).text(),/Aucun PDF ajouté/);
  assert.equal((await request(cfg+'/conditions.pdf')).status,404);
  assert.equal((await upload(Buffer.from('faux PDF'))).status,400);
  const old=await demoPdf('Version fictive A');
  const current=await demoPdf('Version fictive B');
  assert.equal((await upload(old)).status,302);
  const pathSend='/devis/'+id+'/envoyer';
  const review=async()=>{
    const page=await(await request(pathSend)).text();
    assert.match(page,/Conditions générales \(PDF\)/);
    return page.match(/name="terms_version" value="([a-f0-9]{64})"/)[1];
  };
  const oldHash=await review();
  assert.equal((await upload(current)).status,302);
  const newHash=await review();
  assert.notEqual(newHash,oldHash);
  assert.equal((await request(cfg+'/conditions.pdf?version='+oldHash)).status,409);
  assert.deepEqual(Buffer.from(await(await request(cfg+'/conditions.pdf?version='+newHash)).arrayBuffer()),current);
  assert.equal((await upload(Buffer.from('pas un PDF'))).status,400);
  assert.equal(await review(),newHash);
  const captures=[];
  db.updateSettings({...db.getSettings(),smtp_user:'sender@example.invalid',smtp_password:'not-a-real-password'});
  mailer.setTransportFactory(()=>({sendMail:async message=>{captures.push(message);}}));
  const mail=terms_version=>new URLSearchParams({to:'test@example.invalid',cc:'',subject:'Devis fictif',message:'Test, ne pas envoyer',terms_version});
  assert.equal((await request(pathSend,mail(oldHash))).status,409);
  assert.equal(captures.length,0);
  assert.equal(db.getQuote(id).status,'brouillon');
  const commands=[];
  const draw=PDFDocument.prototype.text;
  t.mock.method(PDFDocument.prototype,'text',function(value,...args){
    commands.push(String(value));return draw.call(this,value,...args);
  });
  assert.equal((await request(pathSend,mail(newHash))).status,302);
  assert.equal(captures.length,1);
  assert.equal(captures[0].to,'test@example.invalid');
  assert.deepEqual(captures[0].attachments.map(a=>a.filename),['devis-2026-099.pdf','conditions-generales.pdf']);
  assert.deepEqual(captures[0].attachments[1].content,current);
  const deposit=commands.find(value=>value.startsWith('• Acompte 30 %'));
  assert.match(deposit,/3[\s\u202f]630,00\s+€[\s\S]*8[\s\u202f]470,00\s+€/);
  assert.ok(commands.includes(payment));
  assert.ok(commands.indexOf(deposit)<commands.indexOf('Pour le client'));
});

test('du texte au PDF : provenance des réglages, texte conservé, PDF stable et version remplacée',async()=>{
  const text='Échéances et acompte\n\nTexte fictif : réception après virement.\n<exemple> non interprété.';
  const params=new URLSearchParams({terms_text:text});
  const saved=await request(cfg+'/texte?depuis=reglages',params);
  assert.equal(saved.status,302);
  assert.equal(saved.headers.get('location'),base+cfg+'?depuis=reglages&ok=1');
  const html=await(await request(cfg+'?depuis=reglages')).text();
  assert.match(html,/Texte saisi/);
  assert.match(html,/&lt;exemple&gt; non interprété/);
  assert.match(html,/textarea name="terms_text"[^>]+>Échéances et acompte/);
  const version=html.match(/conditions\.pdf\?version=([a-f0-9]+)/)[1];
  const pdf=Buffer.from(await(await request(cfg+'/conditions.pdf?version='+version)).arrayBuffer());
  assert.equal(pdf.subarray(0,4).toString(),'%PDF');
  assert.match(pdf.toString('latin1'),/\/BaseFont\s+\/[A-Z]+\+Montserrat-Regular/);
  assert.equal((await request(cfg+'/texte',new URLSearchParams({terms_text:'   '}))).status,400);
  assert.equal((await request(cfg+'/conditions.pdf?version='+version)).status,200);
  assert.equal((await upload(await demoPdf('Retour au PDF'))).status,302);
  assert.match(await(await request(cfg)).text(),/PDF importé/);
  assert.equal((await request(cfg+'/conditions.pdf?version='+version)).status,409);
});

test('réglages des factures : enregistre un nouveau délai, conserve les autres réglages et laisse les factures historiques intactes',async()=>{
  const route='/reglages/factures';
  assert.match(await(await request(route)).text(),/value="15"/);
  const existing=db.getSettings();
  const invalid=await request(route,new URLSearchParams({invoice_due_days:'366'}));
  assert.equal(invalid.status,400);
  assert.match(await(await request(route)).text(),/value="15"/);
  assert.equal((await request(route,new URLSearchParams({invoice_due_days:'30'}))).status,302);
  assert.deepEqual(db.getSettings(),existing);
  assert.match(await(await request(route)).text(),/value="30"/);
  const q=db.listQuotes()[0];
  assert.equal(db.acceptSentQuote(q.id),true);
  const draft=await request('/devis/'+q.id+'/facturer',new URLSearchParams({}));
  assert.equal(draft.status,302);
  const doc=db.invoiceForQuote(q.id);
  const invoice=db.getInvoice(doc.id);
  assert.equal((Date.parse(invoice.due_date)-Date.parse(invoice.date))/86400000,30);
  assert.equal((await request(route,new URLSearchParams({invoice_due_days:'10'}))).status,302);
  assert.equal(db.getInvoice(doc.id).due_date,invoice.due_date);
});

test('la roue Factures et le menu Réglages ouvrent le même écran, avec le bon retour',async()=>{
  const listing=await(await request('/factures')).text();
  assert.match(listing,/class="document-title-row"><h1>[^]*?Factures[^]*?<\/h1>\s*<a class="document-settings-link" href="[^"]+\/reglages\/factures\?depuis=factures" aria-label="Réglages des factures"/);
  const fromList=await(await request('/reglages/factures?depuis=factures')).text();
  const fromSettings=await(await request('/reglages/factures')).text();
  assert.match(fromList,/aria-label="Retour" href="[^"]+\/factures"/);
  assert.match(fromSettings,/aria-label="Retour" href="[^"]+\/reglages"/);
  const saved=await request('/reglages/factures?depuis=factures',new URLSearchParams({invoice_due_days:'20'}));
  assert.equal(saved.headers.get('location'),base+'/reglages/factures?depuis=factures&ok=1');
});

test('Mise en page : bouton en attente et inactif dans les réglages des deux documents',async()=>{
  for(const path of [cfg,'/reglages/factures']){
    const html=await(await request(path)).text();
    assert.match(html,/<button type="button" class="secondary document-layout-pending" disabled>\s*<span>Mise en page<\/span><small>En attente<\/small>/);
  }
});
