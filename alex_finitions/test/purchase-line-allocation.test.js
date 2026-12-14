'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {remainingLines,allocateLines,toUnits}=require('../src/purchase-line-allocation');

test('la dernière part reçoit le centime restant et la somme ne dépasse jamais la ligne',()=>{
  const picker={digest:'ok',lines:[{id:0,quantity:'3.000',amount:100}]};
  const reservations=[];
  for(const cents of [33,33,34]) {
    const current=allocateLines(picker,reservations,[[0,toUnits('1')]]);
    assert.equal(current.amount,cents);
    reservations.push({line_ids:current.lineIds,line_quantities:current.lineQuantities,line_digest:current.digest});
  }
  assert.equal(remainingLines(picker,reservations)[0].used,true);
  assert.equal(allocateLines(picker,reservations,[[0,toUnits('0,5')]]),null);
  const reopened=reservations.slice(1);
  assert.equal(allocateLines(picker,reopened,[[0,toUnits('1')]]).amount,33);
});

test('anciens rattachements et original modifié : pas de réutilisation d’une ligne existante',()=>{
  const picker={digest:'ok',lines:[{id:0,quantity:'50.00',amount:230},{id:1,quantity:'1.25',amount:1000}]};
  const legacy={line_ids:'[0]',line_quantities:null,line_digest:'ok'};
  assert.equal(remainingLines(picker,[legacy])[0].used,true);
  assert.equal(allocateLines(picker,[legacy],[[0,toUnits('10')]]),null);
  assert.equal(allocateLines(picker,[legacy],[[1,toUnits('0,25')]]).amount,200);
  assert.equal(allocateLines({...picker,digest:'changed'},[legacy],[[1,toUnits('0,25')]]),null);
  assert.equal(allocateLines(picker,[{line_ids:null}],[ [1,toUnits('0,25')] ]),null);
});
