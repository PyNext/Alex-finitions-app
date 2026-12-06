'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('fonds mobiles : plan Accueil/Menu, quadrillage cohérent pour les pages de travail', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batibot-backgrounds-'));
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
  const origin = `http://127.0.0.1:${server.address().port}`;
  const client = db.createClient({ name: 'Client de démonstration' });
  const project = db.chantiers().create({ client, quote: null, name: 'Chantier de démonstration', address: 'Rue Exemple', zone: 'Zone Démo' });
  const q = db.insertQuote({ number: db.nextNumber(2026), date: '2026-12-01', validity_days: 30,
    status: 'accepte', client_id: client, client_name: 'Client de démonstration',
    default_vat_rate: 21, created_at: '2026-12-01', updated_at: '2026-12-01' });
  db.replaceLines(q, [{ line_type: 'poste', description: 'Ligne test', quantity_milli: 1000, unit: 'u', unit_price_cents: 5000, vat_rate: 21 }]);
  const draft = db.createInvoiceFromQuote(q, '2026-12-01', '2026-12-15').id;
  db.saveFixedCost({ title: 'Frais de démonstration', frequency: 'mois', amount_cents: 1000 });
  const cost = db.listFixedCosts()[0].id;

  for (const route of ['/', '/menu']) {
    const response = await fetch(origin + route);
    assert.equal(response.status, 200, route);
    const html = await response.text();
    assert.match(html, /class="page-blueprint" aria-hidden="true"/, route);
    assert.doesNotMatch(html, /<main class="mobile-work-surface"/, route);
  }
  for (const route of [
    '/clients', '/clients/nouveau', `/clients/${client}`, `/clients/${client}/chantiers`,
    '/chantiers', '/chantiers/nouveau', `/chantiers/${project}`, `/chantiers/${project}/heures`, `/chantiers/${project}/depenses/nouvelle`,
    '/devis', '/devis/nouveau', `/devis/${q}`, `/devis/${q}/apercu`, `/devis/${q}/envoyer`,
    '/factures', `/factures/${draft}`, '/articles', '/articles/nouveau', '/reglages',
    '/frais-fixes', '/frais-fixes/nouveau', '/frais-fixes/import', `/frais-fixes/${cost}`, '/tva-estimee',
  ]) {
    const response = await fetch(origin + route);
    assert.equal(response.status, 200, route);
    const html = await response.text();
    assert.match(html, /<main class="mobile-work-surface">/, route);
    assert.match(html, /class="mobile-screen-back" aria-label="Retour" href="\/[^"]*"/, route);
    assert.doesNotMatch(html, /class="page-blueprint"/, route);
  }
  const pdf = await fetch(origin + `/devis/${q}/pdf`);
  assert.equal(pdf.status, 200);
  assert.match(pdf.headers.get('content-type'), /application\/pdf/);
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  const css = await (await fetch(origin + '/style.css?v=1.8.21-5')).text();
  assert.match(css, /@media screen and \(max-width: 699px\)\s*\{\s*main\.mobile-work-surface/);
  assert.doesNotMatch(css, /\.clients-directory main\s*\{\s*background-image/);
});
