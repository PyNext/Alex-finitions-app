'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { parseBelfius, suggestFixedCosts } = require('../src/fixed-cost-import');
const {sealUpdate,openUpdate,updatesFromSelection,sealCandidate,openCandidate,pendingFixedReview}=require('../src/fixed-cost-review');

const columns = "Compte;Date de comptabilisation;Numéro d'extrait;Numéro de transaction;Compte contrepartie;Nom contrepartie contient;Rue et numéro;Code postal et commune;Transaction;Date valeur;Montant;Devise;BIC;Code pays;Communications";
function row(day, name, amount, opt = {}) {
  const values = [opt.account || 'COMPTE-TEST', day, opt.statement || '', opt.ref || '', 'CP-TEST',
    name, '', '', opt.label || 'DOMICILIATION', day, amount, opt.currency || 'EUR', '', '', opt.message || ''];
  return values.map(value => '"' + String(value).replaceAll('"', '""') + '"').join(';');
}
function csv(...rows) {
  return ['Date de comptabilisation à partir de;01/01/2026', '', columns, ...rows].join('\r\n') + '\r\n';
}
const buf = (...rows) => Buffer.from('\uFEFF' + csv(...rows));
const tx = [
  row('04/01/2026', 'Opérateur Démo', '-39,50'),
  row('04/02/2026', 'Opérateur Démo', '-39,50'),
];

test('CSV Belfius : préambule, sans numéros, virgules et guillemets/multiligne', () => {
  const data = parseBelfius(buf(row('01/01/2026', 'Télécom; "test"', '-12,34', { message: 'ligne 1\r\nligne 2' })));
  assert.equal(data[0].day, '2026-01-01');
  assert.equal(data[0].cents, -1234);
  assert.equal(data[0].payee, 'Télécom; "test"');
  assert.equal(parseBelfius(Buffer.from('\uFEFF' + csv(...tx), 'utf16le')).length, 2);
});

test('CSV : retire le chevauchement de fichiers mais préserve les versements identiques du même export', () => {
  const first = buf(tx[0], tx[0], tx[1]);
  const second = buf(tx[0], tx[1]);
  assert.equal(parseBelfius(first).length, 3);
  assert.equal(suggestFixedCosts([first, second]).count, 3);
  assert.equal(suggestFixedCosts([first, second]).duplicates, 2);
  assert.throws(() => suggestFixedCosts([first, buf(row('04/01/2026', 'Autre', '-15', { account: 'COMPTE-2' }))]), /un seul compte/);
});

test('Détection sans fournisseur connu, ignore les achats irréguliers et les crédits', () => {
  const result = suggestFixedCosts([buf(...tx,
    row('05/01/2026', 'Matériaux Démo', '-150,00'), row('06/01/2026', 'Matériaux Démo', '-150,00'),
    row('08/02/2026', 'Recette Démo', '120,00'),
    row('04/01/2026', 'Devise étrangère', '-50,00', { currency: 'USD' }),
  )]);
  assert.equal(result.rejectedCurrency, 1);
  assert.equal(result.suggestions.length, 1);
  assert.deepEqual(result.suggestions[0], { title: 'Opérateur Démo', category: '', frequency: 'mois',
    cents: 3950, count: 2, latest: '2026-02-04', variable: false, already: false, series:['operateur demo','mois',3950] });
  assert.equal(suggestFixedCosts([buf(...tx)], [{ title: 'Operateur Démo' }]).suggestions[0].already, true);
});

test('Ignorer une série bancaire ne masque pas un autre montant du même fournisseur',()=>{
  const series=buf(...tx,row('04/03/2026','OPERATEUR DEMO','-39,50'),
    row('05/01/2026','Opérateur Démo','-70,00'),row('05/02/2026','Opérateur Démo','-70,00'));
  const before=suggestFixedCosts([buf(...tx)],[],'2026-03-10').suggestions[0];
  const dismissal=openCandidate(sealCandidate(before),'dismiss-candidate');
  const ignored=new Map([[dismissal.key,dismissal.title]]);
  const raw=suggestFixedCosts([series],[],'2026-03-10');
  const review=pendingFixedReview(raw,new Set(),ignored);
  assert.equal(review.count,1);
  assert.deepEqual(review.result.suggestions.map(x=>x.cents),[7000]);
  assert.equal(review.result.count,5);
  assert.equal(openUpdate(sealCandidate(before)),null);
});

