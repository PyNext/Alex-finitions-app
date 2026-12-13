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
    assert.match((await req(publicLink)).text,/Demander un créneau/);
    assert.doesNotMatch((await req(owner+'/apercu?vue=semaine&jour='+day,null,cookie)).text,/\/demander\//);
    assert.equal((await req(formPath(weekend))).status,409);
    assert.equal((await req(formPath(day),null,null,'wrong.example')).status,404);
    const form=(await req(formPath(day)));
    const fields={csrf:csrf(form.text),name:'Client <script>privé</script>',email:'client@example.invalid',
      phone:'0470123456',address:'Rue confidentielle',tasks:'Fixer des étagères',materials:'Vis',contact:'Téléphone'};
    assert.equal((await req(formPath(day),{...fields,csrf:'no'})).status,403);
    assert.equal((await req(formPath(day),{...fields,tasks:''})).status,400);
    assert.match((await req(formPath(day),fields)).text,/Demande reçue/);
    assert.equal((await req(formPath(day),fields)).status,200);
    assert.match((await req('/a-faire',null,cookie)).text,/Demandes de réservation/);
    assert.equal(db.chantiers().agendaShare.pendingBookings(),1);
    assert.doesNotMatch(JSON.stringify(db.chantiers().agendaShare.bookingList()),/Rue confidentielle|client@example.invalid/);
    assert.doesNotMatch((await req(publicLink)).text,/Rue confidentielle|client@example.invalid/);
    const list=await req(queue,null,cookie);
    assert.equal(list.status,200);
    assert.match(list.text,/Client &lt;script&gt;privé/);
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
    assert.match((await approve('journee')).headers.location,/indisponible/);
    assert.doesNotMatch((await approve('apres-midi')).headers.location,/indisponible/);
    assert.equal((await req(afternoon)).status,409);
    const morningId=rows.find(row=>row.period==='matin').id;
    assert.equal((await req(queue+'/'+morningId+'/retirer',{csrf:admin},cookie)).status,400);
    assert.equal((await req(queue+'/'+morningId+'/retirer',{csrf:admin,liberer:'1'},cookie)).status,302);
    assert.equal((await req(morning)).status,200);
    await req(owner+'/reservations',{csrf:admin,enabled:'0'},cookie);
    assert.equal((await req(formPath(day))).status,404);
    assert.match((await req(publicLink)).text,/09:00–17:00/);
  }finally{await new Promise(resolve=>server.close(resolve));fs.rmSync(dir,{recursive:true,force:true});}
});
