'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'batibot-invoice-test-'));
process.env.DATA_DIR = dataDir;
process.env.INGRESS_MODE = '1';
const db = require('../src/db');
const { app } = require('../src/server');
const { addDays, summarize, todayISO } = require('../src/format');
const { REDUCED_VAT_NOTICE, reducedVatNoticeFromQuote } = require('../src/invoice');

const sourceLines = [
  { line_type: 'titre', description: 'Rénovation' },
  { line_type: 'sous_titre', description: 'Cuisine' },
  { line_type: 'texte', description: 'Protection du sol' },
  { line_type: 'poste', description: 'Peinture', quantity_milli: 2000, unit: 'm²', unit_price_cents: 5000, vat_rate: 6 },
  { line_type: 'poste', description: 'Livraison', quantity_milli: 1000, unit: 'forfait', unit_price_cents: 2000, vat_rate: 21 },
];

let server;
let base;
let clientId;

test.before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  clientId = db.createClient({
    name: 'Client fictif', vat_number: '', email: 'test@example.com', phone: '',
    billing_address: 'Rue de la Facture 1', jobsite_address: '', default_vat_rate: 21,
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.closeDatabase();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function quote(status = 'accepte', number, lines = sourceLines) {
  const id = db.insertQuote({
    number: number || db.nextNumber(2026), date: '2026-01-03', validity_days: 30,
    client_id: clientId, client_name: 'Client fictif', client_email: 'test@example.com',
    client_billing_address: 'Rue de la Facture 1', jobsite_address: 'Rue du Chantier 2',
    default_vat_rate: 6, status, created_at: '2026-01-03T11:00:00Z', updated_at: '2026-01-03T11:00:00Z',
  });
  db.replaceLines(id, lines);
  return id;
}

async function get(route) {
  return fetch(base + route, { redirect: 'manual' });
}

async function post(route, values = {}) {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    for (const item of Array.isArray(value) ? value : [value]) body.append(key, item);
  }
  return fetch(base + route, { method: 'POST', body, redirect: 'manual' });
}

function form(overrides = {}) {
  return {
    action: 'save', date: '2026-12-01', due_date: '2026-12-20', client_id: 'snapshot',
    jobsite_address: 'Rue du Chantier 2', default_vat_rate: '6',
    line_type: sourceLines.map((l) => l.line_type),
    line_description: sourceLines.map((l) => l.description),
    line_qty: ['', '', '', '2', '1'], line_unit: ['', '', '', 'm²', 'forfait'],
    line_price: ['', '', '', '50,00', '20,00'], line_vat: ['21', '21', '21', '6', '21'],
    ...overrides,
  };
}

async function draft(id) {
  const response = await post(`/devis/${id}/facturer`);
  assert.equal(response.status, 302);
  return response.headers.get('location');
}

test('migration additive et réexécutable : les anciennes lignes et les devis restent intacts', () => {
  const id = quote('envoye');
  const before = db.getQuote(id);
  const oldLines = db.getLines(id);
  // Même schéma que v1.4.2 : les deux seules nouvelles tables sont absentes.
  const connection = db.openDatabase(dataDir);
  connection.exec('DROP TABLE invoice_lines; DROP TABLE invoices;');
  db.closeDatabase();
  for (let i = 0; i < 2; i++) {
    db.openDatabase(dataDir);
    assert.deepEqual(db.getQuote(id), before);
    assert.deepEqual(db.getLines(id), oldLines);
    assert.deepEqual(db.listInvoices(), []);
  }
});

test('seul un devis accepté crée un brouillon unique et copie chaque ligne sans modifier le devis', async () => {
  for (const status of ['brouillon', 'a_envoyer', 'envoye', 'refuse']) {
    const id = quote(status);
    assert.doesNotMatch(await (await get(`/devis/${id}`)).text(), /Comptabiliser pour la facturation/);
    assert.equal((await post(`/devis/${id}/facturer`)).status, 409);
  }
  assert.equal((await post('/devis/9999/facturer')).status, 404);
  const id = quote();
  assert.match(await (await get(`/devis/${id}`)).text(), /Comptabiliser pour la facturation/);
  const [route, sameRoute] = await Promise.all([draft(id), draft(id)]);
  assert.equal(route, sameRoute);
  assert.equal(db.listInvoices().length, 1);
  const invoice = db.getInvoice(Number(route.split('/').pop()));
  assert.equal(invoice.number, null);
  assert.equal(invoice.quote_number, db.getQuote(id).number);
  assert.equal(invoice.client_name, 'Client fictif');
  assert.equal(invoice.client_billing_address, 'Rue de la Facture 1');
  assert.equal(invoice.jobsite_address, 'Rue du Chantier 2');
  assert.equal(invoice.date, todayISO());
  assert.equal(invoice.due_date, addDays(invoice.date, 15));
  const fields = ['line_type', 'description', 'quantity_milli', 'unit', 'unit_price_cents', 'vat_rate'];
  const comparable = (lines) => lines.map((line) => fields.map((f) => line[f]));
  assert.deepEqual(comparable(db.getInvoiceLines(invoice.id)), comparable(db.getLines(id)));
  const html = await (await get(route)).text();
  assert.match(html, /Facture en brouillon/);
  assert.match(html, /name="due_date"/);
  assert.match(html, /Protection du sol/);
  assert.equal((await get(route + '/pdf')).status, 409);
  assert.equal((await post(route + '/payer', { paid_on: '2026-12-02' })).status, 409);
  const quoteHtml = await (await get(`/devis/${id}`)).text();
  assert.match(quoteHtml, /Voir la facture en brouillon/);
  assert.doesNotMatch(quoteHtml, /Comptabiliser pour la facturation/);
  assert.equal((await post(`/devis/${id}/supprimer`)).status, 409);
  assert.match(await (await get('/menu')).text(), /href="\/factures"/);
  assert.match(await (await get('/factures')).text(), /Sans numéro/);
});

test('édition et validation atomique : pas de numéro perdu, PDF, verrouillage et paiement', async () => {
  const id = quote();
  const route = await draft(id);
  const invoiceId = Number(route.split('/').pop());
  const original = db.getLines(id);
  const oldOriginal = db.getQuote(id);
  const bad = await post(route, form({ action: 'validate', due_date: '2026-11-30' }));
  assert.equal(bad.status, 400);
  assert.match(await bad.text(), /L’échéance ne peut pas précéder/);
  assert.equal(db.getInvoice(invoiceId).number, null);
  const badVat = await post(route, form({ action: 'validate', line_vat: ['21','21','21','12','21'] }));
  assert.equal(badVat.status, 400);
  const noPostes = await post(route, form({
    action: 'validate', line_type: ['texte'], line_description: ['Texte seul'],
  }));
  assert.equal(noPostes.status, 400);
  assert.equal(db.getInvoice(invoiceId).number, null);
  const savedForm = form({ jobsite_address: 'Adresse modifiée', line_price: ['', '', '', '60', '20'] });
  const saved = await post(route, savedForm);
  assert.equal(saved.headers.get('location'), route + '?ok=1');
  const edited = db.getInvoice(invoiceId);
  assert.equal(edited.number, null);
  assert.equal(edited.jobsite_address, 'Adresse modifiée');
  assert.equal(edited.due_date, '2026-12-20');
  const validation = await Promise.all([
    post(route, { ...savedForm, action: 'validate' }),
    post(route, { ...savedForm, action: 'validate' }),
  ]);
  assert.deepEqual(validation.map((r) => r.status).sort(), [302, 409]);
  let invoice = db.getInvoice(invoiceId);
  assert.equal(invoice.number, '2026-001');
  assert.equal(invoice.status, 'validee');
  assert.equal(invoice.reduced_vat_notice, REDUCED_VAT_NOTICE);
  assert.equal(summarize(db.getInvoiceLines(invoiceId)).tvac, 15140);
  assert.deepEqual(db.getLines(id), original);
  assert.deepEqual(db.getQuote(id), oldOriginal);
  const company = JSON.parse(invoice.company_snapshot);
  assert.ok(company.vat_number && company.iban);
  assert.ok(!('smtp_password' in company));
  assert.ok(invoice.logo_snapshot.length);
  const pdfResponse = await get(route + '/pdf');
  assert.equal(pdfResponse.status, 200);
  assert.match(pdfResponse.headers.get('content-disposition'), /facture-2026-001\.pdf/);
  const pdf = Buffer.from(await pdfResponse.arrayBuffer());
  assert.equal(pdf.toString('ascii', 0, 5), '%PDF-');
  assert.ok(pdf.length > 2000);
  assert.match(await (await get(`/devis/${id}`)).text(), /Voir la facture 2026-001/);
  assert.match(await (await get(route)).text(), /Communication[^]*Facture 2026-001/);
  assert.equal((await post(route, { ...savedForm, jobsite_address: 'Ne doit pas passer' })).status, 409);
  assert.equal((await post(route + '/payer', { paid_on: '2026-02-31' })).status, 400);
  assert.equal((await post(route + '/payer', { paid_on: '2026-12-03' })).status, 302);
  assert.equal((await post(route + '/payer', { paid_on: '2026-12-04' })).status, 409);
  invoice = db.getInvoice(invoiceId);
  assert.equal(invoice.status, 'payee');
  assert.equal(invoice.paid_on, '2026-12-03');
  assert.equal(invoice.jobsite_address, 'Adresse modifiée');
  assert.equal(invoice.number, '2026-001');
  assert.match(await (await get('/factures')).text(), /Payée/);
});

test('la séquence dépend de l’année et pas de l’ordre des brouillons ; aucune mention 6 % sur une facture à 21 %', async () => {
  const early = await draft(quote());
  const late = await draft(quote());
  const only21 = form({ action: 'validate', line_vat: ['21','21','21','21','21'] });
  const yearly = form({ action: 'validate', date: '2027-01-02', due_date: '2027-01-17' });
  assert.equal((await post(late, only21)).status, 302);
  assert.equal((await post(early, yearly)).status, 302);
  const saved = (route) => db.getInvoice(Number(route.split('/').pop()));
  assert.equal(saved(late).number, '2026-002');
  assert.equal(saved(late).reduced_vat_notice, '');
  assert.equal(saved(early).number, '2027-001');
  assert.match(await (await get(late)).text(), /Validée/);
  assert.doesNotMatch(await (await get(late)).text(), /première occupation/);
});


test('réutilise une mention légale complète sortie des remarques, pas une mention incomplète', () => {
  const withStraightApostrophes = REDUCED_VAT_NOTICE.replaceAll('’', "'");
  assert.equal(reducedVatNoticeFromQuote({ remarks: 'Note interne.\n' + withStraightApostrophes }), withStraightApostrophes);
  assert.equal(reducedVatNoticeFromQuote({ remarks: 'TVA 6 % : logement de plus de dix ans.' }), '');
});

test('liste des devis : les raccourcis respectent le statut et les enregistrements existants', async () => {
  const draftId = quote('brouillon');
  const sentId = quote('envoye');
  const rejectedId = quote('refuse');
  const original = db.getQuote(sentId);
  const oldLines = db.getLines(sentId);
  async function list() { return (await get('/devis')).text(); }

  let html = await list();
  assert.ok(html.includes('Actions du devis ' + original.number));
  assert.ok(html.includes(`/devis/${draftId}/dupliquer`));
  assert.ok(html.includes(`/devis/${sentId}/accepter`));
  assert.ok(!html.includes(`/devis/${sentId}/facturer`));
  assert.ok(!html.includes(`/devis/${draftId}/accepter`));
  assert.ok(!html.includes(`/devis/${rejectedId}/accepter`));
  assert.equal((await post(`/devis/${draftId}/accepter`)).status, 409);
  assert.equal((await post(`/devis/${rejectedId}/accepter`)).status, 409);

  const copy = await post(`/devis/${sentId}/dupliquer`);
  assert.equal(copy.status, 302);
  const copyId = Number(copy.headers.get('location').match(/\/devis\/(\d+)/)[1]);
  const duplicate = db.getQuote(copyId);
  assert.equal(duplicate.status, 'brouillon');
  assert.equal(duplicate.client_id, original.client_id);
  assert.equal(duplicate.jobsite_address, original.jobsite_address);
  assert.notEqual(duplicate.number, original.number);
  assert.deepEqual(db.getLines(copyId).map(({ id, quote_id, ...line }) => line),
    oldLines.map(({ id, quote_id, ...line }) => line));
  assert.deepEqual(db.getQuote(sentId), original);
  assert.equal(db.invoiceForQuote(copyId), null);

  const accepted = await post(`/devis/${sentId}/accepter`);
  assert.equal(accepted.status, 302);
  assert.equal(accepted.headers.get('location'), '/devis');
  assert.equal(db.getQuote(sentId).status, 'accepte');
  assert.deepEqual(db.getLines(sentId), oldLines);
  html = await list();
  assert.ok(!html.includes(`/devis/${sentId}/accepter`));
  assert.ok(html.includes(`/devis/${sentId}/facturer`));

  const invoiceLink = await draft(sentId);
  html = await list();
  assert.ok(!html.includes(`/devis/${sentId}/facturer`));
  assert.ok(html.includes(`href="${invoiceLink}">Voir la facture</a>`));
  assert.equal(await draft(sentId), invoiceLink);
});

test('fiche devis : le seul Enregistrer visible est en bas, sans Dupliquer', async () => {
  const html = await (await get(`/devis/${quote('envoye')}`)).text();
  const top = html.slice(html.indexOf('<div class="page-head">'), html.indexOf('<div class="quote-layout">'));
  assert.ok(!top.includes('>Enregistrer</button>'));
  assert.ok(!html.includes('>Dupliquer</button>'));
  const save = html.indexOf('<div class="quote-save">');
  assert.ok(save > html.indexOf('name="remarks"'));
  assert.match(html.slice(save), /name="action" value="save">Enregistrer<\/button>/);
});

test('bureau : recherche sans accents, filtres d’échéance et tableau de bord cohérents', async () => {
  const ref = quote('accepte');
  const old = db.getQuote(ref);
  db.updateQuote(ref, { ...old, client_name: 'Rénovation d’Émeline', reference: 'Cuisine Grenat' });
  assert.match(await (await get('/devis?q=emeline%20grenat&statut=accepte')).text(),
    /Rénovation d’Émeline/);
  assert.match(await (await get('/devis?q=emeline&statut=refuse')).text(),
    /Aucun devis ne correspond/);

  const draftRoute = await draft(ref);
  const draftId = Number(draftRoute.split('/').pop());
  const due = '2020-12-20';
  const date = '2020-12-01';
  assert.equal((await post(draftRoute, form({ action: 'validate', date, due_date: due }))).status, 302);
  let html = await (await get('/factures?statut=retard&q=emeline')).text();
  assert.ok(html.includes('Rénovation d’Émeline'));
  assert.ok(html.includes('20/12/2020'));
  assert.ok(html.includes('class="desktop-late">En retard'));
  assert.match(await (await get('/factures?statut=payee&q=emeline')).text(),
    /Aucune facture ne correspond/);
  html = await (await get('/')).text();
  assert.match(html, /Tableau de bord/);
  assert.match(html, /href="\/factures\?statut=retard"/);

  assert.equal((await post('/factures/' + draftId + '/payer', { paid_on: todayISO() })).status, 302);
  assert.match(await (await get('/factures?statut=retard&q=emeline')).text(),
    /Aucune facture ne correspond/);
  assert.match(await (await get('/factures?statut=payee&q=emeline')).text(), /Rénovation d’Émeline/);
});

test('interface desktop : contrôles de liste, totaux et sections de paramètres réels', async () => {
  const quoteId = quote('envoye');
  const response = await get('/devis?statut=envoye');
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /desktop\.css\?v=\d+\.\d+\.\d+" media="screen and \(min-width: 1000px\)"/);
  assert.match(html, /Menu ordinateur/);
  assert.match(html, /<summary class="btn secondary">.*Filtres/);
  assert.match(html, /name="statut" value="envoye"/);
  assert.match(html, /Total HT/);
  assert.ok(html.includes('/devis/' + quoteId + '/dupliquer'));
  const settings = await (await get('/reglages')).text();
  for (const id of ['societe', 'logo-document', 'email-configuration']) {
    assert.ok(settings.includes('href="#' + id + '"'));
    assert.ok(settings.includes('id="' + id + '"'));
  }
  assert.match(settings, /method="post" action="\/reglages\/email"/);
});

test('interface mobile : recherche et statuts dans les deux listes, lien PDF natif et actions du devis', async () => {
  const quoteId = quote('envoye');
  for (const route of ['/devis', '/factures']) {
    const html = await (await get(route + '?q=Client')).text();
    const mobile = html.match(/<form[^>]+class="mobile-list-toolbar card(?: quote-quick-search)?"[\s\S]*?<\/form>/)?.[0];
    assert.ok(mobile, route);
    assert.match(mobile, /type="search" enterkeyhint="search" value="Client"/);
    assert.match(mobile, /<select name="statut" aria-label="Statut">/);
    assert.match(mobile, /Tout effacer/);
  }
  const editor = await (await get('/devis/' + quoteId)).text();
  assert.match(editor, /data-jump-to-totals/);
  assert.match(editor, /data-toggle-option>Mettre en option/);
  assert.match(editor, /name="action" value="visualisation"/);
  const preview = await (await get('/devis/' + quoteId + '/apercu')).text();
  assert.ok(preview.includes('class="btn quote-mobile-open-pdf" href="/devis/' + quoteId + '/pdf"'));
});

test('liste mobile compacte : numéro, date, client, montant et statut, avec le PDF dans le menu', async () => {
  const id = quote('envoye');
  const response = await get('/devis?statut=envoye');
  assert.equal(response.status, 200);
  const html = await response.text();
  const mobile = html.split('<div class="record-list quote-compact-list">')[1].split('<div class="table-wrap list-table">')[0];
  assert.match(mobile, /<time datetime="2026-01-03">03\/01\/2026<\/time>/);
  assert.match(mobile, /Total TVAC 130,20\s+€/);
  assert.match(mobile, /Client fictif/);
  assert.match(mobile, /Envoyé/);
  assert.ok(mobile.includes(`href="/devis/${id}/apercu">Voir le PDF`));
  assert.ok(mobile.includes(`action="/devis/${id}/accepter"`));
  assert.ok(html.includes(`href="/devis/${id}/apercu">PDF`), 'le raccourci direct reste sur ordinateur');
});

test('liste des factures compacte : Effacer un brouillon conserve le devis et protège les factures numérotées', async () => {
  const source = quote('accepte', '2026-910');
  const billSource = quote('accepte', '2026-911');
  const paidSource = quote('accepte', '2026-912');
  const unissued = await draft(source);
  const numbered = await draft(billSource);
  const paid = await draft(paidSource);
  assert.equal((await post(numbered, form({ action: 'validate' }))).status, 302);
  assert.equal((await post(paid, form({ action: 'validate' }))).status, 302);
  const paidId = Number(paid.split('/').pop());
  assert.equal(db.markInvoicePaid(paidId, '2026-12-03'), true);
  const list = await (await get('/factures')).text();
  assert.match(list, /invoice-compact-list/);
  assert.ok(list.includes('Actions de la facture en brouillon, devis 2026-910'));
  assert.ok(list.includes('Facture numérotée'));
  assert.equal(list.split(unissued + '/supprimer"').length - 1, 2, 'mobile et ordinateur');
  for (const route of [numbered, paid]) {
    assert.ok(!list.includes(route + '/supprimer"'));
    const existing = db.getInvoice(Number(route.split('/').pop()));
    assert.equal((await post(route + '/supprimer')).status, 409);
    assert.deepEqual(db.getInvoice(existing.id), existing);
  }
  const lines = db.getLines(source);
  const original = db.getQuote(source);
  const id = Number(unissued.split('/').pop());
  assert.ok(db.getInvoiceLines(id).length > 0);
  assert.equal((await post(unissued + '/supprimer')).status, 302);
  assert.equal((await get(unissued)).status, 404);
  assert.equal((await post(unissued + '/supprimer')).status, 404);
  assert.equal(db.invoiceForQuote(source), null);
  assert.deepEqual(db.getInvoiceLines(id), []);
  assert.deepEqual(db.getQuote(source), original);
  assert.deepEqual(db.getLines(source), lines);
  assert.match(await (await get('/devis/' + source)).text(), /Comptabiliser pour la facturation/);
  const newPath = await draft(source);
  assert.equal(db.getInvoice(Number(newPath.split('/').pop())).number, null);
});