test('Bouton Ignorer : retire la carte et actualise la pastille sans soumettre le formulaire du frais', async()=>{
  let submitCount=0, size=1, fail=true;
  const callbacks={}, button={disabled:false}, badge={remove(){this.removed=true;}}, empty={hidden:true};
  const feedback={replaceChildren(...args){this.children=args;}};
  const dismiss={disabled:false,value:'signed-candidate',dataset:{dismissBank:'/preview/ignored'},addEventListener(name,fn){callbacks[name]=fn;}};
  const heading={hidden:false};
  const section={dataset:{ignoredUrl:'/review#fixed-cost-ignored'},querySelectorAll(selector){return selector==='[data-pending-bank-candidate]' ? Array(size).fill({}) : [];},
    querySelector(selector){return {'[data-bank-dismiss-status]':feedback,'.proposal-badge':badge,'[data-no-bank-candidates]':empty,'[data-bank-candidate-heading]':heading}[selector];}};
  const form={querySelector(selector){return {'button[type="submit"]':button,'[data-candidate-status]':{},'[data-dismiss-bank]':dismiss}[selector];},
    remove(){size=0;},closest(){return section;},addEventListener(name){if(name==='submit')submitCount++;}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/fixed-cost-import.js'),'utf8'),{
    document:{activeElement:dismiss,querySelectorAll:()=>[form],createElement:()=>({focus(){this.focused=true;}})},
    location:{hash:''}, URLSearchParams, fetch:async(url,request)=>{
      assert.equal(url,'/preview/ignored');
      assert.equal(request.body.toString(),'candidate=signed-candidate');
      return {ok:!fail,json:async()=>({ok:true})};
    },
  });
  await callbacks.click();
  assert.equal(size,1);
  assert.equal(dismiss.disabled,false);
  assert.match(feedback.textContent,/non ignorée/);
  fail=false;
  await callbacks.click();
  assert.equal(submitCount,1);
  assert.equal(size,0);
  assert.equal(badge.removed,true);
  assert.equal(empty.hidden,false);
  assert.equal(heading.hidden,true);
  assert.equal(feedback.children[1].href,'/review#fixed-cost-ignored');
});

test('Suggère sans inventer une fréquence et sépare deux contrats de montants distincts', () => {
  const cases = suggestFixedCosts([buf(
    row('04/01/2026', 'Assurances Démo', '-75,00'), row('04/02/2026', 'Assurances Démo', '-75,00'),
    row('09/01/2026', 'Assurances Démo', '-40,00'), row('09/02/2026', 'Assurances Démo', '-40,00'),
    row('06/01/2026', 'Autre Assurance', '-900,00'),
    row('04/01/2026', 'Orange', '-49,50'), row('04/02/2026', 'Orange', '-50,50'),
  )]).suggestions;
  const contracts = cases.filter(s => s.title.startsWith('Assurances Démo'));
  assert.equal(contracts.length, 2);
  assert.deepEqual(contracts.map(s => s.cents), [4000, 7500]);
  assert.equal(cases.find(s => s.title === 'Autre Assurance').frequency, '');
  assert.equal(cases.find(s => s.title === 'Orange').cents, 5000);
  assert.equal(cases.find(s => s.title === 'Orange').variable, true);
});

test('Un document incorrect ou une ligne incomplète ne produit pas de suggestion silencieuse', () => {
  assert.throws(() => parseBelfius(Buffer.from('%PDF-1.6')), /Format non reconnu/);
  assert.throws(() => parseBelfius(buf('ligne;incomplète')), /ligne de transaction 1/);
  assert.throws(() => parseBelfius(buf('"guillemet')), /guillemet/);
  assert.throws(() => parseBelfius(buf(row('31/02/2026', 'Démo', '-1,00'))), /invalide/);
});

