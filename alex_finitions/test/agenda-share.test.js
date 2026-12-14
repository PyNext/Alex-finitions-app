'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const os=require('node:os');
const path=require('node:path');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'batibot-agenda-partage-'));
const HOST='agenda.example.invalid:8443';
const ORIGIN='https://'+HOST;
const ROOT='/agenda/partage';
process.env.DATA_DIR=dir;
process.env.INGRESS_MODE='1';
fs.writeFileSync(path.join(dir,'options.json'),JSON.stringify({
  password:'fixture-agenda',agenda_share_url:ORIGIN,google_agenda_client:'fixture.apps.googleusercontent.com',google_agenda_secret:'fixture-secret',
}));
const {app,directHandler}=require('../src/server');
const db=require('../src/db');
const {availability,localTime,createAgendaShare,lastShareDay}=require('../src/agenda-share');
const {SCOPE,EVENTS_SCOPE,LIST_SCOPE,IDENTITY_SCOPES,CALLBACK,configuration,googleAgenda}=require('../src/google-agenda');
const {todayISO,addDays}=require('../src/format');
const express=require('express');

const listen=handler=>new Promise(resolve=>{const s=http.createServer(handler);s.listen(0,'127.0.0.1',()=>resolve(s));});
const request=(server,uri,{form,method=form?'POST':'GET',cookie,host=HOST,ingressPath}={})=>new Promise((resolve,reject)=>{
  const body=form?new URLSearchParams(form).toString():null;
  const r=http.request({hostname:'127.0.0.1',port:server.address().port,path:uri,method,
    headers:{Host:host,...(ingressPath?{'x-ingress-path':ingressPath}:{}),...(cookie?{Cookie:cookie}:{}),...(body===null?{}:{'Content-Type':'application/x-www-form-urlencoded','Content-Length':Buffer.byteLength(body)})}},res=>{
    const chunks=[];res.on('data',x=>chunks.push(x));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,text:Buffer.concat(chunks).toString()}));
  });
  r.on('error',reject);r.end(body);
});

