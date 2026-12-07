'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mailbox,signalKey,createPeppolMail}=require('../src/ha-peppol-mail');
const user='notifications@example.test';
const metadata={initial:false,username:user,sender:'noreply@octopus.be',subject:'Octopus : Vous avez reï¿½u un nouveau document peppol.',entry_id:'abc123',uid:12};
const message=(data={},type='imap_content')=>({variables:{trigger:{event:{event_type:type,data:{...metadata,...data}}}}});

test('filtre la boîte et la notification réelle sans lire le corps du mail',()=>{
  assert.equal(mailbox({octopus_mailbox:' Notifications@example.test '},'test'),user);
  assert.equal(mailbox({octopus_mailbox:user},''),'');
  assert.equal(signalKey(message(),user),'abc123:12');
  for(const candidate of [message({initial:true}),message({sender:'autre@octopus.be'}),message({username:'else@example.test'}),
    message({subject:'Octopus : Démo et support'}),message({uid:null}),message({},'unrelated')]) {
    assert.equal(signalKey(candidate,user),'');
  }
  const sensitive=message();
  Object.defineProperty(sensitive.variables.trigger.event.data,'text',{get(){throw Error('ne pas lire');}});
  assert.equal(signalKey(sensitive,user),'abc123:12');
});

test('Home Assistant : abonnement ciblé, UID dédoublonné, reconnexion et arrêt',async t=>{
  const sessions=[];
  let signals=0;
  const listener=createPeppolMail({username:user,onSignal:()=>signals++,connect:async()=>{
    const s={alive:true,close(){this.alive=false;},async command(command,cb){
      if(command.type==='ping') return;
      assert.deepEqual(command,{type:'subscribe_trigger',trigger:{platform:'event',event_type:'imap_content',
        event_data:{username:user,sender:'noreply@octopus.be'}}});
      this.emit=cb;
    }};
    sessions.push(s); return s;
  }});
  t.after(()=>listener.stop());
  listener.start();
  await listener.ensure();
  assert.ok(listener.listening());
  const first=sessions[0];
  first.emit(message());
  first.emit(message());
  first.emit(message({initial:true,uid:13}));
  assert.equal(signals,1);
  first.close();
  assert.equal(listener.listening(),false);
  await listener.ensure();
  sessions[1].emit(message());
  sessions[1].emit(message({uid:13}));
  assert.equal(signals,2);
  listener.stop();
  sessions[1].emit(message({uid:14}));
  assert.equal(signals,2);
});