test('réimport : contrat annuel connu avec un seul débit et jour mensuel tolérant le week-end', () => {
  const renewal = {id:1,title:'Abonnement Vertuoza',amount_cents:184613,frequency:'an',vat_basis:'tvac',vat_invoice_date:'2026-09-10'};
  const phone = {id:2,title:'Téléphone Orange',amount_cents:6000,frequency:'mois',vat_basis:'tvac'};
  const rows=buf(row('15/09/2026','VERTUOZA SA','-1846,13'),row('18/09/2026','Orange Belgium','-65,00'),
    row('20/10/2026','Orange Belgium','-65,00'),row('18/11/2026','Orange Belgium','-65,00'));
  const r=suggestFixedCosts([rows],[renewal,phone],'2026-12-06');
  const a=r.updates.find(x=>x.cost.id===1);
  assert.deepEqual(a.schedule,{day:15,latest:'2026-09-15'});
  assert.equal(a.upcoming,'2027-09-15');
  assert.equal(a.frequency,null);
  assert.equal(a.amount,null);
  assert.equal(r.suggestions.find(s=>s.title==='VERTUOZA SA').already,true);
  const m=r.updates.find(x=>x.cost.id===2);
  assert.deepEqual(m.schedule,{day:18,latest:'2026-11-18'});
  assert.equal(m.upcoming,'2026-12-18');
  assert.equal(m.amount,6500);
  const payload=openUpdate(sealUpdate(m));
  assert.deepEqual(updatesFromSelection(phone,payload,{amount:'1'}),{amount_cents:6500,bank_amount_date:'2026-11-18'});
  assert.deepEqual(updatesFromSelection(phone,payload,{schedule:'1'}),{bank_day:18,bank_latest_date:'2026-11-18'});
  assert.equal(updatesFromSelection({...phone,amount_cents:6100},payload,{schedule:'1'}),null);

  assert.equal(suggestFixedCosts([rows],[{...phone,vat_basis:'htva',vat_rate_bps:2100}],'2026-12-06').updates[0].amount,null);
  assert.equal(suggestFixedCosts([rows],[{...phone,bank_day:18,bank_latest_date:'2026-12-18'}],'2026-12-20').updates.length,0);
});

test('réimport : contrats ambigus, mois de fin et fréquence nécessitant des preuves',()=>{
  const cost={id:1,title:'Démo Société',amount_cents:4000,frequency:'mois',vat_basis:'tvac'};
  const tie=buf(row('31/01/2026','Démo Société','-55,00'));
  assert.equal(suggestFixedCosts([tie],[cost,{...cost,id:2}],'2026-12-06').updates.length,0);
  const quarter=buf(row('31/01/2026','Démo Société','-40,00'),row('30/04/2026','Démo Société','-40,00'),
    row('31/07/2026','Démo Société','-40,00'));
  const proposal=suggestFixedCosts([quarter],[cost],'2026-08-01').updates[0];
  assert.equal(proposal.frequency,'trimestre');
  assert.equal(proposal.schedule.day,31);
  assert.equal(proposal.upcoming,'2026-10-31');
  const eom=buf(row('30/09/2026','Démo Société','-40,00'),row('31/10/2026','Démo Société','-40,00'),row('30/11/2026','Démo Société','-40,00'));
  assert.equal(suggestFixedCosts([eom],[cost],'2026-12-06').updates[0].schedule.day,31);
});

