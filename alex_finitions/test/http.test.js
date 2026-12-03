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
