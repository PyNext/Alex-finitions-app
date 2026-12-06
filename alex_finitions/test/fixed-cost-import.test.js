'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { parseBelfius, suggestFixedCosts } = require('../src/fixed-cost-import');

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
    cents: 3950, count: 2, latest: '2026-02-04', variable: false, already: false });
  assert.equal(suggestFixedCosts([buf(...tx)], [{ title: 'Operateur Démo' }]).suggestions[0].already, true);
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
  assert.match(await list.text(), /Importer un CSV/);
  assert.equal((await upload([[Buffer.from('test'), 'photo.png']])).status, 400);
  const a = buf(...tx, row('18/02/2026', 'Assurance Démo', '-200,00'));
  const r = await upload([[a, 'demo.csv'], [a, 'doublons.csv']]);
  assert.equal(r.status, 200);
  const page = await r.text();
  assert.match(page, /3 opérations uniques/);
  assert.match(page, /3 doublon/);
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
  assert.match(await (await upload([[a, 'demo.csv']])).text(), /Déjà présent/);
});