test('agenda réel : lien contrôlé par le propriétaire, vue anonyme sans nom ni action, et révocation',async()=>{
  const direct=await listen(directHandler), ingress=await listen(app);
  try{
    const today=todayISO();
    const offset=(8-new Date(today+'T00:00:00Z').getUTCDay())%7;
    const workday=addDays(today,offset);
    const client=db.createClient({name:'Nom du client confidentiel',default_vat_rate:21});
    const p=db.chantiers().create({client,quote:null,name:'Chantier privé 82',address:'Rue confidentielle',zone:'Zone confidentielle'});
    db.chantiers().agenda.save(0,{chantier_id:p,start_day:workday,end_day:workday,start_half:0,end_half:0,status:'provisional'});
    assert.equal((await request(direct,ROOT)).status,302);
    assert.equal((await request(direct,ROOT+'/activer',{form:{}})).status,401);
    const login=await request(direct,'/login',{form:{password:'fixture-agenda'}});
    const cookie=login.headers['set-cookie'][0].split(';')[0];
    assert.match((await request(direct,'/agenda',{cookie})).text,/Partager mes disponibilités/);
    const owner=await request(direct,ROOT,{cookie});
    const csrf=owner.text.match(/name="csrf" value="([^"]+)"/)[1];
    assert.equal((await request(direct,ROOT+'/activer',{cookie,form:{csrf:'wrong'}})).status,403);
    assert.equal((await request(direct,ROOT+'/activer',{cookie,form:{csrf}})).status,302);
    const page=await request(direct,ROOT,{cookie});
    const href=page.text.match(/id="agenda-client-link"[^>]+value="([^"]+)"/)[1];
    assert.ok(href.startsWith(ORIGIN+'/disponibilites/'));
    assert.match(page.text,/Copier le lien/);
    assert.match(page.text,/href="\/agenda\/partage\/apercu">Voir comme le client/);
    assert.equal((await request(direct,ROOT+'/apercu')).status,302);
    assert.equal((await request(direct,ROOT+'/google/verification')).status,302);
    const preview=await request(direct,ROOT+'/apercu?vue=semaine',{cookie});
    assert.equal(preview.status,200);
    assert.match(preview.text,/aria-label="Retour aux réglages de l’agenda" href="\/agenda\/partage">\s*<svg[^>]*>.*<\/svg>\s*<\/a>/);
    assert.match(preview.text,/class="availability-logo" role="img" aria-label="Alex Finitions"/);
    assert.doesNotMatch(preview.text,/>batibot</i);
    assert.match(preview.text,/href="\/agenda\/partage\/apercu\?vue=mois/);
    assert.doesNotMatch(preview.text,/Chantier privé|Rue confidentielle|Nom du client/);
    const ha='/api/hassio_ingress/batibot_preview_test';
    const inside=await request(ingress,ha+ROOT+'/apercu',{ingressPath:ha});
    assert.equal(inside.status,200);
    assert.ok(inside.text.includes('href="'+ha+ROOT+'">'));
    assert.ok(inside.text.includes('href="'+ha+'/agenda-share-public.css?v=13"'));
    assert.ok(inside.text.includes('src="'+ha+'/agenda-swipe.js?v=3"'));
    assert.match(inside.headers['content-security-policy'],/frame-ancestors 'self'/);
    assert.ok(!JSON.stringify(db.chantiers().agendaShare.read()).includes(href.split('/').at(-1)));
    const publicPath=new URL(href).pathname;
    const month=await request(direct,publicPath);
    assert.match(month.text,/aria-current="page">Mois/);
    assert.match(month.text,/<span class="unknown">À vérifier/);
    assert.doesNotMatch(month.text,/<span class="free">Libre/);
    assert.doesNotMatch(month.text,/Chantier privé|Rue confidentielle|Nom du client|<form|<button/i);
    const external=await request(direct,publicPath+'?vue=semaine&jour='+workday);
    assert.equal(external.status,200);
    assert.doesNotMatch(external.text,/Retour aux réglages|\/agenda\/partage/);
    assert.doesNotMatch((await request(direct,publicPath+'?apercu=1',{cookie})).text,/Retour aux réglages/);
    assert.match(external.text,/class="availability-logo" role="img" aria-label="Alex Finitions"/);
    assert.match(external.headers['content-security-policy'],/img-src 'self'/);
    const logo=await request(direct,'/logo-alex-finitions-header.png');
    assert.equal(logo.status,200);
    assert.equal(logo.headers['content-type'],'image/png');
    assert.match(external.headers['cache-control'],/no-store/);
    assert.equal(external.headers['referrer-policy'],'no-referrer');
    const nonce=external.headers['content-security-policy'].match(/script-src 'nonce-([^']+)'/)[1];
    const tags=external.text.match(/<script[^>]*><\/script>/g);
    assert.deepEqual(tags,['<script nonce="'+nonce+'" src="/agenda-swipe.js?v=3" defer></script>']);
    assert.equal((await request(direct,'/agenda-swipe.js?v=3')).status,200);
    assert.match(external.headers['x-robots-tag'],/noindex/);
    assert.match(external.text,/occupé de 08:00 à 12:00/);
    assert.match(external.text,/unknown-day/);
    assert.doesNotMatch(external.text,/Chantier privé|Rue confidentielle|Nom du client|<form|<button|csrf|réserver|proposer/i);
    assert.equal((await request(direct,publicPath,{form:{date:today}})).status,405);
    assert.equal((await request(ingress,publicPath)).status,404);
    assert.equal((await request(direct,publicPath,{host:'autre.example.invalid'})).status,404);
    assert.equal((await request(direct,'/disponibilites/invalide')).status,404);
    assert.equal((await request(direct,ROOT+'/desactiver',{cookie,form:{csrf}})).status,302);
    assert.equal((await request(direct,publicPath)).status,404);
    assert.equal(db.chantiers().get(p).name,'Chantier privé 82');
  }finally{await Promise.all([direct,ingress].map(s=>new Promise(r=>s.close(r))));db.closeDatabase();fs.rmSync(dir,{recursive:true,force:true});}
});

