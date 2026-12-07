'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ejs=require('ejs');
const {formatMoney}=require('../src/format');
const template=fs.readFileSync(path.join(__dirname,'../views/partials/cashflow-chart.ejs'),'utf8');
const months=[
  {month:'2026-11',label:'novembre',count:1,entries:100000,exits:0,net:100000},
  {month:'2026-12',label:'décembre',count:2,entries:25000,exits:50000,net:-25000},
];
const render=(chart)=>ejs.render(template,{chart,chartId:'demo-chart',formatMoney,base:'/demo'});

test('la carte montre seulement les montants du mois ; les autres barres sont dans le détail replié',()=>{
  const text=render({months,current:months[1],mixed:false});
  assert.doesNotMatch(text,/Selon les mouvements importés/);
  const [visible,details]=text.split('<details>');
  assert.ok(details.startsWith('\n    <summary>Détail des 6 derniers mois'));
  assert.ok(!visible.includes('novembre'));
  assert.match(visible,/Trésorerie du mois.*décembre/);
  assert.match(visible,/cash-history-net-negative/);
  assert.ok(visible.includes(formatMoney(-25000)));
  assert.match(visible,/--cash-width: 50%/);
  assert.match(visible,/--cash-width: 100%/);
  assert.match(details,/class="cash-bars"/);
  assert.ok(details.includes('novembre 2026'));
  assert.ok(details.includes(formatMoney(100000)));
});

test('la carte mensuelle sûre reste visible même si le détail couvre plusieurs comptes',()=>{
  const rendered=render({months,current:months[1],mixed:true});
  assert.match(rendered,/--cash-width: 50%/);
  assert.match(rendered,/Plusieurs comptes sur la période/);
  assert.doesNotMatch(rendered,/class="cash-bars"|novembre/);
});
