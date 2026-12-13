'use strict';

process.env.BATIBOT_VAT_ESTIMATE_ENABLED = '1';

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

  const reminderLink=draftRoute+'/relancer';
  assert.match(await (await get(draftRoute)).text(),new RegExp('href="'+reminderLink+'">Relancer'));
  const reminder=await get(reminderLink);
  assert.equal(reminder.status,200);
  assert.match(reminder.headers.get('cache-control'),/no-store/);
  const reminderHtml=await reminder.text();
  assert.match(reminderHtml,/mailto:test@example\.com\?subject=.*&amp;body=/);
  assert.match(reminderHtml,/Reste à payer[^]*130,20\s*€/);
  assert.equal((await post(reminderLink)).status,404);
  assert.equal((await post('/factures/' + draftId + '/payer', { paid_on: todayISO() })).status, 302);
  assert.equal((await get(reminderLink)).status,409);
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
  for (const href of ['/reglages/profil','/reglages/email','/devis/reglages?depuis=reglages','/reglages/factures']) {
    assert.ok(settings.includes('href="' + href + '"'));
  }
  assert.doesNotMatch(settings,/name="smtp_password"/);
  const profile=await (await get('/reglages/profil')).text();
  assert.match(profile,/id="societe"/);
  assert.match(profile,/id="logo-document"/);
  const email=await (await get('/reglages/email')).text();
  assert.match(email, /method="post" action="\/reglages\/email"/);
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

test('note de crédit partielle : facture intacte, PDF distinct et encaissement du net', async () => {
  const { randomUUID } = require('node:crypto');
  const route=await draft(quote());
  assert.equal((await get(route+'/note-de-credit')).status,409);
  assert.equal((await post(route,form({action:'validate'}))).status,302);
  const id=Number(route.split('/').at(-1));
  const before=db.getInvoice(id);
  const lines=db.getInvoiceLines(id);
  const date=todayISO();
  const input={date, reason:'Geste commercial', mode:'partial',base6:'50',base21:'0',confirm:'oui',token:randomUUID()};
  assert.match(await (await get(route+'/note-de-credit')).text(), /Montant HTVA à 6/);
  assert.equal((await post(route+'/note-de-credit',{...input,base6:'101'})).status,400);
  assert.equal((await post(route+'/note-de-credit',{...input,confirm:''})).status,400);
  assert.equal((await post(route+'/note-de-credit',input)).status,302);
  assert.equal((await post(route+'/note-de-credit',input)).status,302);
  const html=await (await get(route)).text();
  assert.match(html,/Reste à encaisser :[^]*77,20\s*€/);
  const noteLinks=[...html.matchAll(/href="([^"]+\/notes-de-credit\/\d+\/pdf)"/g)];
  assert.equal(noteLinks.length,1);
  const pdf=await get(noteLinks[0][1]);
  assert.equal(pdf.status,200);
  assert.match(pdf.headers.get('content-disposition'),/note-de-credit-NC-\d{4}-001.pdf/);
  assert.equal(Buffer.from(await pdf.arrayBuffer()).toString('ascii',0,5),'%PDF-');
  assert.deepEqual(db.getInvoice(id),before);
  assert.deepEqual(db.getInvoiceLines(id),lines);

  assert.equal((await post(route+'/payer',{paid_on:date})).status,302);
  const {creditStore}=require('../src/credit-notes');
  const store=creditStore(path.join(dataDir,'app.db'));
  assert.equal(store.receiptEvents().find(e=>e.invoice_id===id).cents,7720);
  assert.match(await (await get(route)).text(),/Reste à encaisser :[^]*0,00\s*€/);
  assert.doesNotMatch(await (await get(route)).text(),/Reste à rembourser/);
});

test('note de crédit totale non payée ne crée ni encaissement ni remboursement',async()=>{
  const { randomUUID }=require('node:crypto');
  const route=await draft(quote());
  assert.equal((await post(route,form({action:'validate'}))).status,302);
  const input={date:todayISO(),reason:'Annulation',mode:'full',confirm:'oui',token:randomUUID()};
  assert.equal((await post(route+'/note-de-credit',input)).status,302);
  assert.equal((await post(route+'/note-de-credit',{...input,token:randomUUID()})).status,400);
  const html=await(await get(route)).text();
  assert.match(html,/Créditée/);
  assert.match(html,/Reste à encaisser :[^]*0,00\s*€/);
  assert.doesNotMatch(html,/Marquer comme payée|Reste à rembourser/);
  assert.equal((await post(route+'/payer',{paid_on:input.date})).status,409);
});