test('demi-journées Bruxelles : DST, événement de jour et fin exclusive; panne Google sans faux Libre',()=>{
  const day='2027-03-28';
  assert.equal(new Date(localTime(day,8)).toISOString(),'2027-03-28T06:00:00.000Z');
  assert.equal(new Date(localTime('2027-03-27',8)).toISOString(),'2027-03-27T07:00:00.000Z');
  assert.deepEqual(availability([day],[],[{start:localTime(day,11),end:localTime(day,12)}])[0].halves,['Occupé','Libre']);
  assert.deepEqual(availability([day],[],[{start:localTime(day,12),end:localTime(day,13)}])[0].halves,['Libre','Occupé']);
  assert.deepEqual(availability([day],[],[{start:localTime(day,7),end:localTime(day,19)}])[0].halves,['Occupé','Occupé']);
  const slot={start_day:day,end_day:day,start_half:1,end_half:1};
  assert.deepEqual(availability([day],[slot],null)[0].halves,['À vérifier','Occupé']);
});

test('Google Agenda : PKCE, état à usage unique, calendrier choisi, lecture seule et erreurs bloquantes',async()=>{
  const cfg=configuration({},{
    agenda_share_url:ORIGIN,google_agenda_client:'fixture.apps.googleusercontent.com',google_agenda_secret:'fixture',google_agenda_calendar:'atelier@example.invalid',
  });
  assert.equal(cfg.google.redirectUri,ORIGIN+CALLBACK);
  assert.equal(configuration({BATIBOT_AGENDA_SHARE_ORIGIN:'http://example.invalid'},{}).origin,'');
  const sent=[];
  let fail=false;
  const g=googleAgenda(cfg.google,{now:()=>Date.parse('2027-01-01T10:00:00Z'),request:async(url,options)=>{
    sent.push({url,options});
    const grant=options.body instanceof URLSearchParams?options.body.get('grant_type'):'';
    if(grant)return Response.json({access_token:'access-fixture',refresh_token:'refresh-fixture',expires_in:3600,scope:SCOPE});
    return Response.json({calendars:{'atelier@example.invalid':fail?{errors:[{reason:'notFound'}],busy:[]}:{
      busy:[{start:'2027-01-01T09:00:00Z',end:'2027-01-01T10:00:00Z',summary:'Titre à ignorer'}],
    }}});
  }});
  const flow=g.begin(),url=new URL(flow.url);
  assert.equal(url.searchParams.get('scope'),SCOPE);
  assert.equal(url.searchParams.get('access_type'),'offline');
  assert.equal(url.searchParams.get('code_challenge_method'),'S256');
  await assert.rejects(g.complete({state:flow.state,cookie:'wrong',code:'sample'}));
  assert.equal(sent.length,0);
  assert.equal(await g.complete({state:flow.state,cookie:flow.state,code:'sample'}),'refresh-fixture');
  const {createHash}=require('node:crypto');
  assert.equal(createHash('sha256').update(sent[0].options.body.get('code_verifier')).digest('base64url'),url.searchParams.get('code_challenge'));
  await assert.rejects(g.complete({state:flow.state,cookie:flow.state,code:'sample'}));
  const from=Date.parse('2027-01-01'), to=Date.parse('2027-01-02');
  const periods=await g.busy('refresh-fixture',from,to);
  assert.deepEqual(periods,[{start:Date.parse('2027-01-01T09:00:00Z'),end:Date.parse('2027-01-01T10:00:00Z')}]);
  assert.match(sent.at(-1).url,/\/freeBusy$/);
  assert.deepEqual(JSON.parse(sent.at(-1).options.body).items,[{id:'atelier@example.invalid'}]);
  await g.busy('refresh-fixture',from,to);
  assert.equal(sent.length,3);
  fail=true;
  await assert.rejects(g.busy('refresh-fixture',from,to+86400000));
});

