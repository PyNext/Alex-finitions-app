'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const os=require('node:os');
const path=require('node:path');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'batibot-booking-'));
process.env.DATA_DIR=dir;
process.env.INGRESS_MODE='1';
const host='agenda.example.invalid:8443';
fs.writeFileSync(path.join(dir,'options.json'),JSON.stringify({password:'fixture-booking',agenda_share_url:'https://'+host}));
const {directHandler}=require('../src/server');
const db=require('../src/db');
const {setTransportFactory,resetTransportFactory}=require('../src/mail');
const {addDays,todayISO}=require('../src/format');
const {holiday}=require('../src/belgian-holidays');
const owner='/agenda/partage',queue='/agenda/demandes';
const csrf=html=>html.match(/name="csrf" value="([^"]+)"/)[1];
test('demande privée, réservation consentie et relecture des conflits',async()=>{
  const server=http.createServer(directHandler);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  function req(uri,form,cookie,domain=host){
    const body=form?new URLSearchParams(form).toString():null;
    return new Promise((resolve,reject)=>{
      const r=http.request({hostname:'127.0.0.1',port:server.address().port,path:uri,method:body?'POST':'GET',
        headers:{Host:domain,...(cookie?{Cookie:cookie}:{}),...(body?{'Content-Type':'application/x-www-form-urlencoded','Content-Length':Buffer.byteLength(body)}:{})}},response=>{
        const parts=[];response.on('data',x=>parts.push(x));response.on('end',()=>resolve({status:response.statusCode,text:Buffer.concat(parts).toString(),headers:response.headers}));
      });r.on('error',reject);r.end(body);
    });
  }
  const notices=[];
  let mailOutcome='ok';
  db.updateSettings({...db.getSettings(),smtp_password:'fixture-password'});
  setTransportFactory(()=>({sendMail:async message=>{
    notices.push(message);
    if(mailOutcome==='auth')throw Object.assign(new Error('authentication failed'),{code:'EAUTH'});
    if(mailOutcome==='unknown')throw Object.assign(new Error('lost connection after send'),{code:'ECONNECTION'});
    return {accepted:[message.to],rejected:[]};
  }}));
  try{
    const today=todayISO();
    const availableDays=Array.from({length:13},(_,i)=>addDays(today,i+1)).filter(day=>![0,6].includes(new Date(day+'T00:00:00Z').getUTCDay())&&!holiday(day));
    const [day,occupiedLater]=availableDays;
    const weekend=Array.from({length:7},(_,i)=>addDays(today,i+1)).find(d=>new Date(d+'T00:00:00Z').getUTCDay()===6);
    const auth=await req('/login',{password:'fixture-booking'});
    const cookie=auth.headers['set-cookie'][0].split(';')[0];
    const admin=csrf((await req(owner,null,cookie)).text);
    await req(owner+'/activer',{csrf:admin},cookie);
    const share=new URL((await req(owner,null,cookie)).text.match(/id="agenda-client-link"[^>]+value="([^"]+)"/)[1]).pathname;
    const formPath=d=>share+'/demander/'+d;
    assert.equal((await req(formPath(day))).status,404);
    assert.equal((await req(queue)).status,302);
    assert.equal((await req(owner+'/reservations',{csrf:admin,enabled:'1'},cookie)).status,302);
    const publicLink=share+'?vue=semaine&jour='+day;
    const weekly=(await req(publicLink)).text;
    assert.match(weekly,/Appuie sur un jour libre pour demander un créneau/);
    assert.ok(weekly.includes('href="'+formPath(day)+'?vue=semaine"'));
    const monthly=(await req(share+'?vue=mois&jour='+day)).text;
    assert.ok(monthly.includes('href="'+formPath(day)+'?vue=mois"'));
    const viaMonth=await req(formPath(day)+'?vue=mois');
    assert.ok(viaMonth.text.includes('href="'+share+'?vue=mois&amp;jour='+day+'"'));
    assert.match(viaMonth.text,/aria-label="Retour au calendrier"/);
    assert.match(viaMonth.text,/name="vue" value="mois"/);
    assert.match(viaMonth.text,/name="period"[\s\S]*value="journee"[\s\S]*value="matin"[\s\S]*value="apres-midi"/);
    assert.match(viaMonth.text,/520,30\s€ TTC<\/strong> · 9 h–17 h/);
    assert.match(viaMonth.text,/423,50\s€ TTC<\/strong> · 9 h–13 h/);
    assert.match(viaMonth.text,/423,50\s€ TTC<\/strong> · 13 h–17 h/);
    assert.match(viaMonth.text,/430 € HTVA/);
    assert.match(viaMonth.text,/TVA de 21 %/);
    assert.match(viaMonth.text,/name="email"/);
    assert.doesNotMatch(monthly,/class="booking-days"/);
    assert.doesNotMatch((await req(owner+'/apercu?vue=semaine&jour='+day,null,cookie)).text,/\/demander\//);
    assert.equal((await req(formPath(weekend))).status,409);
    assert.equal((await req(formPath(day),null,null,'wrong.example')).status,404);
    const form=(await req(formPath(day)));
    const fields={csrf:csrf(form.text),period:'journee',name:'Client <script>privé</script>',email:'client@example.invalid',
      phone:'0470123456',address:'Rue confidentielle',tasks:'Fixer des étagères',materials:'Vis',contact:'Téléphone'};
    assert.equal((await req(formPath(day),{...fields,csrf:'no'})).status,403);
    assert.equal((await req(formPath(day),{...fields,tasks:''})).status,400);
    assert.match((await req(formPath(day),fields)).text,/Demande reçue/);
    assert.equal((await req(formPath(day),fields)).status,200);
    assert.match((await req('/a-faire',null,cookie)).text,/Demandes de réservation/);
    assert.equal(db.chantiers().agendaShare.pendingBookings(),1);
    const contact=db.listClients().find(x=>x.email===fields.email);
    assert.ok(contact);
    assert.equal(contact.jobsite_address,fields.address);
    assert.equal(contact.billing_address,'');
    assert.equal(db.chantiers().agendaShare.bookingList()[0].client_id,contact.id);
    assert.equal((await req(formPath(day),{...fields,email:'test@example.invalid,other@example.invalid'})).status,400);

    assert.doesNotMatch(JSON.stringify(db.chantiers().agendaShare.bookingList()),/Rue confidentielle|client@example.invalid/);
    assert.doesNotMatch((await req(publicLink)).text,/Rue confidentielle|client@example.invalid/);
    const list=await req(queue,null,cookie);
    assert.equal(list.status,200);
    assert.match(list.text,/Client &lt;script&gt;privé/);
    assert.match(list.text,new RegExp('/clients/'+contact.id));
    const confirm=list.text.match(/action="([^"]+\/valider)"/)[1];
    assert.equal((await req(confirm,{csrf:admin,accord:'1'})).status,401);
    assert.equal((await req(confirm,{csrf:admin},cookie)).status,400);
    assert.equal((await req(confirm,{csrf:admin,accord:'1'},cookie)).status,302);
    assert.equal((await req(formPath(day))).status,409);
    const blocked=(await req(publicLink)).text;
    assert.match(blocked,/09:00–17:00/);
    assert.doesNotMatch(blocked,/Rue confidentielle|client@example.invalid/);

    const other=formPath(occupiedLater);
    assert.equal((await req(other,{...fields,csrf:csrf((await req(other)).text)})).status,200);
    const client=db.createClient({name:'Autre client',default_vat_rate:21});
    const p=db.chantiers().create({client,quote:null,name:'Chantier concurrent',address:'Rue test',zone:''});
    db.chantiers().agenda.save(0,{chantier_id:p,start_day:occupiedLater,end_day:occupiedLater,start_half:0,end_half:0,status:'confirmed'});
    const second=(await req(queue,null,cookie)).text.match(/action="([^"]+\/valider)"/)[1];
    assert.match((await req(second,{csrf:admin,accord:'1'},cookie)).headers.location,/indisponible/);
    assert.match((await req(queue+'?indisponible=1',null,cookie)).text,/Rien n’a été bloqué/);
    const halfDay=availableDays[2];
    const morning=formPath(halfDay)+'/matin', afternoon=formPath(halfDay)+'/apres-midi', whole=formPath(halfDay)+'/journee';
    for(const [url,hours] of [[morning,/9 h–13 h/],[afternoon,/13 h–17 h/],[whole,/9 h–17 h/]]){
      const f=await req(url);
      assert.match(f.text,hours);
      assert.equal((await req(url,{...fields,csrf:csrf(f.text)})).status,200);
    }
    const rows=db.chantiers().agendaShare.bookingList().filter(row=>row.day===halfDay);
    const approve=period=>req(queue+'/'+rows.find(row=>row.period===period).id+'/valider',{csrf:admin,accord:'1'},cookie);
    assert.match((await req(queue,null,cookie)).text,/320 € HTVA/);
    assert.doesNotMatch((await approve('matin')).headers.location,/indisponible/);
    assert.equal((await req(morning)).status,409);
    assert.equal((await req(afternoon)).status,200);
    assert.equal((await req(whole)).status,409);
    const partial=await req(formPath(halfDay)+'?vue=mois');
    assert.equal(partial.status,200);
    assert.match(partial.text,/name="period" value="apres-midi" required checked/);
    assert.doesNotMatch(partial.text,/name="period" value="(?:matin|journee)"/);
    const stale=await req(formPath(halfDay),{...fields,csrf:csrf(partial.text),vue:'mois',period:'matin'});
    assert.equal(stale.status,409);
    assert.match(stale.text,/name="period" value="apres-midi"/);
    assert.match(stale.text,/Fixer des étagères/);
    assert.ok(stale.text.includes('href="'+share+'?vue=mois&amp;jour='+halfDay+'"'));
    assert.match((await approve('journee')).headers.location,/indisponible/);
    assert.doesNotMatch((await approve('apres-midi')).headers.location,/indisponible/);
    assert.equal((await req(afternoon)).status,409);
    const morningId=rows.find(row=>row.period==='matin').id;
    const cancelMorning=queue+'/'+morningId+'/annuler';
    assert.equal((await req(cancelMorning,{csrf:admin},cookie)).status,400);
    assert.equal((await req(cancelMorning,{csrf:admin,liberer:'1'})).status,401);
    assert.equal(notices.length,0);
    mailOutcome='auth';
    assert.match((await req(cancelMorning,{csrf:admin,liberer:'1'},cookie)).headers.location,/annulation=failed/);
    assert.match((await req(queue,null,cookie)).text,/Réessayer l’e-mail/);
    assert.equal((await req(morning)).status,200);
    mailOutcome='ok';
    assert.match((await req(queue+'/'+morningId+'/notifier',{csrf:admin},cookie)).headers.location,/annulation=sent/);
    assert.equal((await req(queue+'/'+morningId+'/notifier',{csrf:admin},cookie)).status,400);
    assert.equal(notices.length,2);
    assert.equal(notices[1].to,fields.email);
    assert.match(notices[1].subject,/Annulation/);
    assert.match(notices[1].text,/9 h–13 h/);
    assert.equal(db.getClient(contact.id).email,fields.email);
    const anotherForm=await req(morning);
    await req(morning,{...fields,csrf:csrf(anotherForm.text),email:fields.email.toUpperCase(),name:'Changed name'});
    assert.equal(db.listClients().filter(x=>x.email.toLowerCase()===fields.email).length,1);
    assert.equal(db.getClient(contact.id).name,fields.name);
    const afternoonId=rows.find(row=>row.period==='apres-midi').id;
    mailOutcome='unknown';
    assert.match((await req(queue+'/'+afternoonId+'/annuler',{csrf:admin,liberer:'1'},cookie)).headers.location,/annulation=uncertain/);
    assert.equal((await req(queue+'/'+afternoonId+'/notifier',{csrf:admin},cookie)).status,400);
    assert.equal(notices.length,3);
    assert.equal((await req(morning)).status,200);
    await req(owner+'/reservations',{csrf:admin,enabled:'0'},cookie);
    assert.equal((await req(formPath(day))).status,404);
    assert.match((await req(publicLink)).text,/09:00–17:00/);
  }finally{resetTransportFactory();await new Promise(resolve=>server.close(resolve));fs.rmSync(dir,{recursive:true,force:true});}
});

test('migration de la 1.8.86 : les créneaux existants restent réservés',()=>{
  const {DatabaseSync}=require('node:sqlite');
  const {createAgendaShareStore}=require('../src/agenda-share-store');
  const sql=new DatabaseSync(':memory:');
  try{
    sql.exec(`CREATE TABLE clients(id INTEGER PRIMARY KEY);
      CREATE TABLE agenda_booking_requests(
        id INTEGER PRIMARY KEY, day TEXT NOT NULL, period TEXT NOT NULL, created INTEGER NOT NULL,
        details TEXT NOT NULL, fingerprint TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending'
      );
      INSERT INTO agenda_booking_requests VALUES(41,'2027-01-12','matin',1,'ancienne demande','empreinte','confirmed');`);
    const first=createAgendaShareStore(sql);
    assert.deepEqual(first.confirmedBookings('2027-01-12','2027-01-12').map(x=>[x.id,x.period]),[[41,'matin']]);
    assert.equal(first.booking(41).details,'ancienne demande');
    assert.equal(first.booking(41).client_id,null);
    assert.equal(createAgendaShareStore(sql).booking(41).notice_state,'');
  }finally{sql.close();}
});
