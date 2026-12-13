'use strict';

process.env.BATIBOT_VAT_ESTIMATE_ENABLED = '1';

const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alex-http-'));
process.env.DATA_DIR = dataDir;
process.env.INGRESS_MODE = '1';
process.env.APP_PASSWORD = 'test-password';

fs.writeFileSync(path.join(dataDir, 'options.json'), JSON.stringify({
  drive_picker_client: 'banque-test.apps.googleusercontent.com',
  drive_picker_public_key: 'test-key-not-for-production',
  drive_picker_project: '123456789',
}));

const { app } = require('../src/server');
const db = require('../src/db');

let server;
let base;

test.before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.closeDatabase();
});

function formBody(form) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(form)) {
    if (Array.isArray(value)) value.forEach((part) => params.append(key, String(part)));
    else if (value != null) params.append(key, String(value));
  }
  return params;
}

async function request(method, urlPath, form) {
  const response = await fetch(`${base}${urlPath}`, {
    method,
    redirect: 'manual',
    headers: form ? { 'content-type': 'application/x-www-form-urlencoded' } : undefined,
    body: form ? formBody(form) : undefined,
  });
  return {
    status: response.status,
    location: response.headers.get('location') || '',
    text: await response.text(),
  };
}

test('Banque : le serveur transmet la configuration du bouton Drive pour le CSV', async () => {
  const page = await request('GET', '/banque');
  assert.equal(page.status, 200);
  assert.match(page.text, /data-drive-pick data-client="banque-test\.apps\.googleusercontent\.com"/);
  assert.match(page.text, /data-max="1048576" data-format="csv"/);
  assert.match(page.text, /name="statements"[^>]+multiple/);
  const clients = await request('GET', '/clients');
  assert.equal(clients.status, 200);
  assert.doesNotMatch(clients.text, /banque-test\.apps\.googleusercontent\.com/);
});

test('fiche client : nouveau et édition répondent 200', async () => {
  const created = await request('GET', '/clients/nouveau');
  assert.equal(created.status, 200);
  assert.match(created.text, /Nouveau client/);
  assert.match(created.text, /name="name"/);
  assert.match(created.text, /name="billing_address" data-address-suggestions/);
  assert.doesNotMatch(created.text, /name="jobsite_address"/);
  assert.match(created.text, /name="billing_address_point"/);
  assert.match(created.text, /address\.js\?v=1\.8\.4/);

  const posted = await request('POST', '/clients', {
    name: 'Sophie Lambert',
    email: 'sophie.lambert@example.com',
    phone: '+32 470 11 22 33',
    billing_address: 'Avenue des Cerisiers 18',
    jobsite_address: 'Rue du Bourdon 7',
  });
  assert.equal(posted.status, 302);
  assert.equal(posted.location, '/clients');

  const id = db.listClients()[0].id;
  const edit = await request('GET', `/clients/${id}`);
  assert.equal(edit.status, 200);
  assert.match(edit.text, /Sophie Lambert/);
  assert.match(edit.text, /Enregistrer/);
});

test('envoi SMTP : un échec laisse le statut, un succès le passe à envoyé', async () => {
  const mailer = require('../src/mail');
  const now = new Date().toISOString();
  const clientId = db.createClient({
    name: 'Sophie Lambert',
    email: 'sophie.lambert@example.com',
    phone: '',
    vat_number: '',
    billing_address: 'Rue 1',
    jobsite_address: 'Rue 1',
  });
  const quoteId = db.insertQuote({
    number: db.nextNumber(2026),
    date: '2026-12-03',
    validity_days: 30,
    reference: '',
    responsable: 'Alexandre Gafanhao',
    client_id: clientId,
    client_name: 'Sophie Lambert',
    client_vat: '',
    client_email: 'sophie.lambert@example.com',
    client_phone: '',
    client_billing_address: 'Rue 1',
    jobsite_address: 'Rue 1',
    default_vat_rate: 21,
    payment_conditions: 'Acompte',
    remarks: '',
    status: 'brouillon',
    created_at: now,
    updated_at: now,
  });
  db.replaceLines(quoteId, [{
    line_type: 'poste',
    description: 'Peinture',
    quantity_milli: 1000,
    unit: 'u',
    unit_price_cents: 1500,
    vat_rate: 6,
  }]);
  const form = {
    to: 'sophie.lambert@example.com',
    cc: '',
    subject: 'Devis N° test',
    message: 'Bonjour',
  };

  const missing = await request('POST', `/devis/${quoteId}/envoyer`, form);
  assert.equal(missing.status, 400);
  assert.match(missing.text, /réglages/i);
  assert.equal(db.getQuote(quoteId).status, 'brouillon');
  assert.equal(db.getQuote(quoteId).sent_at, '');

  const invalid = await request('POST', `/devis/${quoteId}/envoyer`, { ...form, to: 'pas-un-email' });
  assert.equal(invalid.status, 400);
  assert.match(invalid.text, /pas-un-email/);
  assert.equal(db.getQuote(quoteId).status, 'brouillon');

  const current = db.getSettings();
  db.updateSettings({
    ...current,
    smtp_user: 'alexfinitions@gmail.com',
    smtp_from_name: 'Alex Finitions',
    smtp_password: 'faux-mot-de-passe',
  });
  mailer.setTransportFactory(() => ({
    sendMail: async () => {
      const error = new Error('Invalid login');
      error.code = 'EAUTH';
      error.responseCode = 535;
      throw error;
    },
  }));
  const refused = await request('POST', `/devis/${quoteId}/envoyer`, form);
  assert.equal(refused.status, 400);
  assert.match(refused.text, /Gmail refusé/);
  assert.equal(db.getQuote(quoteId).status, 'brouillon');
  assert.equal(db.getQuote(quoteId).sent_at, '');

  const sentMessages = [];
  mailer.setTransportFactory(() => ({
    sendMail: async (message) => {
      sentMessages.push(message);
    },
  }));
  const formPage = await request('GET', `/devis/${quoteId}/envoyer`);
  assert.equal(formPage.status, 200);
  assert.match(formPage.text, /Une copie sera envoyée à alexfinitions@gmail.com/);

  const sent = await request('POST', `/devis/${quoteId}/envoyer`, form);
  assert.equal(sent.status, 302);
  assert.match(decodeURIComponent(sent.location), /envoye=sophie.lambert@example.com/);
  const saved = db.getQuote(quoteId);
  assert.equal(saved.status, 'envoye');
  assert.ok(saved.sent_at);
  assert.equal(saved.sent_to, 'sophie.lambert@example.com');
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].to, 'sophie.lambert@example.com');
  assert.equal(sentMessages[0].bcc, 'alexfinitions@gmail.com');
  assert.equal(sentMessages[0].attachments.length, 1);

  sentMessages.length = 0;
  const toSelf = await request('POST', `/devis/${quoteId}/envoyer`, {
    ...form,
    to: 'AlexFinitions@gmail.com',
  });
  assert.equal(toSelf.status, 302);
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].bcc, undefined);

  sentMessages.length = 0;
  const testMail = await request('POST', '/reglages/email', {
    action: 'test',
    smtp_user: 'alexfinitions@gmail.com',
    smtp_from_name: 'Alex Finitions',
    smtp_password: '',
  });
  assert.equal(testMail.status, 302);
  assert.match(testMail.location, /ok=test/);
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].to, 'alexfinitions@gmail.com');
  assert.equal(sentMessages[0].subject, 'Test — Alex Finitions');
  assert.equal(sentMessages[0].bcc, undefined);

  const settingsPage = await request('GET', '/reglages/email');
  assert.equal(settingsPage.status, 200);
  assert.doesNotMatch(settingsPage.text, /faux-mot-de-passe/);
  assert.match(settingsPage.text, /défini/);
  mailer.resetTransportFactory();
});

