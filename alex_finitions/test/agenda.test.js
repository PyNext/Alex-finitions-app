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
  assert.match(html,/Planifier le .*matin/);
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

test('le mois montre les week-ends à droite et les barres débordent correctement sur janvier',async()=>{
  const a=project('Chantier de fin d’année');
  const fields={chantier_id:a,start_day:'2026-12-30',end_day:'2027-01-06',start_half:0,end_half:1,status:'confirmed',vue:'mois'};
  const created=await request('/agenda',fields);
  assert.equal(created.headers.get('location'),base+'/agenda?vue=mois&jour=2026-12-30&enregistre=1');
  const dec=await(await request('/agenda?vue=mois&jour=2026-12-31')).text();
  assert.match(dec,/décembre 2026/);
  assert.equal((dec.match(/class="agenda-date/g)||[]).length,35);
  assert.match(dec,/agenda-weekend">Sam<\/span>\s*<span class="agenda-weekend">Dim/);
  assert.match(dec,/semaine=2026-12-28&amp;jour=2026-12-31">Semaine/);
  assert.match(dec,/vue=mois&amp;jour=2027-01-31" aria-label="Mois suivant"/);
  assert.match(dec,/grid-column:3 \/ span 5;grid-row:2[^\n]*Chantier de fin d’année/);
  const jan=await(await request('/agenda?vue=mois&jour=2027-01-31')).text();
  assert.match(jan,/janvier 2027/);
  assert.match(jan,/vue=mois&amp;jour=2027-02-28" aria-label="Mois suivant"/);
  assert.match(jan,/grid-column:1 \/ span 3;grid-row:2[^\n]*Chantier de fin d’année/);
  const slot=db.chantiers().agenda.list('2026-12-30','2026-12-30')[0];
  const edit='/agenda/'+slot.id+'/modifier';
  const form=await(await request(edit+'?vue=mois&origine=2027-01-31')).text();
  assert.match(form,/agenda\?vue=mois&amp;jour=2027-01-31">Retour à l’agenda/);
  const failed=await request(edit,{...fields,origine:'2027-01-31',end_day:'2025-01-01'});
  assert.equal(failed.status,400);
  assert.match(await failed.text(),/agenda\?vue=mois&amp;jour=2027-01-31">Retour à l’agenda/);
  const removed=await request('/agenda/'+slot.id+'/retirer',{vue:'mois',origine:'2027-01-31'});
  assert.equal(removed.headers.get('location'),base+'/agenda?vue=mois&jour=2027-01-31&retire=1');
  assert.equal(db.chantiers().get(a).name,'Chantier de fin d’année');
});

test('la semaine sépare correctement journées complètes et extrémités en demi-journée',async()=>{
  const a=project('Chantier avec demi-journées');
  const fields={chantier_id:a,start_day:'2027-03-26',end_day:'2027-03-29',start_half:1,end_half:0,status:'provisional'};
  assert.equal((await request('/agenda',fields)).status,302);
  const week=await(await request('/agenda?semaine=2027-03-22&jour=2027-03-26')).text();
  const [whole,day]=week.split('agenda-band-label">Matin');
  const [morning,afternoon]=day.split('agenda-band-label">Après-midi');
  assert.match(whole,/grid-column:6 \/ span 2;grid-row:2[^\n]*Chantier avec demi-journées/);
  assert.doesNotMatch(morning,/Chantier avec demi-journées/);
  assert.match(afternoon,/Chantier avec demi-journées/);
  assert.match(week,/vue=mois&amp;jour=2027-03-26"[^>]*>Mois/);
  const next=await(await request('/agenda?semaine=2027-03-29&jour=2027-04-02')).text();
  assert.match(next,/29 mars au 4 avr. 2027/);
  const [full2,day2]=next.split('agenda-band-label">Matin');
  assert.doesNotMatch(full2,/Chantier avec demi-journées/);
  assert.match(day2.split('agenda-band-label">Après-midi')[0],/Chantier avec demi-journées/);
});

test('la couche Google affiche les titres échappés et les heures, sans lien de modification',async()=>{
  const {installAgenda}=require('../src/agenda');
  const {googleSlots}=require('../src/agenda-google-view');
  const express=require('express');
  const x=express();
  x.set('view engine','ejs');
  x.set('views',path.join(__dirname,'../views'));
  const slots=[...googleSlots([{title:'Visite <img src=x>',allDay:false,start:Date.parse('2026-12-14T09:00:00+01:00'),
    end:Date.parse('2026-12-14T12:00:00+01:00')}],'prive'),
    ...googleSlots([{title:'Client fictif Pro',allDay:true,startDay:'2026-12-15',endDayExclusive:'2026-12-17'}],'pro')];
  installAgenda(x,{projects:db.chantiers,render:(_req,res,view,data)=>res.render(view,{...data,base,showNav:false,logoVersion:0,
    bodyClass:'',mobileBackHref:'',mobileRefresh:false,authed:false,nav:'',ingress:true,direct:false,hasProfilePhoto:false}),
    redirect:()=>{},googleEvents:async()=>({slots,warning:''})});
  const sx=await new Promise(r=>{const s=x.listen(0,'127.0.0.1',()=>r(s));});
  try {
    const origin='http://127.0.0.1:'+sx.address().port;
    const week=await(await fetch(origin+'/agenda?semaine=2026-12-14')).text();
    assert.match(week,/Visite &lt;img src=x&gt;/);
    assert.match(week,/Client fictif Pro/);
    assert.doesNotMatch(week,/<img src=x>/);
    assert.match(week,/09:00–12:00/);
    assert.match(week,/Google Privé[\s\S]*Google Pro/);
    assert.doesNotMatch(week,/is-google-(prive|pro)[^>]*href="[^"]*modifier/);
    const month=await(await fetch(origin+'/agenda?vue=mois&jour=2026-12-15')).text();
    assert.match(month,/is-google-prive[^>]*#agenda-rendez-vous/);
    assert.match(month,/is-google-pro[^>]*grid-column:2 \/ span 2/);
  }finally{await new Promise(r=>sx.close(r));}
});