test('partage avec Google simulé : seuls les statuts sont rendus, panne visible, déconnexion révoque le lien',async()=>{
  const conf=configuration({},{
    agenda_share_url:ORIGIN,google_agenda_client:'fixture.apps.googleusercontent.com',google_agenda_secret:'fixture',
  });
  const state={share:null,google:null};
  let bookings=false;
  const store={bookingsEnabled:()=>bookings,enableBookings:v=>{bookings=v;},pendingBookings:()=>0,recentBookings:()=>0,confirmedBookings:()=>[],read:()=>({...state}),setShare:v=>state.share=v,setGoogle:v=>state.google=v,clearGoogle:()=>{state.share=null;state.google=null;}};
  const utc=Date.parse('2027-01-01T10:00:00Z');
  let clock=utc,fail=false,failTitles=false,failToken=false,failFamily=false;
  const calls=[], freeBusyWindows=[];
  const e=express();
  e.set('view engine','ejs');e.set('views',path.join(__dirname,'../views'));
  e.use(express.urlencoded({extended:false}));
  e.use((req,res,next)=>{req.direct=true;next();});
  const shared=createAgendaShare({config:conf,store:()=>store,agenda:()=>({occupancy:()=>[]}),secret:()=>Buffer.alloc(32,1),
    render:(req,res,_view,data)=>res.json(data),redirect:(req,res,target)=>res.redirect(target),
    readCookies:req=>Object.fromEntries((req.headers.cookie||'').split(';').map(s=>s.trim().split('='))),
    now:()=>clock,request:async(url,options)=>{
      calls.push(url);
      if(url.endsWith('/token')){
        if(failToken)return Response.json({error:'invalid_client',error_description:'Secret de test à ne pas afficher'}, {status:401});
        const raw=options.body.get('code')||options.body.get('refresh_token');
        const profile=raw.includes('pro')?'pro':'prive';
        return Response.json({access_token:'test-access-'+profile,refresh_token:'test-refresh-'+profile,expires_in:3600,scope:SCOPE+' '+EVENTS_SCOPE});
      }
      const pro=options.headers.Authorization.endsWith('-pro');
      if(new URL(url).pathname==='/v1/userinfo'){
        return Response.json({sub:pro?'fixture-pro':'fixture-personal',email_verified:true,email:pro?'pro@example.invalid':'prive@example.invalid',picture:'inutilisée'});
      }
      if(new URL(url).pathname.endsWith('/calendarList')){
        return Response.json({items:[
          {id:'principal@example.invalid',summary:'Personnel',primary:true,accessRole:'owner'},
          {id:'famille@example.invalid',summary:'Famille',accessRole:'reader'},
        ]});
      }
      if(new URL(url).pathname.includes('famille%40example.invalid')&&new URL(url).pathname.endsWith('/events')){
        return Response.json({items:[{summary:'Repas de famille',start:{dateTime:'2027-01-04T16:30:00+01:00'},end:{dateTime:'2027-01-04T17:00:00+01:00'}}]});
      }
      if(new URL(url).pathname.endsWith('/events')){
        if(failTitles)return Response.json({}, {status:403});
        const query=new URL(url).searchParams;
        assert.equal(query.get('fields'),'nextPageToken,items(summary,start(date,dateTime),end(date,dateTime),status,transparency)');
        assert.equal(query.get('singleEvents'),'true');
        return Response.json({items:[
          {summary:pro?'Projet confidentiel':'Nom personnel secret',start:{dateTime:pro?'2027-01-05T14:00:00+01:00':'2027-01-04T09:00:00+01:00'},
            end:{dateTime:pro?'2027-01-05T17:00:00+01:00':'2027-01-04T12:00:00+01:00'}},
          {summary:'Événement annulé',status:'cancelled',start:{date:'2027-01-04'},end:{date:'2027-01-05'}},
        ]});
      }
      if(fail&&!pro)return Response.json({}, {status:503});
      const query=JSON.parse(options.body);
      freeBusyWindows.push(query.timeMax);
      if(Date.parse(query.timeMax)-Date.parse(query.timeMin)>32*86400000)
        return Response.json({error:{message:'Plage de test trop longue'}},{status:400});
      const requested=query.items.map(x=>x.id);
      const busyMain=pro?{start:'2027-01-05T13:00:00Z',end:'2027-01-05T16:00:00Z'}
        :{start:'2027-01-04T08:00:00Z',end:'2027-01-04T11:00:00Z',summary:'Nom personnel secret'};
      const busyFamily={start:'2027-01-04T15:30:00Z',end:'2027-01-04T16:00:00Z',summary:'Repas de famille'};
      return Response.json({calendars:Object.fromEntries(requested.map(id=>[id,id==='famille@example.invalid'&&failFamily?{errors:[{reason:'notFound'}]}:{busy:[id==='famille@example.invalid'?busyFamily:busyMain,...(Date.parse(query.timeMax)>Date.parse('2027-07-01T07:00:00Z')?[{start:'2027-07-01T07:00:00Z',end:'2027-07-01T08:00:00Z'}]:[])]}]))});
    }});
  shared.openPublic(e);shared.openOwner(e);
  const s=await listen(e);
  try{
    const f=async uri=>JSON.parse((await request(s,uri)).text);
    const {csrf}=await f(ROOT);
    const authorize=async profil=>{
      const start=await request(s,ROOT+'/google',{form:{csrf,profil}});
      assert.equal(start.status,302);
      const cookie=start.headers['set-cookie'][0].split(';')[0];
      const consent=new URL(start.headers.location);
      assert.equal(consent.searchParams.get('scope'),SCOPE+' '+EVENTS_SCOPE+' '+LIST_SCOPE+' '+IDENTITY_SCOPES);
      const stateParam=consent.searchParams.get('state');
      return (await request(s,CALLBACK+'?state='+stateParam+'&code=mock-'+profil,{cookie})).headers.location;
    };
    assert.equal((await request(s,CALLBACK+'?state=unknown&code=mock')).headers.location,ROOT+'?etat=oauth-session');
    failToken=true;
    assert.equal(await authorize('prive'),ROOT+'?etat=oauth-client');
    assert.equal((await f(ROOT)).googleConnected,false);
    failToken=false;
    failTitles=true;
    assert.equal(await authorize('prive'),ROOT+'?etat=connected-busy');
    assert.equal((await f(ROOT)).accounts[0].connected,true);
    assert.equal((await f(ROOT)).accounts[0].titles,false);
    assert.equal((await shared.ownerEvents('2027-01-01','2027-01-04')).warning,'reconnect');
    failTitles=false;
    for(const profil of ['prive','pro'])assert.equal(await authorize(profil),ROOT+'?etat=connected');
    const settings=await f(ROOT);
    assert.deepEqual(settings.accounts.map(a=>[a.label,a.connected,a.titles]),[['Privé',true,true],['Pro',true,true]]);
    assert.deepEqual(settings.accounts.map(a=>[a.label,a.email]),[['Privé','prive@example.invalid'],['Pro','pro@example.invalid']]);
    assert.doesNotMatch(JSON.stringify(state),/@example\.invalid/);
    const {slots,warning}=await shared.ownerEvents('2027-01-01','2027-01-04');
    assert.equal(warning,'');
    assert.deepEqual(slots.map(x=>[x.name,x.profile,x.displayTime]),[['Nom personnel secret','Privé','09:00–12:00'],['Projet confidentiel','Pro','14:00–17:00']]);
    const privateReads=calls.filter(url=>/\/(events|userinfo)$/.test(new URL(url).pathname)).length;
    assert.doesNotMatch(JSON.stringify(state),/test-refresh/);
    await request(s,ROOT+'/activer',{form:{csrf}});
    const link=new URL((await f(ROOT)).link).pathname;
    assert.equal((await request(s,link)).status,200);
    const jan=(await request(s,link)).text;
    assert.match(jan,/janvier 2027/);
    assert.match(jan,/class="availability-heading"><h1 id="availability-heading">Disponibilités/);
    assert.match(jan,/class="availability-legend"/);
    assert.match(jan,/class="outside">28<\/span>/);
    assert.match(jan,/matin férié, après-midi férié/);
    assert.equal((jan.match(/weekend day-closed/g)||[]).length,10);
    assert.match(jan,/day-partial/);
    assert.match(jan,/day-free/);
    assert.match(jan,/day-holiday/);
    assert.match(jan,/vue=mois&amp;jour=2027-02-01[^>]*Mois suivant/);
    const feb=(await request(s,link+'?vue=mois&jour=2027-02-01')).text;
    assert.match(feb,/février 2027/);
    assert.match(feb,/vue=mois&amp;jour=2027-01-01[^>]*Mois précédent/);
    const mar=(await request(s,link+'?vue=mois&jour=2027-03-01')).text;
    assert.match(mar,/vue=mois&amp;jour=2027-04-01[^>]*Mois suivant/);
    const june=(await request(s,link+'?vue=mois&jour=2027-06-01')).text;
    assert.match(june,/vue=mois&amp;jour=2027-07-01[^>]*Mois suivant/);
    const july=(await request(s,link+'?vue=mois&jour=2027-07-01')).text;
    assert.match(july,/juillet 2027/);
    assert.match(july,/jeudi 1 juillet : matin occupé, après-midi libre/);
    assert.doesNotMatch(july,/Mois suivant|vue=mois&amp;jour=2027-08-01|vendredi 2 juillet :/);
    assert.match((await request(s,link+'?vue=mois&jour=2027-07-02')).text,/janvier 2027/);
    assert.ok(freeBusyWindows.includes('2027-07-01T22:00:00.000Z'));
    const text=(await request(s,link+'?vue=semaine&jour=2027-01-04')).text;
    assert.match(text,/occupé de 09:00 à 12:00/);
    assert.doesNotMatch(text,/Nom personnel secret|Projet confidentiel|test-refresh|test-access|@example\.invalid/);
    assert.match(text,/occupé de 14:00 à 17:00/);
    assert.match(text,/timeline-holiday-tag">Fermé/);
    assert.match(text,/Fermé toute la journée/);
    assert.match((await request(s,link+'?vue=semaine&jour=2027-01-01')).text,/timeline-holiday-tag[^>]*>Férié/);
    assert.equal(calls.filter(url=>/\/(events|userinfo)$/.test(new URL(url).pathname)).length,privateReads);
    await request(s,ROOT+'/reservations',{form:{csrf,enabled:'1'}});
    const bookingForm=await request(s,link+'/demander/2027-01-06');
    assert.equal(bookingForm.status,200);
    assert.equal((await request(s,link+'/demander/2027-01-04/journee')).status,409);
    fail=true;
    const rejected=await request(s,link+'/demander/2027-01-06',{form:{
      csrf:bookingForm.text.match(/name="csrf" value="([^"]+)"/)[1],period:'journee',name:'Client',email:'client@example.invalid',
      phone:'0470123456',address:'Rue test',tasks:'Travaux',materials:'Aucun',
    }});
    assert.equal(rejected.status,409);
    clock+=61000;
    assert.equal((await request(s,link+'/demander/2027-01-06')).status,409);
    const uncertain=await request(s,link+'?vue=semaine&jour=2027-01-04');
    assert.match((await request(s,link)).text,/<span class="unknown">À vérifier/);
    assert.doesNotMatch((await request(s,link)).text,/<span class="free">Libre/);
    assert.match(uncertain.text,/pas pu être vérifiée/);
    assert.match(uncertain.text,/Fermé toute la journée/);
    assert.doesNotMatch(uncertain.text,/>Libre</);
    assert.match(uncertain.text,/>Occupé</);
    fail=false;clock+=61000;
    const chooser=ROOT+'/google/prive/agendas';
    const options=await f(chooser);
    assert.deepEqual(options.items.map(x=>[x.name,x.checked]),[['Personnel',true],['Famille',false]]);
    assert.equal((await request(s,chooser,{form:{csrf,agendas:'autre@example.invalid'}})).status,400);
    assert.equal((await request(s,chooser,{form:{csrf,agendas:'famille@example.invalid'}})).headers.location,ROOT+'?etat=calendars');
    let calendarView=(await request(s,link+'?vue=semaine&jour=2027-01-04')).text;
    assert.match(calendarView,/occupé de 16:30 à 17:00/);
    assert.doesNotMatch(calendarView,/occupé de 09:00 à 12:00|Repas de famille|famille@example/);
    assert.match(calendarView,/occupé de 14:00 à 17:00/);
    assert.deepEqual((await shared.ownerEvents('2027-01-01','2027-01-05')).slots.map(x=>x.name),['Repas de famille','Projet confidentiel']);
    assert.equal((await request(s,chooser,{form:{csrf,mode:'tout'}})).headers.location,ROOT+'?etat=calendars');
    calendarView=(await request(s,link+'?vue=semaine&jour=2027-01-04')).text;
    assert.match(calendarView,/occupé de 09:00 à 12:00/);
    assert.match(calendarView,/occupé de 16:30 à 17:00/);
    assert.deepEqual((await f(ROOT)).accounts.map(x=>x.count),[2,1]);
    failFamily=true;clock+=61000;
    const requestCount=freeBusyWindows.length;
    const diagnostic=await f(ROOT+'/google/verification');
    assert.ok(freeBusyWindows.length-requestCount>=7);
    assert.ok(freeBusyWindows.slice(requestCount).some(t=>t.startsWith('2027-07-01')));
    const prive=diagnostic.results.find(x=>x.label==='Privé');
    assert.deepEqual(prive.entries.map(x=>[x.name,x.ok]),[['Personnel',true],['Famille',false]]);
    assert.match(prive.entries.find(x=>x.name==='Famille').message,/Google ne trouve pas/);
    assert.doesNotMatch(JSON.stringify(diagnostic),/test-refresh|Repas de famille|famille@example/);
    const partial=(await request(s,link+'?vue=semaine&jour=2027-01-04')).text;
    assert.match(partial,/partie des disponibilités n’a pas pu être vérifiée/);
    assert.match(partial,/occupé de 09:00 à 12:00/);
    assert.doesNotMatch(partial,/Famille|Google ne trouve pas|Vérifier mes agendas/);
    await request(s,ROOT+'/google/deconnecter',{form:{csrf,profil:'prive'}});
    assert.deepEqual((await f(ROOT)).accounts.map(a=>a.connected),[false,true]);
    assert.equal((await request(s,link)).status,404);
    await request(s,ROOT+'/activer',{form:{csrf}});
    const newLink=new URL((await f(ROOT)).link).pathname;
    clock+=31*86400000;
    assert.equal((await request(s,newLink)).status,404);
  }finally{await new Promise(r=>s.close(r));}
});

