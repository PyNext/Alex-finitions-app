'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {publicWeek}=require('../src/agenda-public-timeline');
const {localTime}=require('../src/agenda-share');
const event=(from,to)=>({start:Date.parse(from),end:Date.parse(to),title:'Ne jamais relayer'});
test('grille client : conserve la demi-heure exacte et les événements du soir sans titre',()=>{
  const periods=[
    event('2026-12-16T16:30:00+01:00','2026-12-16T17:00:00+01:00'),
    event('2026-12-16T20:00:00+01:00','2026-12-16T20:30:00+01:00'),
  ];
  const rows=publicWeek('2026-12-14',['2026-12-16'],[],periods,localTime);
  assert.equal(rows.length,7);
  assert.deepEqual(rows[2].blocks.map(({from,to,height,label})=>({from,to,height,label})),[
    {from:990,to:1020,height:30,label:'16:30–17:00'},
    {from:1200,to:1230,height:30,label:'20:00–20:30'},
  ]);
  assert.doesNotMatch(JSON.stringify(rows),/Ne jamais relayer/);
  assert.equal(rows[1].available,false);
});
test('grille client : union des chevauchements, limites civiles et jours fériés',()=>{
  const rows=publicWeek('2026-12-21',['2026-12-24','2026-12-25','2026-12-26','2026-12-27'],[
    {start_day:'2026-12-24',start_half:0,end_day:'2026-12-24',end_half:0,name:'Chantier privé'},
  ],[
    event('2026-12-26T14:00:00+01:00','2026-12-26T15:00:00+01:00'),
    event('2026-12-24T11:00:00+01:00','2026-12-24T12:15:00+01:00'),
    event('2026-12-24T23:45:00+01:00','2026-12-25T00:15:00+01:00'),
  ],localTime);
  assert.deepEqual(rows[3].blocks.map(s=>s.label),['08:00–12:15','23:45–24:00']);
  assert.equal(rows[4].holiday,'Noël');
  assert.equal(rows[4].blocks.length,0);
  assert.equal(rows[5].holiday,'');
  for(const d of rows.slice(5)){assert.ok(d.weekend&&d.available);assert.deepEqual(d.blocks,[]);}
  assert.doesNotMatch(JSON.stringify(rows),/Chantier privé/);
});
