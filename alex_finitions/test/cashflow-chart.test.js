'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ejs=require('ejs');
const {formatMoney,formatDate}=require('../src/format');
const css=fs.readFileSync(path.join(__dirname,'../public/style.css'),'utf8');
const filename=path.join(__dirname,'../views/partials/cashflow-chart.ejs');
const template=fs.readFileSync(filename,'utf8');
const months=[
  {month:'2026-11',label:'novembre',count:1,entries:100000,exits:0,net:100000,last:'2026-11-18'},
  {month:'2026-12',label:'décembre',count:2,entries:25000,exits:50000,net:-25000,last:'2026-12-08'},
];
const render=(chart)=>ejs.render(template,{chart,chartId:'demo-chart',formatMoney,formatDate,base:'/demo'},{filename});
function chartModel(mixed=false) {
  return {ranges:[['1','1 mois'],['3','3 mois'],['6','6 mois'],['year','1 an']]
    .map(([key,label])=>({key,label,mixed:key!=='1'&&mixed,period:{today:'2026-12-10'},months:key==='1'?months.slice(-1):months}))};
}

test('les quatre périodes s’affichent directement, sans résumé ni menu à ouvrir',()=>{
  const details=render(chartModel());
  assert.doesNotMatch(details,/Selon les mouvements importés|Variation du mois|Graphique des entrées|<details>/);
  assert.match(details,/<h3 id="demo-chart">Trésorerie<\/h3>\s*<fieldset/);
  const once=details.split('data-cash-panel="1"')[1].split('data-cash-panel="3"')[0];
  assert.ok(!once.includes('novembre'));
  assert.ok(once.includes(formatMoney(-25000)));
  assert.match(once,/Banque à jour au <time datetime="2026-12-08">08\/12\/2026/);
  assert.doesNotMatch(once,/datetime="2026-11-18"/);
  assert.match(once,/--cash-width: 50%/);
  assert.match(once,/--cash-width: 100%/);
  assert.match(details,/data-cash-select="1" checked/);
  assert.deepEqual([...details.matchAll(/data-cash-panel="([^"]+)"/g)].map(m=>m[1]),['1','3','6','year']);
  assert.match(details,/class="cash-bars"/);
  assert.match(details,/Depuis janvier 2026/);
  assert.match(details,/<dd class="cash-amount-entry">[^<]+<\/dd>\s*<span class="cash-month-rail"/);
  assert.match(details,/cash-history-row-net cash-amount-exit/);
  assert.match(details,/cash-history-row-net cash-amount-entry/);
  const six=details.split('data-cash-panel="6"')[1].split('data-cash-panel="year"')[0];
  assert.deepEqual([...six.matchAll(/data-month="([^"]+)"/g)].map(m=>m[1]),['2026-12','2026-11']);
  assert.match(six,/Banque à jour au <time datetime="2026-11-18">18\/11\/2026/);
  assert.match(six,/--cash-width: 25%/);
  assert.match(six,/--cash-width: 50%/);
  assert.match(six,/--cash-width: 100%/);
  assert.match(css,/\.cash-bars[^}]*grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(css,/\.cash-history-detail \.cash-month-rail[^}]*grid-column: 2/);
  assert.ok(details.includes('novembre 2026'));
  assert.ok(details.includes(formatMoney(100000)));
});

test('la période sûre reste visible même si d’autres périodes couvrent plusieurs comptes',()=>{
  const rendered=render(chartModel(true));
  assert.match(rendered,/--cash-width: 50%/);
  assert.match(rendered,/Plusieurs comptes sur la période/);
  assert.match(rendered,/class="cash-bars"/);
  assert.doesNotMatch(rendered,/novembre/);
});

test('un mois sans données demeure distinct d’un mois à zéro',()=>{
  const chart=chartModel();
  chart.ranges[3].months=[{month:'2026-01',count:0,entries:0,exits:0,net:0},...months];
  const html=render(chart).split('data-month="2026-01"')[1];
  assert.match(html,/Aucun mouvement importé/);
  assert.doesNotMatch(html.split('data-month=')[0],/cash-history-row-net|Banque à jour au/);
});