test('l’adresse Google n’est utilisée que si Google confirme sa vérification',async()=>{
  const cfg=configuration({},{
    agenda_share_url:ORIGIN,google_agenda_client:'fixture.apps.googleusercontent.com',google_agenda_secret:'fixture',
  });
  let info={sub:'fixture',email:'perso@example.invalid',email_verified:false};
  const g=googleAgenda(cfg.google,{request:async(url,options)=>{
    if(url.endsWith('/token'))return Response.json({access_token:'token-fixture',expires_in:3600,scope:SCOPE});
    assert.equal(url,'https://openidconnect.googleapis.com/v1/userinfo');
    assert.equal(options.headers.Authorization,'Bearer token-fixture');
    return Response.json(info);
  }});
  assert.equal(await g.accountEmail('refresh-fixture'),'');
  info={...info,email_verified:true,email:'adresse invalide'};
  assert.equal(await g.accountEmail('refresh-fixture'),'');
  info={...info,email:'perso@example.invalid'};
  assert.equal(await g.accountEmail('refresh-fixture'),'perso@example.invalid');
});

test('le partage client couvre six mois civils, y compris les fins de mois',()=>{
  assert.equal(lastShareDay('2026-12-12'),'2027-06-12');
  assert.equal(lastShareDay('2027-08-31'),'2028-02-29');
  assert.equal(lastShareDay('2028-08-31'),'2029-02-28');
  assert.equal(lastShareDay('2027-08-01'),'2028-02-01');
});
