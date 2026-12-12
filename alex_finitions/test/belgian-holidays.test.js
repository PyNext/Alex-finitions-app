'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {addDays}=require('../src/format');
const {holiday}=require('../src/belgian-holidays');

test('jours fériés belges : les dix dates exactes et aucun congé ajouté autour de Noël',()=>{
  const expected=['2026-01-01','2026-04-06','2026-05-01','2026-05-14','2026-05-25','2026-07-21','2026-08-15','2026-11-01','2026-11-11','2026-12-25'];
  const actual=[];
  for(let d='2026-01-01';d<'2027-01-01';d=addDays(d,1))if(holiday(d))actual.push(d);
  assert.deepEqual(actual,expected);
  assert.equal(holiday('2027-03-29'),'Lundi de Pâques');
  assert.equal(holiday('2027-05-06'),'Ascension');
  assert.equal(holiday('2027-05-17'),'Lundi de Pentecôte');
  assert.equal(holiday('2026-12-24'),'');
  assert.equal(holiday('2026-12-26'),'');
});
