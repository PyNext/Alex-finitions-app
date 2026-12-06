'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('listes : gestes et confirmations seulement pour les frais, devis et factures effaçables', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batibot-swipe-test-'));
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
  const prefix = '/api/hassio_ingress/batibot_swipe123456';
  const root = `http://127.0.0.1:${server.address().port}${prefix}`;
  function hit(route, method = 'GET') {
    return fetch(root + route, { method, redirect: 'manual', headers: { 'x-ingress-path': prefix } });
  }
  const client = db.createClient({ name: 'Client fictif Swipe' });
  function makeQuote(status, client_name) {
    const id = db.insertQuote({ number: db.nextNumber(2026), date: '2026-12-01', validity_days: 30,
      status, client_id: client, client_name, default_vat_rate: 21, created_at: '2026-12-01', updated_at: '2026-12-01' });
    db.replaceLines(id, [{ line_type: 'poste', description: 'Ligne test', quantity_milli: 1000, unit: 'u', unit_price_cents: 5000, vat_rate: 21 }]);
    return id;
  }
  const free = makeQuote('brouillon', 'Devis libre');
  const linked = makeQuote('accepte', 'Devis lié au brouillon');
  const draft = db.createInvoiceFromQuote(linked, '2026-12-01', '2026-12-15').id;
  const numberedQuote = makeQuote('accepte', 'Facture numérotée');
  const numbered = db.createInvoiceFromQuote(numberedQuote, '2026-12-01', '2026-12-15').id;
  assert.ok(db.saveInvoice(numbered, db.getInvoice(numbered), db.getInvoiceLines(numbered), { company: {}, logo: null, notice: '' }));
  db.saveFixedCost({ title: 'Assurance fictive', amount_cents: 12000, frequency: 'an' });
  const cost = db.listFixedCosts()[0].id;

  for (const [route, allowed, protectedItems] of [
    ['/frais-fixes', cost, []], ['/devis', free, [linked, numberedQuote]], ['/factures', draft, [numbered]],
  ]) {
    const html = await (await hit(route)).text();
    const card = (id) => html.match(new RegExp('<div class="record-slide"[^>]*>[^]*?<a class="record-main" href="' + prefix + route + '/' + id + '"'));
    // Match each row by splitting at its own wrapper, so a preceding row cannot grant permission.
    const rows = html.split('<div class="record-slide"').slice(1);
    const findRow = (id) => rows.find(row => row.includes('class="record-main" href="' + prefix + route + '/' + id + '"'));
    assert.ok(card(allowed));
    assert.match(findRow(allowed), /^ data-swipe-delete>/);
    assert.match(findRow(allowed), /data-swipe-action[^>]+hidden/);
    assert.match(html, /data-record-delete-dialog/);
    assert.match(html, /records-swipe\.js\?v=1\.8\.21/);
    for (const id of protectedItems) {
      assert.match(findRow(id), /^>/);
      assert.doesNotMatch(findRow(id), /data-swipe-action/);
      assert.equal((await hit(route + '/' + id + '/supprimer', 'POST')).status, 409);
    }
  }

  assert.equal((await hit('/frais-fixes/' + cost + '/supprimer')).status, 404);
  assert.equal(db.getFixedCost(cost).title, 'Assurance fictive');
  assert.equal((await hit('/frais-fixes/' + cost + '/supprimer', 'POST')).status, 302);
  assert.equal(db.getFixedCost(cost), null);
  assert.equal((await hit('/factures/' + draft + '/supprimer', 'POST')).status, 302);
  assert.equal(db.getInvoice(draft), null);
  assert.ok(db.getQuote(linked));
});
