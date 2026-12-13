'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const script=fs.readFileSync(path.join(__dirname,'../public/app-back.js'),'utf8');
const origin='https://example.test',base='/api/hassio_ingress/batibot_test';
const absolute=part=>origin+base+part;

function tab() {
  const storage=new Map();
  return (href,referrer='',state=null,options={})=>{
    const listeners={}, replaced=[];
    let popped=0;
    const history={length:options.length??8,state,replaceState(next){this.state=next;},back(){popped++;}};
    const arrow={href:options.fallback??base+'/menu',addEventListener(key,fn){listeners[key]=fn;}};
    const location={href,origin,replace(url){replaced.push(url);}};
    const sessionStorage={getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)};
    vm.runInNewContext(script,{URL,history,location,sessionStorage,
      document:{currentScript:{dataset:{appBase:base}},referrer,querySelector:()=>arrow},window:{addEventListener(){}}});
    return {arrow,history,replaced,click(){listeners.click?.({button:0,preventDefault(){}});return popped;}};
  };
}

test('Flèche mobile : retour réel vers le chantier ou vers une liste filtrée',()=>{
  const open=tab();
  const starting=absolute('/devis?statut=brouillon#resultats');
  const project=absolute('/chantiers/7');
  open(starting);
  const site=open(project,starting.split('#')[0]);
  assert.equal(site.arrow.href,base+'/devis?statut=brouillon#resultats');
  const quote=open(absolute('/devis/9?depuis_chantier=7'),project);
  assert.equal(quote.arrow.href,base+'/chantiers/7');
  assert.equal(quote.click(),1);
  const backSite=open(project,'',site.history.state);
  assert.equal(backSite.arrow.href,base+'/devis?statut=brouillon#resultats');
});

test('Flèche mobile : après enregistrement, pas de retour à la même fiche',()=>{
  const open=tab(),home=absolute('/chantiers'),project=absolute('/chantiers/5'),client=absolute('/clients/10?depuis_chantier=5');
  open(home);open(project,home);open(client,project);
  const saved=open(client+'&ok=1',client);
  assert.equal(saved.arrow.href,base+'/chantiers/5');
  assert.equal(saved.click(),0);
  assert.deepEqual(saved.replaced,[base+'/chantiers/5']);
  const next=open(project,client+'&ok=1');
  assert.equal(next.arrow.href,base+'/chantiers');
});

test('Flèche mobile : retour habituel pour une ouverture directe ou depuis un autre site',()=>{
  const open=tab(),deep=absolute('/factures/1');
  for(const referrer of ['',origin+'/config/apps','https://outside.test/chantiers/2']) {
    const page=open(deep,referrer,null,{fallback:base+'/factures'});
    assert.equal(page.arrow.href,base+'/factures');
    assert.equal(page.click(),0);
  }
});

test('Flèche mobile : le retour après avoir sauvé depuis une réservation ne rouvre pas le formulaire',()=>{
  const open=tab(),tasks=absolute('/a-faire'),book=absolute('/agenda/demandes#demande-4');
  const client=absolute('/clients/12?retour=%2Fagenda%2Fdemandes%23demande-4');
  open(tasks);
  open(book,tasks);
  assert.equal(open(client,book.split('#')[0]).arrow.href,base+'/agenda/demandes#demande-4');
  const restored=open(book,client);
  assert.equal(restored.arrow.href,base+'/a-faire');
  assert.equal(restored.click(),0);
  assert.deepEqual(restored.replaced,[base+'/a-faire']);
});
