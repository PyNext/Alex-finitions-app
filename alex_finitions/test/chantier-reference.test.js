'use strict';

const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { installChantierReferences, createWithChantierReference } = require('../src/chantier-reference');

test('references: stable legacy order, annual reset, no reuse or gaps from rejected creation', () => {
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON; CREATE TABLE chantiers(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL);');
  const insert=(name)=>Number(db.prepare('INSERT INTO chantiers(name) VALUES (?)').run(name).lastInsertRowid);
  const transaction=(fn)=>{db.exec('BEGIN');fn();db.exec('COMMIT');};
  const get=(id)=>db.prepare("SELECT printf('C%02d%02d', year%100, sequence) AS code FROM chantier_references WHERE chantier_id=?").get(id)?.code;
  try {
    ['Premier','Deuxième','Troisième'].forEach(insert);
    installChantierReferences(db,transaction);
    assert.deepEqual([1,2,3].map(get), ['C2601','C2602','C2603']);
    db.exec("UPDATE chantiers SET name='Nouveau nom' WHERE id=2; DELETE FROM chantiers WHERE id=3;");
    installChantierReferences(db,transaction);
    assert.equal(get(2),'C2602');
    assert.throws(()=>createWithChantierReference(db,2026,()=>insert('Premier')),/UNIQUE/);
    const next=createWithChantierReference(db,2026,()=>insert('Quatrième'));
    assert.equal(get(next),'C2604');
    let following;
    transaction(()=>{following=createWithChantierReference(db,2027,()=>insert('Année suivante'));});
    assert.equal(get(following),'C2701');
  } finally {db.close();}
});