test('petite erreur de saisie et tarif annuel modifié : un débit peut suffire, mais pas un montant HTVA',()=>{
  const annual={id:1,title:'Vertuoza',amount_cents:184613,frequency:'an',vat_basis:'tvac'};
  const month={id:2,title:'Orange',amount_cents:6000,frequency:'mois',vat_basis:'tvac'};
  const today='2026-12-06';
  const recent=row('15/09/2026','VERTUOZA SA','-1901,00');
  const previous=row('15/09/2025','VERTUOZA SA','-1846,13');
  let r=suggestFixedCosts([buf(recent,row('18/11/2026','Orange','-63,50'))],[annual,month],today);
  assert.deepEqual(r.updates.map(u=>[u.amount,u.amountReason]),[[190100,'annual'],[6350,'small']]);
  r=suggestFixedCosts([buf(previous,recent)],[annual],today);
  const a=r.updates[0];
  assert.equal(a.amount,190100);
  assert.equal(a.priorAnnualAmount,184613);
  assert.equal(suggestFixedCosts([buf(previous)],[{...annual,amount_cents:190100,bank_amount_date:'2026-09-15'}],today).updates[0].amount,null);
  assert.equal(suggestFixedCosts([buf(recent)],[{...annual,vat_basis:'htva',vat_rate_bps:2100}],today).updates[0].amount,null);
  assert.equal(suggestFixedCosts([buf(row('18/11/2026','Orange','-160,00'))],[month],today).updates[0].amount,null);
});
test('frais variable : les fluctuations et les faibles décalages de jour ne créent pas de correction',()=>{
  const cost={id:1,title:'Orange',amount_cents:6000,frequency:'mois',vat_basis:'tvac',bank_day:18,bank_latest_date:'2026-08-18'};
  const today='2026-12-06';
  const recent=buf(row('19/09/2026','Orange','-61,00'),row('20/10/2026','Orange','-62,00'),row('19/11/2026','Orange','-62,50'));
  const r=suggestFixedCosts([recent],[cost],today).updates[0];
  assert.equal(r.variable,true);
  assert.equal(r.amount,null);
  assert.equal(r.schedule,null);
  assert.equal(r.variableAverage,6183);
  const recentStable=buf(row('18/09/2026','Orange','-60,00'),row('18/10/2026','Orange','-69,00'),row('18/11/2026','Orange','-69,00'));
  assert.equal(suggestFixedCosts([recentStable],[cost],today).updates[0].amount,6900);
  assert.equal(suggestFixedCosts([recentStable],[{...cost,variable_amount:1}],today).updates[0].amount,null);
});
test('Integration Ingress : analyse sans sauvegarde, puis confirmation et détection de doublons', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batibot-import-test-'));
  process.env.DATA_DIR = dir;
  process.env.INGRESS_MODE = '1';
  const db = require('../src/db');
  const { app } = require('../src/server');
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.closeDatabase();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const prefix = '/api/hassio_ingress/batibot_import123456';
  const base = `http://127.0.0.1:${server.address().port}${prefix}`;
  const route = '/frais-fixes/import';
  const headers = { 'x-ingress-path': prefix };
  const upload = (parts) => {
    const body = new FormData();
    for (const [file, filename] of parts) body.append('statements', new Blob([file]), filename);
    return fetch(base + route, { method: 'POST', headers, body });
  };
  const list = await fetch(base + '/frais-fixes', { headers });
  assert.match(await list.text(), /Propositions de la banque/);
  assert.equal((await upload([[Buffer.from('test'), 'photo.png']])).status, 400);
  const a = buf(...tx, row('18/02/2026', 'Assurance Démo', '-200,00'));
  const r = await upload([[a, 'demo.csv'], [a, 'doublons.csv']]);
  assert.equal(r.status, 200);
  const page = await r.text();
  assert.doesNotMatch(page, /opérations uniques|doublon\(s\)|Frais reconnus sans changement|Une dépense récurrente/);
  assert.match(page, /aria-label="2 propositions"/);
  assert.match(page, /Opérateur Démo/);
  assert.match(page, /Assurance Démo/);
  assert.match(page, /<option value="" selected>À préciser/);
  assert.match(page, /<select name="vat_basis" required>/);
  assert.match(page, /Sans TVA \(suggéré\)/);
  assert.match(page, /name="vat_rate" inputmode="decimal" value=""/);
  assert.doesNotMatch(page, /COMPTE-TEST|CP-TEST|mobile-refresh\.js/);
  assert.equal(db.listFixedCosts().length, 0);
  const approve = (title, freq, vat_basis = 'tvac', rate = '21') => fetch(base + route + '/ajouter', {
    method: 'POST', headers: { ...headers, accept: 'application/json' },
    body: new URLSearchParams({ title, frequency: freq, amount: '39,50', vat_basis, vat_rate: rate }),
  });
  assert.equal((await approve('Opérateur Démo', '')).status, 400);
  assert.equal((await approve('Opérateur Démo', 'mois', '12%')).status, 400);
  assert.equal((await approve('Opérateur Démo', 'mois', 'tvac', '')).status, 400);
  assert.equal((await approve('Opérateur Démo', 'mois', '', '')).status, 400);
  assert.equal((await approve('Opérateur Démo', 'mois')).status, 200);
  assert.equal((await approve('Operateur Démo', 'mois')).status, 400);
  assert.equal(db.listFixedCosts().length, 1);
  assert.equal(db.listFixedCosts()[0].amount_cents, 3950);
  const fixedId = db.listFixedCosts()[0].id;
  const detail = await fetch(base + '/frais-fixes/' + fixedId, { headers });
  assert.match(await detail.text(), /<option value="tvac" selected>TVAC/);
  const updated = await fetch(base + '/frais-fixes/' + fixedId, { method: 'POST', headers, redirect: 'manual',
    body: new URLSearchParams({ title: 'Opérateur Démo', frequency: 'mois', amount: '39,50', vat_basis: 'htva', vat_rate: '21' }) });
  assert.equal(updated.status, 302);
  const changedDetail = await fetch(base + '/frais-fixes/' + fixedId, { headers });
  const edited = await changedDetail.text();
  assert.match(edited, /<option value="htva" selected>HTVA/);
  assert.match(edited, /name="vat_rate" inputmode="decimal" value="21"/);
  assert.equal((await approve('Assurance Démo', 'an', 'sans_tva', '')).status, 200);
  assert.equal(db.getFixedCost(fixedId).amount_cents, 3950);
  const listAfter = await (await fetch(base + '/frais-fixes', { headers })).text();
  assert.match(listAfter, /39,50.*HTVA/);
  assert.match(listAfter, /21 % · TVA 8,30/);
  assert.match(listAfter, /Sans TVA/);
  assert.ok(listAfter.indexOf('Idées de frais à ajouter') >= 0 && listAfter.indexOf('Idées de frais à ajouter') < listAfter.indexOf('fixed-cost-total'));
  const already=await (await upload([[a, 'demo.csv']])).text();
  assert.doesNotMatch(already,/Ajouter ce frais|Déjà présent|Frais reconnus sans changement/);
  const annual = await fetch(base+'/frais-fixes',{method:'POST',headers,redirect:'manual',body:new URLSearchParams({
    title:'Abonnement Vertuoza',frequency:'an',amount:'1846,13',vat_basis:'tvac',vat_rate:'21',vat_invoice_date:'2026-09-10',
  })});
  assert.equal(annual.status,302);
  const annualId=db.listFixedCosts().find(c=>c.title==='Abonnement Vertuoza').id;
  const file=buf(row('15/09/2026','VERTUOZA SA','-1846,13'));
  let reimport=await(await upload([[file,'annual.csv']])).text();
  assert.match(reimport,/aria-label="1 proposition"/);
  assert.match(reimport,/Dernier le 15\/09\/2026/);
  assert.match(reimport,/15\/09\/2027/);
  let token=/name="proposal" value="([^"]+)"/.exec(reimport)[1];
  const apply=(fields)=>fetch(base+route+'/actualiser',{method:'POST',headers:{...headers,accept:'application/json'},body:new URLSearchParams(fields)});
  assert.equal((await apply({proposal:token})).status,400);
  const tampered=(token[0]==='a'?'b':'a')+token.slice(1);
  assert.equal((await apply({proposal:tampered,schedule:'1'})).status,400);
  const before=await(await fetch(base+'/frais-fixes/'+annualId,{headers})).text();
  assert.doesNotMatch(before,/Dernier débit confirmé/);
  assert.equal((await apply({proposal:token,schedule:'1'})).status,200);
  assert.equal((await apply({proposal:token,schedule:'1'})).status,409);
  const after=await(await fetch(base+'/frais-fixes/'+annualId,{headers})).text();
  assert.match(after,/Dernier débit confirmé[^<]*15\/09\/2026/);
  assert.match(after,/name="vat_invoice_date"[^>]*value="2026-09-10"/);
  assert.match(after,/name="vat_rate"[^>]*value="21"/);
  assert.equal(db.getFixedCost(annualId).amount_cents,184613);
  assert.equal(db.listFixedCosts().length,3);
  reimport=await(await upload([[file,'annual.csv']])).text();
  assert.doesNotMatch(reimport,/name="proposal"/);
  const changed=await(await upload([[buf(row('15/09/2026','VERTUOZA SA','-1901,00')),'changed.csv']])).text();
  assert.match(changed,/Montant annuel à confirmer/);
  const amountToken=/name="proposal" value="([^"]+)"/.exec(changed)[1];
  assert.equal((await apply({proposal:amountToken,amount:'1'})).status,200);
  assert.equal(db.getFixedCost(annualId).amount_cents,190100);
  const fixedAfter=await(await fetch(base+'/frais-fixes/'+annualId,{headers})).text();
  assert.match(fixedAfter,/name="vat_invoice_date"[^>]*value="2026-09-10"/);
  assert.match(fixedAfter,/name="bank_day"[^>]*value="15"/);
  assert.match(fixedAfter,/name="vat_rate"[^>]*value="21"/);
  const manual = await fetch(base+'/frais-fixes/'+annualId,{method:'POST',headers,redirect:'manual',body:new URLSearchParams({
    title:'Abonnement Vertuoza',frequency:'an',amount:'1901,00',vat_basis:'tvac',vat_rate:'21',
    vat_invoice_date:'2026-09-10',bank_day:'15',variable_amount:'1',
  })});
  assert.equal(manual.status,302);
  assert.match(await(await fetch(base+'/frais-fixes/'+annualId,{headers})).text(),/<option value="1" selected>Montant variable/);
  const next=await(await upload([[buf(row('15/09/2026','VERTUOZA SA','-1908,00')),'next.csv']])).text();
  assert.doesNotMatch(next,/name="proposal"/);



});
