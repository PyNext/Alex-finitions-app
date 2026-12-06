'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {vatStore}=require('../src/vat-register');
const {todayISO}=require('../src/format');

test('TVA et simulation en pause par défaut, données et autres parcours conservés',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'batibot-vat-paused-'));
  delete process.env.BATIBOT_VAT_ESTIMATE_ENABLED;
  process.env.DATA_DIR=dir;
  process.env.INGRESS_MODE='1';
  const db=require('../src/db');
  const {app}=require('../src/server');
  const file=path.join(dir,'app.db');
  const store=vatStore(file);
  const bytes=Buffer.from('%PDF-1.6\nJustificatif fictif');
  const purchase=store.save({day:todayISO(),supplier:'Exemple Démo',reference:'DEMO-016',key:'identity-test',gross:12100,
    vat:2100,deductible:2100,fixedId:null,fixedMonth:null,chantierId:null,jobReference:'',bucket:'stock',projectId:null},
    {mime:'application/pdf',buffer:bytes}).lastInsertRowid;
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(async()=>{ await new Promise(resolve=>server.close(resolve));db.closeDatabase();fs.rmSync(dir,{recursive:true,force:true}); });
  const base='http://127.0.0.1:'+server.address().port;
  const home=await(await fetch(base)).text();
  assert.match(home,/En attente de la connexion Peppol/);
  assert.doesNotMatch(home,/TVA estimée|Contrôle TVA du trimestre/);
  for(const old of ['/tva-estimee','/tva-estimee/demo','/tva-estimee/achats/'+purchase]) {
    const response=await fetch(base+old);
    assert.equal(response.status,200);
    const page=await response.text();
    assert.match(page,/En attente de la connexion Peppol/);
    assert.doesNotMatch(page,/DEMO-016|Essayer avec des factures fictives|Confirmer l’achat/);
  }
  assert.equal((await fetch(base+'/tva-estimee/achats/'+purchase+'/supprimer',{method:'POST'})).status,409);
  assert.equal(store.get(Number(purchase)).vat,2100);
  const document=await fetch(base+'/tva-estimee/achats/'+purchase+'/document');
  assert.equal(document.status,200);
  assert.deepEqual(Buffer.from(await document.arrayBuffer()),bytes);
  const bank=await(await fetch(base+'/banque')).text();
  assert.doesNotMatch(bank,/Voir le contrôle TVA/);
  assert.match(bank,/Rapprocher les paiements/);
  const client=db.createClient({name:'Client fictif',default_vat_rate:6});
  const quote=await(await fetch(base+'/devis/nouveau?client='+client)).text();
  assert.match(quote,/name="line_vat"[\s\S]*?<option value="6" selected>/);
  assert.match(quote,/<option value="21"/);
  assert.match(await(await fetch(base+'/frais-fixes')).text(),/Frais fixes/);
});
