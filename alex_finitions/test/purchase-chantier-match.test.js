'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {suggestChantiers,buyerReference}=require('../src/purchase-chantier-match');
const projects=[
  {id:1,name:'Salle de bain',client_name:'Kathleen Exemple',address:'Rue Démo 7, 1410 Waterloo',quote_number:'2026-031'},
  {id:2,name:'Peinture',client_name:'Émilie Test',address:'Rue École 8, 1410 Waterloo',quote_number:'2026-038'},
  {id:3,name:'Extension',client_name:'Émile Test',address:'Allée Démo 21, 1300 Wavre',quote_number:'2026-042'},
];
test('référence client avec faute et localisation ambiguë : suggestions seulement',()=>{
  const typo=suggestChantiers('Catleen',projects);
  assert.deepEqual(typo.map(p=>p.id),[1]);
  assert.match(typo[0].reason,/proche/);
  const city=suggestChantiers('chantier Waterloo',projects);
  assert.deepEqual(city.map(p=>p.id).sort(),[1,2]);
  assert.equal(city[0].score,city[1].score);
  assert.ok(city.every(p=>p.address&&p.client&&p.quote));
  assert.equal(suggestChantiers('2026-042',projects)[0].id,3);
  assert.deepEqual(suggestChantiers('Chantier rue travaux',projects),[]);
});
test('lecture d’une référence client distincte du numéro de facture',()=>{
  assert.equal(buyerReference('Référence client : Catleen\nFacture n° TEST-58'),'Catleen');
  assert.equal(buyerReference('Projet : Grenoble\nBuyer reference CH-40'),'CH-40');
  assert.equal(buyerReference('Référence client : Catleen\nProject reference : Waterloo'),'');
  assert.equal(buyerReference('Référence clientèle : passe-partout'),'');
});

test('le code chantier exact prime sur le devis et le nom sans correspondance partielle',()=>{
  const examples=projects.map(p=>({...p,reference:'C260'+p.id}));
  const matches=suggestChantiers('Réf. C2603 · 2026-031 · Émilie',examples);
  assert.deepEqual(matches.map(x=>x.id),[3,1,2]);
  assert.equal(matches[0].reason,'Référence du chantier');
  assert.equal(suggestChantiers('c2603',examples)[0].id,3);
  assert.deepEqual(suggestChantiers('XC2603 C26030',examples),[]);
});