test('accueil : devis à envoyer, total envoyé et taux sur 90 jours', async () => {
  const { addDays, formatMoney, formatTodayLabel, summarize, todayISO } = require('../src/format');
  const today = todayISO();
  const line = {
    line_type: 'poste',
    description: 'Peinture',
    quantity_milli: 1000,
    unit: 'u',
    unit_price_cents: 1500,
    vat_rate: 21,
  };
  const oneTvac = summarize([line]).tvac;

  function tally() {
    const from = addDays(today, -90);
    let toSend = 0;
    let drafts = 0;
    let sentTvac = 0;
    let recentSent = 0;
    let recentAccepted = 0;
    let recentRefused = 0;
    for (const quote of db.listQuotes(null)) {
      const tvac = summarize(db.getLines(quote.id)).tvac;
      if (quote.status === 'a_envoyer') toSend += 1;
      else if (quote.status === 'brouillon') drafts += 1;
      else if (quote.status === 'envoye') sentTvac += tvac;
      if (quote.date >= from && quote.date <= today) {
        if (quote.status === 'envoye') recentSent += 1;
        else if (quote.status === 'accepte') recentAccepted += 1;
        else if (quote.status === 'refuse') recentRefused += 1;
      }
    }
    const recent = recentSent + recentAccepted + recentRefused;
    const acceptedPercent = recent === 0 ? 0 : Math.round((recentAccepted * 100) / recent);
    return { toSend, drafts, sentTvac, recent, acceptedPercent };
  }

  const before = tally();
  const clientId = db.createClient({
    name: 'Client Accueil',
    email: 'accueil@example.com',
    phone: '',
    vat_number: '',
    billing_address: 'Rue 1',
    jobsite_address: 'Rue 1',
  });
  const now = new Date().toISOString();
  function insert(status, date) {
    const id = db.insertQuote({
      number: db.nextNumber(2026),
      date,
      validity_days: 30,
      reference: '',
      responsable: 'Alexandre Gafanhao',
      client_id: clientId,
      client_name: 'Client Accueil',
      client_vat: '',
      client_email: '',
      client_phone: '',
      client_billing_address: 'Rue 1',
      jobsite_address: 'Rue 1',
      default_vat_rate: 21,
      payment_conditions: '',
      remarks: '',
      status,
      created_at: now,
      updated_at: now,
    });
    db.replaceLines(id, [line]);
    return db.getQuote(id);
  }

  const toSendA = insert('a_envoyer', today);
  const toSendB = insert('a_envoyer', today);
  insert('brouillon', today);
  insert('envoye', today);
  insert('envoye', addDays(today, -120));
  insert('accepte', today);
  const refused = insert('refuse', today);
  insert('accepte', addDays(today, -90));
  insert('refuse', addDays(today, -91));

  const after = tally();
  assert.equal(after.toSend - before.toSend, 2);
  assert.equal(after.drafts - before.drafts, 1);
  assert.equal(after.sentTvac - before.sentTvac, oneTvac * 2);
  assert.equal(after.recent - before.recent, 4);

  const page = await request('GET', '/');
  assert.equal(page.status, 200);
  assert.match(page.text, /Batibot/);
  assert.match(page.text, new RegExp(formatTodayLabel().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(page.text, /href="\/devis\?statut=a_envoyer"/);
  assert.match(page.text, /href="\/devis\?statut=envoye"/);

  function textOf(className) {
    const match = new RegExp(`class="${className}">([^<]*)`).exec(page.text);
    assert.ok(match, className);
    return match[1].trim();
  }
  assert.equal(textOf('today-value'), String(after.toSend));
  assert.equal(textOf('today-sub'), `${after.drafts} ${after.drafts === 1 ? 'brouillon' : 'brouillons'}`);
  assert.equal(textOf('today-money'), formatMoney(after.sentTvac));
  assert.equal(textOf('today-rate'), `${after.recent} devis · ${after.acceptedPercent} % acceptés sur 90 jours`);

  const filtered = await request('GET', '/devis?statut=a_envoyer');
  assert.equal(filtered.status, 200);
  assert.match(filtered.text, /class="record"/);
  assert.match(filtered.text, new RegExp(toSendA.number));
  assert.match(filtered.text, new RegExp(toSendB.number));
  assert.doesNotMatch(filtered.text, new RegExp(refused.number));
});

test('nouveau client depuis un devis revient avec ce client', async () => {
  const anchorId = db.createClient({
    name: 'Client Déjà là',
    email: 'deja@example.com',
    phone: '',
    vat_number: '',
    billing_address: 'Rue 1',
    jobsite_address: 'Rue 1',
  });
  const form = await request('GET', '/devis/nouveau');
  assert.equal(form.status, 200);
  assert.match(form.text, /<option value="">— Choisir —<\/option>\s*<option value="nouveau">\+ Nouveau client<\/option>/);
  assert.match(form.text, /data-nouveau="\/clients\/nouveau\?retour=%2Fdevis%2Fnouveau"/);

  const external = await request('POST', '/clients', {
    name: 'Retour externe',
    retour: 'https://evil.example/phish',
  });
  assert.equal(external.status, 302);
  assert.equal(external.location, '/clients');

  const slashed = await request('POST', '/clients', {
    name: 'Retour protocole',
    retour: '//evil.example',
  });
  assert.equal(slashed.status, 302);
  assert.equal(slashed.location, '/clients');

  const created = await request('POST', '/clients', {
    name: 'Client Retour',
    email: 'retour@example.com',
    phone: '0470112233',
    billing_address: 'Rue Neuve 4',
    retour: '/devis/nouveau',
  });
  assert.equal(created.status, 302);
  assert.match(created.location, /^\/devis\/nouveau\?client=\d+$/);
  const newId = created.location.slice(created.location.indexOf('client=') + 7);
  const back = await request('GET', created.location);
  assert.equal(back.status, 200);
  assert.match(back.text, new RegExp(`<option value="${newId}"[^>]*selected`));
  assert.match(back.text, /id="jobsite-default-value">Rue Neuve 4/);

  const now = new Date().toISOString();
  const quoteId = db.insertQuote({
    number: db.nextNumber(2026),
    date: '2026-12-03',
    validity_days: 30,
    reference: '',
    responsable: 'Alexandre Gafanhao',
    client_id: anchorId,
    client_name: 'Client Déjà là',
    client_vat: '',
    client_email: '',
    client_phone: '',
    client_billing_address: 'Rue 1',
    jobsite_address: 'Rue 1',
    default_vat_rate: 21,
    payment_conditions: '',
    remarks: '',
    status: 'brouillon',
    created_at: now,
    updated_at: now,
  });
  const edited = await request('GET', `/devis/${quoteId}`);
  assert.match(edited.text, new RegExp(`data-nouveau="/clients/nouveau\\?retour=%2Fdevis%2F${quoteId}"`));

  const attached = await request('POST', '/clients', {
    name: 'Client du devis',
    email: 'devis@example.com',
    jobsite_address: 'Toit',
    retour: `/devis/${quoteId}`,
  });
  assert.equal(attached.status, 302);
  assert.equal(attached.location, `/devis/${quoteId}`);
  const saved = db.getQuote(quoteId);
  assert.equal(saved.client_name, 'Client du devis');
  const page = await request('GET', `/devis/${quoteId}`);
  assert.match(page.text, new RegExp(`<option value="${saved.client_id}"[^>]*selected`));
});

test('lignes vides ignorées et TVA du client', async () => {
  const clientId = db.createClient({
    name: 'Client TVA 6',
    email: 'tva6@example.com',
    phone: '',
    vat_number: '',
    billing_address: '',
    jobsite_address: 'Rue du TVA',
    default_vat_rate: 6,
  });
  assert.equal(db.getClient(clientId).default_vat_rate, 6);

  const fresh = await request('GET', `/devis/nouveau?client=${clientId}`);
  assert.equal(fresh.status, 200);
  assert.match(fresh.text, /id="default_vat_rate"[\s\S]*?<option value="6" selected>/);
  assert.match(fresh.text, /data-vat="6"/);
  assert.match(fresh.text, /<option value="forfait" selected>/);
  assert.match(fresh.text, /name="line_vat"[\s\S]*?<option value="6" selected>/);

  const posted = await request('POST', '/devis', {
    client_id: String(clientId),
    date: '2026-12-03',
    validity_days: '30',
    status: 'brouillon',
    default_vat_rate: '6',
    responsable: 'Alexandre Gafanhao',
    reference: '',
    jobsite_address: 'Rue du TVA',
    payment_conditions: 'Acompte',
    remarks: '',
    line_type: ['poste', 'poste', 'titre', 'poste'],
    line_description: ['Peinture', '', '', ''],
    line_qty: ['2', '1', '', '1'],
    line_unit: ['m²', 'forfait', '', 'forfait'],
    line_price: ['15,50', '', '', '0,00'],
    line_vat: ['6', '21', '21', '6'],
  });
  assert.equal(posted.status, 302, posted.text);
  const quoteId = Number(posted.location.match(/\/devis\/(\d+)/)[1]);
  const lines = db.getLines(quoteId);
  assert.deepEqual(lines.map((line) => line.description), ['Peinture', '']);
  assert.equal(lines[0].unit_price_cents, 1550);
  assert.equal(lines[0].quantity_milli, 2000);
  assert.equal(lines[1].unit_price_cents, 0);
  assert.equal(lines.filter((line) => line.line_type === 'titre').length, 0);
  assert.equal(db.getQuote(quoteId).default_vat_rate, 6);
});

test('devis desktop : options conservées et chiffrées hors total, y compris après duplication', async () => {
  const clientId = db.listClients()[0].id;
  const form = {
    action: 'visualisation',
    client_id: clientId,
    date: '2026-12-04',
    validity_days: 30,
    reference: 'Option chape',
    default_vat_rate: 21,
    line_type: ['poste', 'texte', 'poste', 'poste'],
    line_description: ['Peinture', 'Protection incluse', 'Chape', 'Dépose en option'],
    line_qty: ['1', '', '2', '1'],
    line_unit: ['forfait', '', 'm²', 'u'],
    line_price: ['100', '', '50', '30'],
    line_vat: ['6', '21', '21', '6'],
    line_optional: ['0', '1', '1', '1'],
  };
  const saved = await request('POST', '/devis', form);
  assert.equal(saved.status, 302);
  assert.match(saved.location, /^\/devis\/\d+\/apercu$/);
  const route = saved.location.replace('/apercu', '');
  const quoteId = Number(route.split('/').pop());
  assert.deepEqual(db.getLines(quoteId).map((line) => line.is_optional), [0, 0, 1, 1]);

  const preview = await request('GET', saved.location);
  assert.equal(preview.status, 200);
  assert.match(preview.text, /Total du devis : 106,00\s+€ TVAC/);
  assert.match(preview.text, /Options \(hors total\) : 152,80\s+€ TVAC/);
  const editor = await request('GET', route);
  assert.equal(editor.status, 200);
  assert.match(editor.text, /Option · hors total/);
  assert.match(editor.text, /id="sum-tvac">106,00\s+€/);
  assert.match(editor.text, /id="sum-acompte">31,80\s+€/);
  const pdf = await fetch(base + route + '/pdf');
  assert.match(pdf.headers.get('content-type'), /application\/pdf/);
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');

  const copy = await request('POST', route + '/dupliquer');
  assert.equal(copy.status, 302);
  const copyId = Number(copy.location.match(/\d+/)[0]);
  assert.deepEqual(db.getLines(copyId).map((line) => line.is_optional), [0, 0, 1, 1]);

  // Le client accepte la chape, mais pas la dépose optionnelle.
  const reread = await request('POST', route, {
    ...form, action: 'save', status: 'accepte', line_optional: ['0', '0', '0', '1'],
  });
  assert.equal(reread.status, 302);
  const billed = await request('POST', route + '/facturer');
  assert.equal(billed.status, 302);
  const invoiceId = Number(billed.location.split('/').pop());
  assert.deepEqual(db.getInvoiceLines(invoiceId).map((line) => line.description), ['Peinture', 'Protection incluse', 'Chape']);
  assert.match((await request('GET', billed.location)).text, /id="sum-tvac">227,00\s+€/);
  assert.doesNotMatch((await request('GET', billed.location)).text, /data-toggle-option/);
});

test('migration des options : un ancien devis reste intégralement inclus', () => {
  const conn = db.openDatabase(dataDir);
  const quote = db.listQuotes().find((quote) => db.getLines(quote.id).length > 0);
  const before = db.getLines(quote.id).map(({ is_optional, ...line }) => line);
  assert.ok(before.length);
  // On restaure dans une base à part un seul devis, sans la colonne de v1.7.
  const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'batibot-options-legacy-'));
  conn.exec("VACUUM INTO '" + path.join(legacyDir, 'app.db').replace(/'/g, "''") + "'");
  const { DatabaseSync } = require('node:sqlite');
  const legacy = new DatabaseSync(path.join(legacyDir, 'app.db'));
  legacy.exec('ALTER TABLE quote_lines DROP COLUMN is_optional');
  legacy.close();
  db.closeDatabase();
  try {
    db.openDatabase(legacyDir);
    assert.deepEqual(db.getLines(quote.id), before.map((line) => ({ ...line, is_optional: 0 })));
  } finally {
    db.closeDatabase();
    db.openDatabase(dataDir);
    fs.rmSync(legacyDir, { recursive: true, force: true });
  }
});

test('répertoire mobile : recherche par commune/TVA et type déduit ou choisi', async () => {
  const company = db.createClient({
    name: 'Électricité Démo', vat_number: 'BE 0123.456.789',
    billing_address: 'Rue Exemple 1\n1420 Braine-l’Alleud',
  });
  const noVatCompany = db.createClient({ name: 'Atelier sans TVA', client_type: 'entreprise' });
  let response = await request('GET', '/clients?type=entreprise&q=electricite%20braine');
  assert.equal(response.status, 200);
  assert.match(response.text, /client-initials[^>]*>ÉD/);
  assert.match(response.text, /Entreprise · Braine-l’Alleud/);
  assert.doesNotMatch(response.text, /Atelier sans TVA/);
  response = await request('GET', '/clients?type=entreprise&q=BE0123456789');
  assert.match(response.text, /Électricité Démo/);
  response = await request('GET', '/clients?type=entreprise&q=atelier');
  assert.match(response.text, /Atelier sans TVA/);

  await request('POST', '/clients/' + noVatCompany, { name: 'Atelier sans TVA' });
  assert.equal(db.getClient(noVatCompany).client_type, 'entreprise', 'une ancienne fiche ne perd pas le type choisi');
  await request('POST', '/clients/' + company, { name: 'Électricité Démo', vat_number: 'BE 0123.456.789', client_type: 'contact' });
  response = await request('GET', '/clients?type=contact&q=electricite');
  assert.match(response.text, /Électricité Démo/);
  response = await request('GET', '/clients?type=entreprise&q=electricite');
  assert.match(response.text, /Aucun client ne correspond/);
});

test('menu mobile : raccourcis vers les écrans existants et groupe À encaisser', async () => {
  const response = await request('GET', '/menu');
  assert.equal(response.status, 200);
  assert.match(response.text, /id="mobile-menu-search"/);
  assert.match(response.text, /Documents et argent/);
  assert.match(response.text, /href="\/factures\?statut=validee" data-menu-link/);
  assert.match(response.text, /Ma bibliothèque/);
  assert.match(response.text, /mobile-menu-icon-compte/);
  assert.doesNotMatch(response.text, /Toutes les commandes/);
  const bar=response.text.match(/<nav class="tabbar"[\s\S]*?<\/nav>/)?.[0];
  assert.ok(bar);
  assert.match(bar, />\s*Accueil[\s\S]*?>\s*Devis[\s\S]*?id="tab-create"[\s\S]*?>\s*Factures[\s\S]*?href="\/menu" class="on"\s+aria-current="page"/);
  assert.match(response.text, /<dialog id="quick-create"/);
  assert.doesNotMatch(response.text, /class="menu-logout"/);
  const css=(await request('GET','/style.css')).text;
  assert.match(css, /body\.has-nav main \{ padding-bottom: 120px; \}/);
  assert.doesNotMatch(css, /\.batibot-menu[^{}]*\.tabbar[^{}]*\{[^{}]*display:\s*none/);
  assert.doesNotMatch(css, /\.batibot-menu[^{}]*main\s*\{[^{}]*padding-bottom:/);
  assert.match(css, /\.batibot-menu \.mobile-menu-group > a \{ min-height: 44px; \}/);
  assert.match(css, /\.batibot-menu \.menu-logout button \{ min-height: 44px; scroll-margin-bottom: calc\(92px/);

});

test('profil mobile : photo indépendante du logo et retour possible aux initiales', async () => {
  const page = await request('GET', '/');
  assert.match(page.text, /class="mobile-home-avatar"/);
  assert.match(page.text, /class="page-blueprint"/);
  assert.doesNotMatch(page.text, /src="\/photo-profil"/);
  const oldLogo = await (await fetch(base + '/logo')).arrayBuffer();
  const invalid = new FormData();
  invalid.append('profile_photo', new Blob(['not a PNG'], { type: 'image/png' }), 'fake.png');
  assert.equal((await fetch(base + '/reglages/photo-profil', { method: 'POST', body: invalid, redirect: 'manual' })).status, 400);
  const avatar = fs.readFileSync(path.join(__dirname, '../public/icon-192.png'));
  const form = new FormData();
  form.append('profile_photo', new Blob([avatar], { type: 'image/png' }), 'profil.png');
  const saved = await fetch(base + '/reglages/photo-profil', { method: 'POST', body: form, redirect: 'manual' });
  assert.equal(saved.status, 302);
  const image = await fetch(base + '/photo-profil');
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), avatar);
  assert.match((await request('GET', '/')).text, /src="\/photo-profil"/);
  assert.match((await request('GET', '/menu')).text, /src="\/photo-profil"/);
  assert.deepEqual(await (await fetch(base + '/logo')).arrayBuffer(), oldLogo);
  assert.equal((await request('POST', '/reglages/photo-profil/retirer')).status, 302);
  assert.equal((await request('GET', '/photo-profil')).status, 404);
});

test('menu devis : Effacer avec confirmation, sans effacer un devis lié', async () => {
  const name = 'Test menu effacer';
  const client = db.createClient({ name, jobsite_address: 'Rue Exemple' });
  function quote(status) {
    return db.insertQuote({ number: db.nextNumber(2028), date: '2028-01-03', validity_days: 30,
      client_name: name, client_id: client, default_vat_rate: 21, status,
      created_at: '2028-01-03T08:00:00Z', updated_at: '2028-01-03T08:00:00Z' });
  }
  const free = quote('brouillon');
  const billed = quote('accepte');
  for (const suffix of ['', '?vue=infos', '?vue=totals', '?vue=preview', '/apercu']) {
    const page = await request('GET', '/devis/' + free + suffix);
    assert.equal(page.status, 200);
    assert.ok(!page.text.includes('/devis/' + free + '/supprimer'));
    assert.doesNotMatch(page.text, /Supprimer le devis/);
  }
  assert.ok(db.createInvoiceFromQuote(billed, '2028-01-03', '2028-01-18').id);
  const onSite = quote('brouillon');
  const chantierId = db.chantiers().create({ client, quote: onSite, name, address: 'Rue Exemple', zone: 'Test blocage effacer' });
  const list = await request('GET', '/devis?q=' + encodeURIComponent(name));
  assert.equal(list.status, 200);
  assert.match(list.text, new RegExp('/devis/' + free + '/supprimer" onsubmit="return confirm'));
  assert.equal((list.text.match(/>Effacer<\/button>/g) ?? []).length, 6);
  assert.ok(!list.text.includes('/devis/' + billed + '/supprimer"'));
  assert.ok(!list.text.includes('/devis/' + onSite + '/supprimer"'));
  assert.match(list.text, /Lié à une facture/);
  assert.match(list.text, /Lié à un chantier/);
  const chantierLinks = [...list.text.matchAll(/href="([^"]+)">Voir le chantier<\/a>/g)].map(m => m[1]);
  assert.deepEqual(chantierLinks, ['/chantiers/' + chantierId, '/chantiers/' + chantierId]);
  const chantierPage = await request('GET', chantierLinks[0]);
  assert.equal(chantierPage.status, 200);
  assert.match(chantierPage.text, /Test menu effacer/);
  assert.ok(chantierPage.text.includes('class="mobile-screen-back" aria-label="Retour" href="/chantiers"'));
  assert.ok(!chantierPage.text.includes('class="btn secondary" href="/chantiers">Chantiers</a>'));
  assert.match(chantierPage.text, /Fiche client/);
  assert.equal((await request('POST', '/devis/' + billed + '/supprimer')).status, 409);
  assert.equal((await request('POST', '/devis/' + onSite + '/supprimer')).status, 409);
  assert.equal((await request('POST', '/devis/' + free + '/supprimer')).status, 302);
  assert.equal(db.getQuote(free), null);
  assert.ok(db.getQuote(billed));
  assert.ok(db.getQuote(onSite));
});

test('nouveau devis : pas de sélecteur de statut et toujours un brouillon au premier enregistrement', async () => {
  const client = db.createClient({ name: 'Test statut automatique', default_vat_rate: 21 });
  const start = await request('GET', '/devis/nouveau?client=' + client);
  assert.equal(start.status, 200);
  assert.doesNotMatch(start.text, /<select name="status">/);
  const fields = { action: 'save', date: '2026-12-01', validity_days: 30, client_id: client, default_vat_rate: 21 };
  for (const supplied of [{}, { status: 'accepte' }, { status: 'refuse', action: 'visualisation' }]) {
    const created = await request('POST', '/devis', { ...fields, ...supplied });
    assert.equal(created.status, 302);
    const route = /^\/devis\/\d+/.exec(created.location)[0];
    const id = Number(route.split('/').pop());
    assert.equal(db.getQuote(id).status, 'brouillon');
    const edit = await request('GET', route);
    assert.match(edit.text, /<select name="status">/);
    const change = await request('POST', route, { ...fields, status: 'envoye' });
    assert.equal(change.status, 302);
    assert.equal(db.getQuote(id).status, 'envoye');
    assert.equal((await request('POST', route, fields)).status, 302);
    assert.equal(db.getQuote(id).status, 'envoye');
  }
});

test('flèche mobile : retour à la section, au devis ou au chantier selon l’écran', async () => {
  const cases = [
    ['/clients', '/menu'],
    ['/clients/nouveau', '/clients'],
    ['/clients/nouveau?retour=/devis/nouveau', '/devis/nouveau'],
    ['/clients/nouveau?retour=//exemple.invalid', '/clients'],
    ['/devis', '/'],
    ['/devis/nouveau', '/devis'],
    ['/factures', '/menu'],
    ['/chantiers', '/menu'],
    ['/reglages', '/menu'],
  ];
  for (const [route, destination] of cases) {
    const response = await request('GET', route);
    assert.equal(response.status, 200);
    assert.ok(response.text.includes('class="mobile-screen-back" aria-label="Retour" href="' + destination + '"'), route);
  }
  const client = db.createClient({ name: 'Test flèche retour', billing_address: 'Rue Test' });
  const result = await request('POST', '/devis', { date: '2026-12-01', validity_days: 30, client_id: client, default_vat_rate: 21 });
  assert.equal(result.status, 302);
  const parent = result.location.split('?')[0];
  const preview = await request('GET', parent + '/apercu');
  assert.ok(preview.text.includes('class="mobile-screen-back" aria-label="Retour" href="' + parent + '"'));
  assert.doesNotMatch((await request('GET', '/')).text, /mobile-screen-back/);
});

test('grand plus mobile : panneau Créer et raccourcis opérationnels', async () => {
  const r = await request('GET', '/');
  assert.equal(r.status, 200);
  assert.match(r.text, /id="tab-create"[^>]+aria-label="Créer"/);
  assert.match(r.text, /<dialog id="quick-create"[^>]+aria-labelledby="quick-create-title"/);
  const panel = r.text.split('<dialog id="quick-create"')[1].split('</dialog>')[0];
  for (const [href, label] of [
    ['/chantiers/nouveau', 'Nouveau chantier'], ['/clients/nouveau', 'Nouveau client'],
    ['/devis/nouveau', 'Nouveau devis'], ['/devis?statut=accepte', 'Facturer un devis'],
    ['/articles/nouveau', 'Nouvel article'],
  ]) {
    assert.ok(panel.includes('href="' + href + '"'));
    assert.ok(panel.includes(label));
    assert.equal((await request('GET', href)).status, 200);
  }
  assert.doesNotMatch(panel, /Avenant|Commande/);
});

test('prix unitaire : zéro de présentation et saisie en euros sans créer de ligne vide', async () => {
  const client = db.createClient({ name: 'Test prix en euros' });
  const form = await request('GET', '/devis/nouveau?client=' + client);
  assert.match(form.text, /name="line_price" class="price" inputmode="decimal" placeholder="0,00 €"/);
  const saved = await request('POST', '/devis', {
    date: '2026-12-01', validity_days: 30, client_id: client, default_vat_rate: 21,
    line_type: ['poste','poste'], line_description: ['Peinture',''],
    line_qty: ['1','1'], line_price: ['1,00 €',''], line_unit: ['u','u'], line_vat: ['21','21'],
  });
  assert.equal(saved.status, 302);
  const id = Number(/\/devis\/(\d+)/.exec(saved.location)[1]);
  assert.equal(db.getLines(id).length, 1);
  assert.equal(db.getLines(id)[0].unit_price_cents, 100);
});

test('visualisation mobile : PDF et moteur servis par le même chemin Home Assistant', async () => {
  const quote = db.listQuotes()[0];
  const prefix = '/api/hassio_ingress/batibot_essai123456';
  const engine = prefix + '/apercu-pdf/' + require('pdfjs-dist/package.json').version;
  const get = (url) => fetch(base + url, { headers: { 'x-ingress-path': prefix } });
  const result = await get(prefix + '/devis/' + quote.id + '/apercu');
  assert.equal(result.status, 200);
  const html = await result.text();
  assert.ok(html.includes('data-pdf="' + prefix + '/devis/' + quote.id + '/pdf"'));
  assert.ok(html.includes('data-engine="' + engine + '"'));
  assert.ok(html.includes('src="' + prefix + '/quote-preview.js?v=1.8.6"'));
  assert.match(html, /data-pdf-canvas/);
  assert.match(html, /Ouvrir le PDF en plein écran/);
  for (const asset of ['/pdf.min.mjs', '/pdf.worker.min.mjs', '/fonts/LiberationSans-Regular.ttf']) {
    const response = await get(engine + asset);
    assert.equal(response.status, 200);
    if (asset.endsWith('.mjs')) assert.match(response.headers.get('content-type'), /javascript/);
    await response.arrayBuffer();
  }
  assert.equal((await get(engine + '/pdf.sandbox.min.mjs')).status, 404);
});

test('Visualisation est un onglet du devis et rend les modifications sans enregistrer', async () => {
  const quote = db.listQuotes().find(q => q.client_id && db.getClient(q.client_id));
  assert.ok(quote);
  const route = '/devis/' + quote.id;
  const editor = await request('GET', route);
  assert.match(editor.text, /data-quote-step="preview"/);
  assert.match(editor.text, /id="devis-preview"[^>]+hidden/);
  assert.ok(editor.text.includes('data-pdf-post="' + route + '/previsualisation"'));
  assert.doesNotMatch(editor.text, /Retour au devis/);

  const before = db.getQuote(quote.id);
  const originalLines = db.getLines(quote.id);
  const count = db.listQuotes().length;
  const form = {
    client_id: quote.client_id, date: quote.date, validity_days: 30, default_vat_rate: 21,
    reference: 'Aperçu sans écriture', line_type: 'poste', line_description: 'Ligne non enregistrée',
    line_qty: '2', line_unit: 'm²', line_vat: '21', line_price: '16,50',
  };
  for (const root of [route, '/devis']) {
    const response = await fetch(base + root + '/previsualisation', { method: 'POST', body: formBody(form) });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(response.headers.get('content-type'), /application\/pdf/);
    const pdf = Buffer.from(await response.arrayBuffer());
    assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
  }
  const bad = await request('POST', route + '/previsualisation', { ...form, line_price: 'abc' });
  assert.equal(bad.status, 400);
  assert.match(bad.text, /prix invalide/);
  assert.deepEqual(db.getQuote(quote.id), before);
  assert.deepEqual(db.getLines(quote.id), originalLines);
  assert.equal(db.listQuotes().length, count);
});

test('actualisation tactile : pages de consultation uniquement, y compris via Ingress', async () => {
  const script = /\/mobile-refresh\.js\?v=1\.8\.14/;
  for (const route of ['/', '/menu', '/clients', '/devis', '/factures', '/chantiers', '/articles']) {
    const screen = await request('GET', route);
    assert.equal(screen.status, 200);
    assert.match(screen.text, script);
  }
  for (const route of ['/devis/nouveau', '/clients/nouveau', '/articles/nouveau', '/chantiers/nouveau', '/reglages']) {
    const screen = await request('GET', route);
    assert.equal(screen.status, 200);
    assert.doesNotMatch(screen.text, script);
  }
  const prefix = '/api/hassio_ingress/batibot_refresh1234';
  const page = await fetch(base + prefix + '/devis?statut=brouillon', { headers: { 'x-ingress-path': prefix } });
  assert.equal(page.status, 200);
  assert.match(await page.text(), new RegExp(prefix + '/mobile-refresh\\.js'));
  const asset = await fetch(base + prefix + '/mobile-refresh.js?v=1.8.14', { headers: { 'x-ingress-path': prefix } });
  assert.equal(asset.status, 200);
  assert.match(await asset.text(), /window\.location\.reload\(\)/);
});

test('accueil mobile : le graphique sans CSV distingue l’absence de données', async () => {
  const page = await request('GET', '/');
  assert.equal(page.status, 200);
  const chart = page.text.match(/<div class="cash-history" aria-labelledby="cash-history-mobile">[\s\S]*?<\/section>/)[0];
  assert.match(chart, /Aucun mouvement importé/);
  assert.doesNotMatch(chart, /--cash-height|--cash-width|Selon les mouvements importés/);
  assert.match(chart, />Trésorerie<\/h3>\s*<fieldset/);
  assert.doesNotMatch(chart, /Graphique des entrées et sorties|Variation du mois|<details>/);
  assert.equal([...chart.matchAll(/data-cash-select="/g)].length, 4);
  assert.equal([...chart.split('data-cash-panel="6"')[1].split('data-cash-panel="year"')[0].matchAll(/data-month="/g)].length, 6);
});

test('accueil mobile : raccourcis, facture payée sans CSV et onglet Factures via Ingress', async () => {
  const { addDays, formatMoney, summarize, todayISO } = require('../src/format');
  const today = todayISO();
  const recent = addDays(today, -1);
  const old = addDays(today, -180);
  const client = db.listClients()[0];
  const quote = db.insertQuote({
    number: db.nextNumber(Number(old.slice(0, 4))), date: old, validity_days: 30,
    reference: '', responsable: '', client_id: client.id, client_name: client.name,
    client_vat: '', client_email: '', client_phone: '', client_billing_address: '',
    jobsite_address: '', default_vat_rate: 6, payment_conditions: '', remarks: '', status: 'accepte',
    created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  });
  db.replaceLines(quote, [{ line_type: 'poste', description: 'Travaux', quantity_milli: 1000, unit: 'u', unit_price_cents: 54321, vat_rate: 6 }]);
  const { id } = db.createInvoiceFromQuote(quote, old, addDays(old, 15));
  const invoice = db.getInvoice(id);
  const lines = db.getInvoiceLines(id);
  assert.ok(db.saveInvoice(id, invoice, lines, { company: {}, logo: null, notice: '' }));
  const prefix = '/api/hassio_ingress/batibot_accueil1234';
  const get = async (path) => {
    const response = await fetch(base + prefix + path, { headers: { 'x-ingress-path': prefix } });
    assert.equal(response.status, 200);
    return response.text();
  };
  const nav = (html) => html.match(/<nav class="tabbar"[\s\S]*?<\/nav>/)[0];
  let page = await get('/');
  assert.match(page, /mobile-home-shortcuts[\s\S]*?\/batibot_accueil1234\/clients[\s\S]*?\/batibot_accueil1234\/chantiers[\s\S]*?statut=retard[\s\S]*?Devis à envoyer/);
  assert.match(nav(page), /\/batibot_accueil1234\/factures/);
  assert.doesNotMatch(nav(page), /\/clients/);
  const chart = (html) => html.match(/<div class="cash-history" aria-labelledby="cash-history-mobile">[\s\S]*?<\/section>/)[0];
  const amount = formatMoney(summarize(lines).tvac);
  assert.ok(!chart(page).includes(amount));
  assert.ok(db.markInvoicePaid(id, recent));
  page = await get('/');
  assert.match(chart(page), /Période de trésorerie/);
  assert.ok(!chart(page).includes(amount));
  assert.match(chart(page), /Aucun mouvement importé/);
  const invoices = nav(await get('/factures'));
  assert.match(invoices, /\/factures" class="on"\s+aria-current="page"/);
  assert.doesNotMatch(invoices, /\/menu" class="on"/);
});

test('frais fixes : accueil, suggestions, ajout, modification et suppression sous Ingress', async () => {
  const { formatMoney } = require('../src/format');
  const prefix = '/api/hassio_ingress/batibot_frais1234';
  const route = '/frais-fixes';
  const hit = async (method, path, form) => {
    const response = await fetch(base + prefix + path, {
      method, redirect: 'manual', headers: { 'x-ingress-path': prefix },
      body: form ? formBody(form) : undefined,
    });
    return { status: response.status, text: await response.text(), location: response.headers.get('location') };
  };
  let page = await hit('GET', route);
  assert.equal(page.status, 200);
  assert.match(page.text, /Aucun frais fixe ajouté/);
  assert.match(page.text, /suggestion=telephone/);
  assert.match(page.text, /suggestion=xerius/);
  assert.equal(db.listFixedCosts().length, 0);
  page = await hit('GET', route + '/nouveau?suggestion=rc');
  assert.match(page.text, /value="Assurance RC professionnelle"/);
  assert.match(page.text, /<option value="an" selected/);
  assert.match(page.text, /name="amount" inputmode="decimal" value=""/);
  assert.doesNotMatch(page.text, /mobile-refresh\.js/);
  assert.equal((await hit('POST', route, { title: 'Négatif', amount: '-5', frequency: 'mois' })).status, 400);
  assert.equal(db.listFixedCosts().length, 0);
  for (const [title, amount, frequency] of [
    ['Téléphone / internet', '49,95', 'mois'],
    ['Cotisations sociales Xerius', '900', 'trimestre'],
    ['Assurance RC professionnelle', '900', 'an'],
  ]) {
    const added = await hit('POST', route, { title, amount, frequency });
    assert.equal(added.status, 302);
    assert.equal(added.location, prefix + route);
  }
  page = await hit('GET', route);
  assert.ok(page.text.includes(formatMoney(42495)));
  assert.ok(page.text.includes('≈ ' + formatMoney(7500) + ' / mois'));
  assert.ok(!page.text.includes('suggestion=xerius'));
  assert.match(page.text, /mobile-refresh\.js/);
  const card = (await hit('GET', '/')).text;
  assert.ok(card.includes('href="' + prefix + route + '"'));
  assert.ok(card.includes(formatMoney(42495)));
  const id = db.listFixedCosts()[0].id;
  page = await hit('GET', route + '/' + id);
  assert.match(page.text, /name="amount" inputmode="decimal" value="49,95"/);
  assert.equal((await hit('POST', route + '/' + id, { title: 'Téléphone / internet', amount: '55', frequency: 'mois' })).status, 302);
  assert.equal(db.getFixedCost(id).amount_cents, 5500);
  assert.equal((await hit('GET', route + '/' + id + '/supprimer')).status, 404);
  assert.equal((await hit('POST', route + '/' + id + '/supprimer')).status, 302);
  assert.equal(db.getFixedCost(id), null);
  assert.ok((await hit('GET', route)).text.includes(formatMoney(37500)));
});

test('profil : recadrage sur Réglages, sauvegarde JSON et PNG/JPEG via Ingress', async () => {
  const prefix = '/api/hassio_ingress/batibot_profil1234';
  const page = await fetch(base + prefix + '/reglages/profil', { headers: { 'x-ingress-path': prefix } });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes('src="' + prefix + '/profile-crop.js'));
  assert.ok(html.includes('data-success-href="' + prefix + '/?profil=ok"'));
  assert.match(html, /data-crop-preview width="512" height="512"/);
  const headers = { 'x-ingress-path': prefix, accept: 'application/json' };
  const post = (body) => fetch(base + prefix + '/reglages/photo-profil', { method: 'POST', headers, body });
  const invalid = new FormData();
  invalid.append('profile_photo', new Blob(['not an image'], { type: 'image/jpeg' }), 'profil.jpg');
  const error = await post(invalid);
  assert.equal(error.status, 400);
  assert.match((await error.json()).error, /PNG ou JPEG/);
  const jpeg = fs.readFileSync(path.join(__dirname, '../public/logo-alex-finitions.jpg'));
  const valid = new FormData();
  valid.append('profile_photo', new Blob([jpeg], { type: 'image/jpeg' }), 'profil.jpg');
  assert.equal((await post(valid)).status, 204);
  const avatar = await fetch(base + prefix + '/photo-profil', { headers });
  assert.equal(avatar.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await avatar.arrayBuffer()), jpeg);
});

test('solde estimé : achats HTVA du mois sans stock, et frais fixes ramenés au mois', async () => {
  const { addDays, formatMoney, summarize, todayISO } = require('../src/format');
  const current = todayISO();
  const firstDay = current.slice(0, 7) + '-01';
  const client = db.listClients()[0];
  const chantier = db.chantiers().create({ client: client.id, quote: null, name: 'Chantier test solde', address: 'Rue Exemple', zone: 'Test solde' });
  assert.ok(chantier);
  const receipts = db.listInvoices().filter((i) => i.status === 'payee' && i.paid_on >= firstDay && i.paid_on <= current)
    .reduce((sum, i) => sum + summarize(db.getInvoiceLines(i.id)).htva, 0);
  for (const { id } of db.listFixedCosts()) db.deleteFixedCost(id);
  const card = (html) => html.match(/<a class="mobile-money-coverage"[^>]*>[\s\S]*?<\/a>/)[0];
  let page = await request('GET', '/');
  assert.match(card(page.text), /Importer un CSV/);
  assert.match((await request('GET','/solde')).text,/Ajoute tes frais fixes/);
  const common = { description: 'Achat', quantity: 3000, supplier: 'Test', invoice: 'INV', reference: '', payment: '', source: '' };
  db.chantiers().saveExpense(chantier, null, { ...common, day: current, net: 12000, kind: 'facture' });
  db.chantiers().saveExpense(chantier, null, { ...common, day: addDays(firstDay, -1), net: 80000, kind: 'facture' });
  db.chantiers().saveExpense(chantier, null, { ...common, day: current, net: 45000, kind: 'stock' });
  db.saveFixedCost({ title: 'Assurance', amount_cents: 720000, frequency: 'an' });
  page = await request('GET', '/');
  assert.equal(page.status, 200);
  const summary = card(page.text);
  assert.match(summary, /coverage-value coverage-negative/);
  assert.ok(summary.includes(formatMoney(receipts - 12000 - 60000)));
  const detail = (await request('GET','/solde')).text;
  assert.ok(detail.includes(formatMoney(12000)));
  assert.ok(!detail.includes(formatMoney(45000)));
  assert.ok(!detail.includes(formatMoney(80000)));
});

test('accueil compact : un seul bloc Argent et un seul lien À encaisser sur mobile', async () => {
  const page = await request('GET', '/');
  const mobile = page.text.split('<div class="mobile-home">')[1].split('<header class="today-head')[0];
  assert.equal((mobile.match(/statut=validee/g) || []).length, 1);
  assert.equal((mobile.match(/À encaisser/g) || []).length, 1);
  assert.match(mobile, /id="mobile-money-title">Argent/);
  assert.equal((mobile.match(/href="\/solde"/g) || []).length, 1);
  assert.match(mobile, /<a class="mobile-money-coverage" href="\/solde">/);
  assert.match(mobile, /mobile-home-costs[\s\S]*?href="\/frais-fixes"[\s\S]*?href="\/tva-estimee"[\s\S]*?Estimation incomplète/);
  assert.match(page.text, /today-cards[\s\S]*?À encaisser/);
});

test('TVA : accès Ingress, saisie/effacement, zéro confirmé, estimation à payer ou à récupérer', async () => {
  const { addDays, formatMoney, summarize, todayISO } = require('../src/format');
  const { vatQuarter } = require('../src/dashboard');
  const today = todayISO();
  const period = vatQuarter(today);
  const client = db.listClients()[0];
  const quote = db.insertQuote({
    number: db.nextNumber(Number(today.slice(0, 4))), date: today, validity_days: 30,
    reference: '', responsable: '', client_id: client.id, client_name: client.name,
    client_vat: '', client_email: '', client_phone: '', client_billing_address: '',
    jobsite_address: '', default_vat_rate: 21, payment_conditions: '', remarks: '', status: 'accepte',
    created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  });
  db.replaceLines(quote, [{ line_type: 'poste', description: 'Travaux', quantity_milli: 1000, unit: 'u', unit_price_cents: 10000, vat_rate: 21 }]);
  const { id } = db.createInvoiceFromQuote(quote, today, addDays(today, 15));
  assert.ok(db.saveInvoice(id, db.getInvoice(id), db.getInvoiceLines(id), { company: {}, logo: null, notice: '' }));
  const sales = db.listInvoices().filter(i => i.status !== 'brouillon' && i.date >= period.from && i.date <= today)
    .reduce((sum, i) => { const { vat6, vat21 } = summarize(db.getInvoiceLines(i.id)); return sum + vat6 + vat21; }, 0);
  assert.ok(sales > 0);
  const prefix = '/api/hassio_ingress/batibot_tva123456';
  const route = '/tva-estimee';
  const hit = async (method, path, form) => {
    const response = await fetch(base + prefix + path, {
      method, redirect: 'manual', headers: { 'x-ingress-path': prefix },
      body: form ? formBody(form) : undefined,
    });
    return { status: response.status, text: await response.text(), location: response.headers.get('location') };
  };
  const page = await hit('GET', route);
  assert.equal(page.status, 200);
  assert.match(page.text, /Estimation incomplète/);
  assert.match(page.text, /TVA facturée sur les ventes Batibot/);
  assert.doesNotMatch(page.text, /mobile-refresh\.js/);
  assert.ok(page.text.includes('action="' + prefix + route));
  const post = (amount, from = period.from) => hit('POST', route, { amount, period: from });
  assert.equal((await post('100', addDays(period.from, -1))).status, 409);
  assert.equal((await post('-10')).status, 400);
  assert.equal(db.getDashboardPurchaseVat(period.from), null);
  const saved = await post('0');
  assert.equal(saved.status, 302);
  assert.equal(saved.location, prefix + route + '?ok=1');
  assert.equal(db.getDashboardPurchaseVat(period.from), 0);
  assert.ok((await hit('GET', route)).text.includes(formatMoney(sales) + ' à payer'));
  assert.equal((await post((sales / 100).toFixed(2))).status, 302);
  assert.match((await hit('GET', route)).text, /solde nul/);
  assert.equal((await post(((sales + 42) / 100).toFixed(2).replace('.', ','))).status, 302);
  const home = (await hit('GET', '/')).text;
  assert.ok(home.includes(formatMoney(42) + '<small>à récupérer'));
  assert.equal(db.getDashboardPurchaseVat(addDays(period.to, 1)), null);
  assert.equal((await post('')).status, 302);
  assert.match((await hit('GET', route)).text, /Estimation incomplète/);
});

test('les éditeurs reviennent aux listes filtrées après une sauvegarde volontaire',async()=>{
  const client=db.createClient({name:'Contact retour filtré',client_type:'contact',default_vat_rate:21});
  const clients='/clients?type=contact&q=Contact+retour';
  assert.ok((await request('GET',clients)).text.includes('/clients/'+client+'?retour='+encodeURIComponent(clients)));
  assert.equal((await request('POST','/clients/'+client,{name:'Contact retour filtré',default_vat_rate:21,retour:clients})).location,clients);
  const destination='/devis?statut=brouillon&q=Exemple';
  const form={date:'2026-12-01',validity_days:'30',client_id:client,default_vat_rate:'21',retour:destination};
  assert.equal((await request('POST','/devis',form)).location,destination);
  assert.match((await request('POST','/devis',{...form,retour:'/logout'})).location,/^\/devis\/\d+\?ok=1/);
  const article={description:'Vis pour test de retour',unit:'u',purchase_price:'1',margin:'0',sale_price:'1',vat_rate:'21'};
  assert.equal((await request('POST','/articles',article)).location,'/articles');
  const id=db.listArticles().find(a=>a.description===article.description).id;
  assert.equal((await request('POST','/articles/'+id,article)).location,'/articles');
});
