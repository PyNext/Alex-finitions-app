'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alex-http-'));
process.env.DATA_DIR = dataDir;
process.env.INGRESS_MODE = '1';
process.env.APP_PASSWORD = 'test-password';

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

async function request(method, urlPath, form) {
  const response = await fetch(`${base}${urlPath}`, {
    method,
    redirect: 'manual',
    headers: form ? { 'content-type': 'application/x-www-form-urlencoded' } : undefined,
    body: form ? new URLSearchParams(form) : undefined,
  });
  return {
    status: response.status,
    location: response.headers.get('location') || '',
    text: await response.text(),
  };
}

test('fiche client : nouveau et édition répondent 200', async () => {
  const created = await request('GET', '/clients/nouveau');
  assert.equal(created.status, 200);
  assert.match(created.text, /Nouveau client/);
  assert.match(created.text, /name="name"/);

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

  const settingsPage = await request('GET', '/reglages');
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
    jobsite_address: 'Chantier 9',
    retour: '/devis/nouveau',
  });
  assert.equal(created.status, 302);
  assert.match(created.location, /^\/devis\/nouveau\?client=\d+$/);
  const newId = created.location.slice(created.location.indexOf('client=') + 7);
  const back = await request('GET', created.location);
  assert.equal(back.status, 200);
  assert.match(back.text, new RegExp(`<option value="${newId}"[^>]*selected`));
  assert.match(back.text, /Chantier 9/);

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