test('facture déjà payée : remboursement réel et partiel sans changer le solde CSV',async()=>{
  const {randomUUID}=require('node:crypto');
  const route=await draft(quote());
  assert.equal((await post(route,form({action:'validate'}))).status,302);
  const date=todayISO();
  assert.equal((await post(route+'/payer',{paid_on:date})).status,302);
  const id=Number(route.split('/').at(-1));
  assert.equal((await post(route+'/note-de-credit',{date,reason:'Remise',mode:'partial',base21:'10',confirm:'oui',token:randomUUID()})).status,302);
  const before=await(await get(route)).text();
  assert.match(before,/Reste à rembourser :[^]*12,10\s*€/);
  const token=randomUUID();
  assert.equal((await post(route+'/remboursement',{date,amount:'12,11',token})).status,400);
  assert.equal((await post(route+'/remboursement',{date,amount:'5',token})).status,302);
  assert.equal((await post(route+'/remboursement',{date,amount:'5',token})).status,302);
  const after=await(await get(route)).text();
  assert.match(after,/Reste à rembourser :[^]*7,10\s*€/);
  assert.equal((after.match(/Remboursé le/g)||[]).length,1);
  assert.equal((await post(route+'/remboursement',{date,amount:'7,10',token:randomUUID()})).status,302);
  assert.doesNotMatch(await(await get(route)).text(),/Reste à rembourser/);
  assert.equal(db.getInvoice(id).paid_on,date);
  const {cashflowStore}=require('../src/cashflow');
  assert.equal(cashflowStore(path.join(dataDir,'app.db')).bankOverview().count,0);
});

test('deux corrections successives soldent la TVA d’origine au centime',async()=>{
  const {randomUUID}=require('node:crypto');
  const route=await draft(quote());
  const small=form({action:'validate',line_qty:['','','','1','1'],line_price:['','','','0,10','0,00']});
  assert.equal((await post(route,small)).status,302);
  for(const mode of ['partial','full']){
    assert.equal((await post(route+'/note-de-credit',{date:todayISO(),reason:'Correction d’arrondi',mode,base6:'0,05',confirm:'oui',token:randomUUID()})).status,302);
  }
  const id=Number(route.split('/').at(-1));
  const {creditStore}=require('../src/credit-notes');
  const totals=summarize(db.getInvoiceLines(id));
  const state=creditStore(path.join(dataDir,'app.db')).snapshot(db.getInvoice(id),totals);
  assert.equal(state.due,0);
  assert.equal(state.credit,totals.tvac);
  assert.equal(state.notes.reduce((s,n)=>s+n.vat6,0),totals.vat6);
});

