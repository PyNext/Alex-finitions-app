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
function chartModel(mixed=false) {
  return {current:months[1],ranges:[['1','1 mois'],['3','3 mois'],['6','6 mois'],['year','1 an']]
    .map(([key,label])=>({key,label,mixed:key!=='1'&&mixed,period:{today:'2026-12-10'},months:key==='1'?months.slice(-1):months}))};
}

test('la carte mensuelle est suivie de quatre périodes avec les montants près des barres',()=>{
  const text=render(chartModel());
  assert.doesNotMatch(text,/Selon les mouvements importés/);
  const [visible,details]=text.split('<details>');
  assert.ok(details.startsWith('\n    <summary>Graphique des entrées et sorties'));
  assert.ok(!visible.includes('novembre'));
  assert.match(visible,/Trésorerie du mois.*décembre/);
  assert.match(visible,/cash-history-net-negative/);
  assert.ok(visible.includes(formatMoney(-25000)));
  assert.match(visible,/--cash-width: 50%/);
  assert.match(visible,/--cash-width: 100%/);
  assert.match(details,/data-cash-select="1" checked/);
  assert.deepEqual([...details.matchAll(/data-cash-panel="([^"]+)"/g)].map(m=>m[1]),['1','3','6','year']);
  assert.match(details,/class="cash-bars"/);
  assert.match(details,/Depuis janvier 2026/);
  assert.match(details,/<dd>[^<]+<\/dd><span class="cash-month-rail"/);
  assert.ok(details.includes('novembre 2026'));
  assert.ok(details.includes(formatMoney(100000)));
});

test('la carte mensuelle sûre reste visible même si le détail couvre plusieurs comptes',()=>{
  const rendered=render(chartModel(true));
  assert.match(rendered,/--cash-width: 50%/);
  assert.match(rendered,/Plusieurs comptes sur la période/);
  assert.match(rendered,/class="cash-bars"/);
  assert.doesNotMatch(rendered,/novembre/);
});
