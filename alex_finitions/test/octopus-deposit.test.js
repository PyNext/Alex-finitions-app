'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const express=require('express');
const PDFDocument=require('pdfkit');
const {DatabaseSync}=require('node:sqlite');
const {installOctopusDeposit}=require('../src/octopus-deposit');

function demoPdf(label) {
  return new Promise(resolve=>{
    const pdf=new PDFDocument(), chunks=[];
    pdf.on('data',chunk=>chunks.push(chunk));
    pdf.on('end',()=>resolve(Buffer.concat(chunks)));
    pdf.text('DOCUMENT FICTIF — NE PAS COMPTABILISER : '+label);
    pdf.end();
  });
}

test('dépôt hors Peppol : PDF fictif, circuit Octopus simulé, confirmation et anti-doublon',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'batibot-depot-'));
  const dbPath=path.join(dir,'app.db');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const pdf=await demoPdf('TEST-01'), another=await demoPdf('TEST-02'), third=await demoPdf('TEST-03');
  const app=express(), calls=[], dossier=4321;
  let enabled=false, linked=false, answer=204;
  const company='BE0123456789';
  app.set('view engine','ejs');
  app.set('views',path.join(__dirname,'../views'));
  const config=()=>({company,credentials:{user:'essai',password:'non-reel',clientId:'logiciel-test'}});
  installOctopusDeposit(app,{dbPath,config,purchaseStore:{sync:buyer=>buyer===company&&linked?{dossier}:null},
    enabled:()=>enabled,render:(_req,res,view,data)=>res.render(view,{base:'',showNav:false,bodyClass:'',logoVersion:'1',...data}),
    redirect:(_req,res,to)=>res.redirect(to),
    fetchImpl:async(url,options)=>{
      const u=new URL(url);
      assert.equal(u.origin,'https://service.inaras.be');
      assert.equal(options.redirect,'error');
      assert.equal(options.method,'POST');
      assert.ok(u.pathname.startsWith('/octopus-file-import-api/v1/'));
      const endpoint=u.pathname.replace('/octopus-file-import-api/v1','');
      calls.push(endpoint);
      if(endpoint==='/authentication') {
        assert.equal(options.headers.softwareHouseUuid,'logiciel-test');
        assert.deepEqual(JSON.parse(options.body),{user:'essai',password:'non-reel'});
        return Response.json({token:'auth-test'});
      }
      if(endpoint==='/authentication/connect') {
        assert.equal(options.headers.Token,'auth-test');
        assert.equal(u.searchParams.get('dossierId'),String(dossier));
        return Response.json({Dossiertoken:'dossier-test'});
      }
      assert.equal(endpoint,'/dossiers/'+dossier+'/files/imports/withtoken');
      assert.equal(options.headers.dossierToken,'dossier-test');
      const original=JSON.parse(options.body);
      assert.match(original.fileName,/^Facture-Test-[0-9a-f]{10}\.pdf$/);
      assert.equal(Object.keys(original).length,2);
      assert.ok([pdf,another,third].some(f=>Buffer.from(original.fileData,'base64').equals(f)));
      if(answer==='timeout') throw Error('Simulated network interruption');
      return new Response(null,{status:answer});
    }});
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin='http://127.0.0.1:'+server.address().port, page=origin+'/achats-hors-peppol/deposer';
  function send(bytes=pdf,filename='Facture Test.pdf',confirm=true,source=origin) {
    const body=new FormData();
    body.set('facture',new Blob([bytes],{type:'application/pdf'}),filename);
    if(confirm) body.set('confirmer','oui');
    return fetch(page,{method:'POST',redirect:'manual',headers:{origin:source},body});
  }
  assert.match(await(await fetch(page)).text(),/Le dépôt direct n’est pas activé/);
  assert.equal((await send()).status,409);
  enabled=true;
  assert.equal((await send()).status,409);
  linked=true;
  assert.match(await(await fetch(page)).text(),/Déposer le PDF dans Octopus/);
  assert.doesNotMatch(await(await fetch(page+'?depot=ok')).text(),/PDF déposé dans la boîte d’import Octopus/);
  assert.equal((await send(pdf,'Facture Test.pdf',true,'https://outside.invalid')).status,403);
  assert.equal((await send(pdf,'Facture Test.pdf',false)).status,400);
  assert.equal((await send(pdf,'facture.xml')).status,400);
  assert.equal((await send(Buffer.from('not a PDF'))).status,400);
  assert.equal(calls.length,0);
  const deposited=await send();
  assert.equal(deposited.status,302);
  assert.match(await(await fetch(origin+deposited.headers.get('location'))).text(),/PDF déposé dans la boîte d’import Octopus/);
  assert.equal(calls.length,3);
  assert.match(await(await send(pdf,'renomme.pdf')).text(),/déjà été déposé/);
  assert.equal(calls.length,3);
  answer=403;
  assert.match(await(await send(another)).text(),/Octopus a refusé le dépôt/);
  answer=204;
  assert.equal((await send(another)).status,302);
  answer='timeout';
  assert.match(await(await send(third)).text(),/Octopus n’a pas confirmé le dépôt/);
  const before=calls.length;
  assert.equal((await send(third)).status,409);
  assert.equal(calls.length,before);
  assert.equal(calls.filter(route=>route.includes('/files/imports/')).length,4);
  const db=new DatabaseSync(dbPath);
  try {
    assert.deepEqual(db.prepare('SELECT state FROM octopus_pdf_deposits ORDER BY state').all().map(row=>row.state),['accepted','accepted','unknown']);
    assert.ok(!fs.readFileSync(dbPath).includes(pdf));
  } finally {db.close();}
});