test('CSV Banque : deux virements rapprochés, une facture réglée, trop-perçu classé sans doublon',async()=>{
  const {addDays,formatMoney}=require('../src/format');
  const route=await draft(quote());
  const today=todayISO();
  const day=addDays(today,-1);
  assert.equal((await get(route+'/relancer')).status,409);
  assert.equal((await post(route,form({action:'validate',date:day,due_date:day}))).status,302);
  const id=Number(route.split('/').at(-1)), invoice=db.getInvoice(id);
  const other=await draft(quote());
  assert.equal((await post(other,form({action:'validate',date:day,due_date:today}))).status,302);
  assert.equal((await get(other+'/relancer')).status,409);
  const column="Compte;Date de comptabilisation;Numéro d'extrait;Numéro de transaction;Nom contrepartie;Transaction;Montant;Devise;Communications";
  const csv=[column,
    ['BE00000000000000',day,1,1,'Client Premier','Virement','40,00','EUR','Facture '+invoice.number].join(';'),
    ['BE00000000000000',today,1,2,'Client Deuxième','Virement','100,00','EUR','Facture '+invoice.number].join(';'),
    ['BE00000000000000',today,1,3,'Autre Entrée','Virement','20,00','EUR','Texte privé sans référence'].join(';'),
  ].join('\n');
  async function importCsv(){
    const body=new FormData();body.append('statements',new Blob([csv],{type:'text/csv'}),'test.csv');
    return fetch(base+'/banque/import',{method:'POST',body,redirect:'manual'});
  }
  assert.doesNotMatch(await (await get('/a-faire')).text(), /Paiements à rapprocher/);
  let r=await importCsv();assert.equal(r.status,200);assert.match(await r.text(),/3 entrées à traiter/);
  const home=await (await get('/')).text();
  assert.match(home,/todo-shortcut" href="\/a-faire"/);
  assert.doesNotMatch(home,/Paiements à rapprocher|href="\/banque\/encaissements"/);
  assert.match(await (await get('/a-faire')).text(), /href="\/banque\/encaissements"[\s\S]*Paiements à rapprocher[\s\S]*aria-label="3 actions à traiter"/);
  assert.doesNotMatch(home.split('id="mobile-money-title"')[1].split('</section>')[0],/Paiements à rapprocher/);
  const menu=await (await get('/menu')).text();
  const menuInvoices=menu.match(/<a href="\/factures" data-menu-link>[\s\S]*?<\/a>/)?.[0];
  const menuBank=menu.match(/<a href="\/banque" data-menu-link>[\s\S]*?<\/a>/)?.[0];
  assert.ok(menuInvoices && menuBank);
  assert.doesNotMatch(menuInvoices,/proposal-badge/);
  assert.match(menuBank,/aria-label="3 actions à traiter">3/);
  const lateLink=home.match(/<a [^>]+aria-label="Factures en retard : (\d+)"[^>]*>[\s\S]*?<\/a>/);
  assert.ok(lateLink);
  // Invoice tests can leave other late invoices; compare with the filtered list,
  // not the three pending bank lines created in this test.
  const overdue=await (await get('/factures?statut=retard')).text();
  assert.match(lateLink[0],new RegExp('proposal-badge-overlay[^>]*>'+lateLink[1]+'<'));
  assert.ok(Number(lateLink[1])>=1);
  assert.doesNotMatch(overdue,/Paiements à rapprocher/);
  assert.doesNotMatch(overdue,/aria-label="3 entrées à traiter"/);
  const readChart=async()=> (await (await get('/')).text()).split('id="cash-history-mobile"')[1].split('</section>')[0];
  const beforeChart=await readChart();
  assert.ok(beforeChart.includes(formatMoney(day.slice(0,7)===today.slice(0,7)?16000:12000)));
  const bank=await(await get('/banque/encaissements')).text();
  assert.match(bank,/\+40,00\s+€/);
  assert.match(bank,/\+100,00\s+€/);
  assert.match(bank,/Référence trouvée : facture/);
  const octopusSalesLink=/href="\/banque\/encaissements\/\d+\/ventes-octopus[^"]*"/g;
  // No Octopus credentials are configured in these invoice-only tests.
  assert.equal([...bank.matchAll(octopusSalesLink)].length,0);
  const items=[...new Set(Array.from(bank.matchAll(/href="(\/banque\/encaissements\/\d+)"/g),m=>m[1]))].reverse();
  assert.equal(items.length,3);
  assert.equal(db.getInvoice(id).status,'validee');
  const pendingPayment=await(await get(items[0])).text();
  assert.match(pendingPayment,/Paiement partiel/);
  assert.equal([...pendingPayment.matchAll(octopusSalesLink)].length,0);
  const total=summarize(db.getInvoiceLines(id)).tvac;
  const first={invoice_id:String(id),expected_due:String(total)};
  assert.equal((await post(items[0]+'/lier',first)).status,302);
  assert.equal((await post(items[0]+'/lier',first)).status,302);
  assert.equal(db.getInvoice(id).status,'validee');
  const due=total-4000;
  let invoicePage=await(await get(route)).text();
  assert.ok(invoicePage.includes(formatMoney(due)));
  const partialReminder=await get(route+'/relancer');
  assert.equal(partialReminder.status,200);
  const partialHtml=await partialReminder.text();
  assert.ok(partialHtml.includes(formatMoney(due)));
  assert.ok(!partialHtml.includes(formatMoney(total)));
  assert.match(invoicePage,/Paiements reçus/);
  assert.equal((await post(items[1]+'/lier',first)).status,400);
  const second={...first,expected_due:String(due)};
  assert.equal((await post(items[1]+'/lier',second)).status,302);
  assert.equal(db.getInvoice(id).paid_on,today);
  assert.equal((await post(items[1]+'/delier',{confirm:'oui'})).status,302);
  assert.equal(db.getInvoice(id).status,'validee');
  assert.equal((await post(items[1]+'/lier',second)).status,302);
  assert.equal(db.getInvoice(id).status,'payee');
  assert.match(await(await get(items[1])).text(),/Reste à expliquer :[^]*9,80\s*€/);
  assert.equal((await post(items[1]+'/lier',{...first,invoice_id:other.split('/').at(-1)})).status,400);
  const classify=new FormData();
  classify.append('category','trop_percu');classify.append('note','À régulariser');
  classify.append('document',new Blob(['%PDF-1.6\nsynthetic demo'],{type:'application/pdf'}),'justif.pdf');
  assert.equal((await fetch(base+items[1]+'/classer',{method:'POST',body:classify,redirect:'manual'})).status,302);
  const document=await get(items[1]+'/justificatif');
  assert.equal(document.status,200);assert.match(document.headers.get('content-disposition'),/^attachment/);
  assert.match(await document.text(),/^%PDF/);
  const handled=await(await get('/banque/encaissements?etat=traite')).text();
  assert.match(handled,/Trop-perçu/);
  assert.equal([...handled.matchAll(octopusSalesLink)].length,0);
  assert.equal([...(await(await get(items[1])).text()).matchAll(octopusSalesLink)].length,0);
  assert.match(await(await get('/banque/encaissements')).text(),/Autre Entrée/);
  assert.equal(db.listInvoices().filter(i=>i.status==='payee'&&i.id===id).length,1);
  assert.match(await(await importCsv()).text(),/3 doublon\(s\) ignoré/);
  const {cashflowStore,cashflowPeriod}=require('../src/cashflow');
  const period=cashflowPeriod(today,'trimestre');
  const bankStore=cashflowStore(path.join(dataDir,'app.db'));
  const all=cashflowPeriod(today,'annee');
  assert.equal(bankStore.summary(all).entries,16000);
  assert.equal(await readChart(),beforeChart);
  assert.equal((await post('/solde/effacer',{period:period.from,view:'trimestre',confirm:'1'})).status,409);
  assert.match(await (await get('/a-faire')).text(),/Paiements à rapprocher[\s\S]*aria-label="1 action à traiter"/);
  const ownTransfer=new FormData(); ownTransfer.append('category','virement');
  assert.equal((await fetch(base+items[2]+'/classer',{method:'POST',body:ownTransfer,redirect:'manual'})).status,302);
  assert.doesNotMatch(await (await get('/a-faire')).text(),/Paiements à rapprocher/);
});

test('une note de crédit du trimestre rend visible la limite de la TVA estimée',async()=>{
  const text=await(await get('/tva-estimee')).text();
  assert.match(text,/TVA des notes de crédit émises ce trimestre n’est pas encore intégrée/);
});

test('enregistrer un brouillon revient à la liste filtrée ou au devis d’origine sans valider',async()=>{
  const id=quote();
  const url=await draft(id);
  const target='/factures?statut=brouillon&q=Client+fictif';
  const page=await(await get(target)).text();
  assert.ok(page.includes(url+'?retour='+encodeURIComponent(target)));
  const edit=await(await get(url+'?retour='+encodeURIComponent(target))).text();
  assert.match(edit,/name="retour" value="\/factures\?statut=brouillon&amp;q=Client\+fictif"/);
  assert.equal((await post(url,form({retour:target}))).headers.get('location'),target);
  assert.equal((await post(url,form({depuis_devis:String(id)}))).headers.get('location'),'/devis/'+id);
  assert.match((await post(url,form({depuis_devis:String(id+999)}))).headers.get('location'),/^\/factures\/\d+\?ok=1$/);
  assert.equal(db.getInvoice(Number(url.split('/').at(-1))).status,'brouillon');
});
