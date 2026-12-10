'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const data=fs.mkdtempSync(path.join(os.tmpdir(),'batibot-agenda-'));
process.env.DATA_DIR=data;
process.env.INGRESS_MODE='1';
const db=require('../src/db');
const { app }=require('../src/server');
const { monday,duration }=require('../src/agenda');

let server, origin;
const base='/api/hassio_ingress/batibot_planning';
test.before(async()=>{
  server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  origin='http://127.0.0.1:'+server.address().port;
});
test.after(async()=>{
  await new Promise(resolve=>server.close(resolve));
  db.closeDatabase(); fs.rmSync(data,{recursive:true,force:true});
});
const request=(url,params)=>fetch(origin+base+url,{headers:{'x-ingress-path':base},redirect:'manual',method:params?'POST':'GET',body:params&&new URLSearchParams(params)});
function project(name){
  const client=db.createClient({name:'Client '+name,billing_address:'Rue Facture 1',default_vat_rate:21});
  return db.chantiers().create({client,quote:null,name,address:'Rue Chantier 2',zone:name});
}

test('date de Bruxelles : lundi, dimanche et passage à l’heure d’été restent des jours civils',()=>{
  assert.equal(monday('2026-03-29'),'2026-03-23');
  assert.equal(monday('2026-03-30'),'2026-03-30');
  assert.equal(duration({start_day:'2026-03-28',start_half:1,end_day:'2026-03-30',end_half:0}),'2 jours');
});

test('planification hebdomadaire par demi-journées, chevauchement visible, édition et retrait séparés du chantier',async()=>{
  const a=project('Rénovation test'), b=project('Peinture test');
  assert.match(await(await request('/chantiers')).text(), /href="[^"]+\/agenda">Agenda/);
  assert.match(await(await request('/chantiers/'+a)).text(), /agenda\/nouveau\?chantier=\d+">Planifier/);
  const fields={chantier_id:a,start_day:'2026-12-10',end_day:'2026-12-11',start_half:1,end_half:0,status:'provisional',week:'2026-12-07'};
  assert.equal((await request('/agenda',{...fields,chantier_id:99999})).status,400);
  assert.equal((await request('/agenda',{...fields,end_day:'2026-12-09'})).status,400);
  assert.equal((await request('/agenda',{...fields,status:'wrong'})).status,400);
  const created=await request('/agenda',fields);
  assert.equal(created.status,302);
  assert.equal(created.headers.get('location'),base+'/agenda?semaine=2026-12-07&enregistre=1');
  const slot=db.chantiers().agenda.list('2026-12-07','2026-12-13')[0];
  assert.equal(slot.chantier_id,a);
  assert.equal((await request('/agenda',{...fields,start_day:'2026-12-11',start_half:0})).status,400);
  assert.equal((await request('/agenda',{...fields,chantier_id:b,start_day:'2026-12-11',start_half:0,status:'confirmed'})).status,302);
  const html=await(await request('/agenda?semaine=2026-12-09')).text();
  assert.match(html,/Rénovation test/);
  assert.match(html,/Provisoire · 1 jour/);
  assert.match(html,/Peinture test/);
  assert.match(html,/Chevauchement/);
  assert.match(html,/\+ Libre/);
  assert.match(html,/Semaine suivante/);
  assert.doesNotMatch(await(await request('/agenda?semaine=2026-12-14')).text(),/Rénovation test/);
  const edit='/agenda/'+slot.id+'/modifier';
  assert.match(await(await request(edit+'?semaine=2026-12-07')).text(),/Fiche chantier/);
  assert.equal((await request(edit,{...fields, status:'confirmed'})).status,302);
  assert.equal(db.chantiers().agenda.get(slot.id).status,'confirmed');
  const moved=await request(edit,{...fields,start_day:'2026-12-14',end_day:'2026-12-15',status:'confirmed'});
  assert.equal(moved.status,302);
  assert.match(moved.headers.get('location'),/semaine=2026-12-14/);
  assert.doesNotMatch(await(await request('/agenda?semaine=2026-12-07')).text(),/Rénovation test/);
  assert.match(await(await request('/agenda?semaine=2026-12-14')).text(),/Rénovation test/);
  assert.equal(db.chantiers().agenda.get(slot.id).start_day,'2026-12-14');
  assert.equal((await request('/agenda/'+slot.id+'/retirer',{week:'2026-12-07'})).status,302);
  assert.equal(db.chantiers().agenda.get(slot.id),undefined);
  assert.equal(db.chantiers().get(a).name,'Rénovation test');
  assert.equal(db.chantiers().get(a).archived,0);
  assert.equal((await request(edit)).status,404);
});
