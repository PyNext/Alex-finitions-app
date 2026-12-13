'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const script=fs.readFileSync(path.join(__dirname,'../public/agenda-share-copy.js'),'utf8');
const link='https://demo.example.invalid/test';
function setup({clipboard,execCommand}) {
  let click;
  const input={value:link,hidden:true,focus(){this.focused=true;},select(){},setSelectionRange(a,b){this.range=[a,b];}};
  const status={hidden:true,textContent:''};
  vm.runInNewContext(script,{navigator:{clipboard},document:{getElementById:id=>({
    'agenda-copy':{addEventListener:(event,handler)=>{assert.equal(event,'click');click=handler;}},
    'agenda-client-link':input,'agenda-copy-notice':status,
  })[id],execCommand}});
  return {input,status,click};
}
test('Copier le lien garde le champ caché dans le parcours normal',async()=>{
  let copied;
  const {input,status,click}=setup({clipboard:{writeText:async value=>{copied=value;}}});
  await click();
  assert.equal(copied,link);
  assert.equal(input.hidden,true);
  assert.equal(status.textContent,'Lien copié.');
});
test('Copier le lien prévoit une copie de secours sans laisser le lien visible si elle réussit',async()=>{
  const {input,status,click}=setup({execCommand:command=>command==='copy'});
  await click();
  assert.equal(input.hidden,true);
  assert.equal(status.textContent,'Lien copié.');
});
test('Le lien peut être copié manuellement seulement si la copie automatique échoue',async()=>{
  const {input,status,click}=setup({clipboard:{writeText:async()=>{throw new Error('test');}},execCommand:()=>false});
  await click();
  assert.equal(input.hidden,false);
  assert.equal(input.focused,true);
  assert.deepEqual(input.range,[0,link.length]);
  assert.equal(status.textContent,'Copie le lien sélectionné.');
});
