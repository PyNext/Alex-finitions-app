'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {DatabaseSync}=require('node:sqlite');
const data=fs.mkdtempSync(path.join(os.tmpdir(),'batibot-sign-flow-'));
process.env.DATA_DIR=data;
process.env.INGRESS_MODE='1';
process.env.BATIBOT_SIGNATURE_DEMO_ORIGIN='https://essai.example.invalid:8443';
const db=require('../src/db');
const {app,directHandler}=require('../src/server');
const {safeOrigin}=require('../src/signature-demo-routes');

test('un lien de signature d’essai donne accès à ses PDF uniquement et crée une tâche unique à J+1',async t=>{
  const local=app.listen(0,'127.0.0.1');
  const direct=require('node:http').createServer(directHandler);
  direct.listen(0,'127.0.0.1');
  await Promise.all([local,direct].map(s=>new Promise(r=>s.once('listening',r))));
  t.after(async()=>{
    await Promise.all([local,direct].map(s=>new Promise(r=>s.close(r))));
    db.closeDatabase();fs.rmSync(data,{recursive:true,force:true});
  });
  const a='http://127.0.0.1:'+local.address().port,b='http://127.0.0.1:'+direct.address().port;
  const opts={method:'POST',redirect:'manual'};
  assert.equal((await fetch(b+'/signature-essai',opts)).status,401);
  assert.equal((await fetch(b+'/a-faire',{redirect:'manual'})).status,302);
  const admin=await(await fetch(a+'/signature-essai',opts)).text();
  const clientPath=admin.match(/href="https:\/\/essai\.example\.invalid:8443(\/devis-essai\/[a-f0-9]{64})"/)[1];
  assert.match(admin,/Aperçu de l’e-mail, sans envoi/);
  const show=await fetch(b+clientPath);
  assert.equal(show.status,200);
  assert.equal(show.headers.get('x-robots-tag'),'noindex, nofollow, noarchive');
  assert.match(show.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  const body=await show.text();
  assert.match(body,/Lire les conditions générales/);
  assert.match(body,/class="quote-scroll"[\s\S]*class="signature-footer"/);
  assert.match(body,/data-signing-pdf data-pdf-url="[^"]+\/devis.pdf"/);
  for(const name of ['pdf.min.mjs','pdf.worker.min.mjs']){
    const asset=await fetch(b+'/devis-essai-lecteur/'+name);
    assert.equal(asset.status,200);
    assert.match(asset.headers.get('content-type'),/javascript/);
    await asset.body.cancel();
  }
  assert.notEqual((await fetch(b+'/devis-essai-lecteur/pdf.sandbox.mjs',{redirect:'manual'})).status,200);
  const bytes=Buffer.from(await (await fetch(b+clientPath+'/devis.pdf')).arrayBuffer());
  assert.equal((bytes.toString('latin1').match(/\/Type \/Page\b/g)||[]).length,2);

  assert.match(body,/Total TVAC[\s\S]*12[\s\u202f]100,00/);
  assert.doesNotMatch(body,/Réglages|Tableau de bord/);
  const form=new URLSearchParams({name:'Cliente Essai',accept:'yes',
    quote_hash:body.match(/name="quote_hash" value="([a-f0-9]{64})"/)[1],
    terms_hash:body.match(/name="terms_hash" value="([a-f0-9]{64})"/)[1]});
  assert.equal((await fetch(b+clientPath+'/attestation.pdf')).status,404);
  assert.equal((await fetch(b+clientPath+'/conditions.pdf')).status,200);
  assert.equal((await fetch(b+clientPath,{...opts,body:form})).status,303);
  assert.equal((await fetch(b+clientPath,{...opts,body:form})).status,303);
  const confirmed=await(await fetch(b+clientPath)).text();
  assert.match(confirmed,/Signature d’essai enregistrée/);
  assert.doesNotMatch(confirmed,/name="accept"/);
  assert.match((await fetch(b+clientPath+'/attestation.pdf')).headers.get('content-type'),/application\/pdf/);
  assert.equal((await fetch(b+'/devis-essai/'+'f'.repeat(64))).status,404);
  assert.doesNotMatch(await(await fetch(a+'/a-faire')).text(),/Acompte à envoyer · Essai/);
  const sql=new DatabaseSync(path.join(data,'app.db'));
  try {
    assert.equal(sql.prepare('SELECT count(*) n FROM demo_signature_offers WHERE signed_ms IS NOT NULL').get().n,1);
    // Simule l’heure du lendemain dans la base d’essai uniquement.
    sql.prepare('UPDATE demo_signature_offers SET remind_ms=?').run(Date.now()-1000);
  } finally { sql.close(); }
  assert.match(await(await fetch(a)).text(),/href="\/a-faire"/);
  for(let i=0;i<2;i++) {
    const todo=await(await fetch(a+'/a-faire')).text();
    assert.equal((todo.match(/Acompte à envoyer · Essai/g)||[]).length,1);
    assert.match(todo,/3[\s\u202f]630,00/);
  }
  assert.deepEqual(db.listQuotes(),[]);
  assert.deepEqual(db.listInvoices(),[]);
  const list=db.chantiers().signatureDemo.reminders();
  assert.equal(list.length,1);
  assert.equal(list[0].invoice_number,null);
  assert.equal(list[0].sent_ms,null);
  const draft='/a-faire/acompte-essai/'+list[0].offer_id;
  assert.match(await(await fetch(a+draft)).text(),/aucun numéro de facture/);
  assert.equal((await fetch(a+draft+'/terminer',opts)).status,302);
  assert.doesNotMatch(await(await fetch(a+'/a-faire')).text(),/Acompte à envoyer · Essai/);
});

test('la base du lien partagé est une origine HTTPS explicite',()=>{
  assert.equal(safeOrigin('https://essai.example.invalid:8443/'),'https://essai.example.invalid:8443');
  for(const s of ['http://example.invalid','https://example.invalid/path','https://a:b@example.invalid','https://example.invalid/?p=1'])assert.equal(safeOrigin(s),'');
});
