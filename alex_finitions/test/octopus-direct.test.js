'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const http = require('node:http');
const { configuration, registerOctopus } = require('../src/octopus');
const { probeOctopus, previewOctopus } = require('../src/octopus-direct');
const { readInvoice } = require('../src/octopus-ubl');
const invoiceXml = `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
 xmlns:c="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"
 xmlns:a="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2">
 <c:ID>SUP-005</c:ID><c:IssueDate>2026-12-01</c:IssueDate><c:DocumentCurrencyCode>EUR</c:DocumentCurrencyCode>
 <a:AccountingSupplierParty><a:Party><a:PartyLegalEntity><c:RegistrationName>Test &amp; Fils</c:RegistrationName></a:PartyLegalEntity></a:Party></a:AccountingSupplierParty>
 <a:AccountingCustomerParty><a:Party><a:PartyName><c:Name>Client privé non affiché</c:Name></a:PartyName></a:Party></a:AccountingCustomerParty>
 <a:TaxTotal><c:TaxAmount currencyID="GBP">17.00</c:TaxAmount></a:TaxTotal>
 <a:TaxTotal><c:TaxAmount currencyID="EUR">21.00</c:TaxAmount></a:TaxTotal>
 <a:LegalMonetaryTotal><c:TaxExclusiveAmount currencyID="EUR">100.00</c:TaxExclusiveAmount><c:TaxInclusiveAmount currencyID="EUR">121.00</c:TaxInclusiveAmount><c:PayableAmount currencyID="EUR">20.00</c:PayableAmount></a:LegalMonetaryTotal>
</Invoice>`;

const clientId = '12345678-4321-4321-4321-123456789abc';
const credentials = { clientId, user: 'user-test', password: 'a&b ne doit pas revenir' };
const now = () => Date.parse('2026-12-07T18:00:00Z');
const corpus = [
  { token: 'octopus-api-token-fictif' },
  [{ dossierKey: { id: 25 }, dossierDescription: 'Ne doit pas revenir' }],
  { Dossiertoken: 'octopus-dossier-token-fictif' },
  [{ fileName: 'Ancien.xml', fileDate: '2026-11-18' }, { fileName: 'Fournisseur.xml', fileDate: '2026-12-01' }],
];
function testApi(responses = corpus) {
  const calls = [];
  return { calls, fetchImpl: async (url, opts) => {
    calls.push({ url: new URL(url), opts });
    const data = responses[calls.length - 1];
    if (data === undefined) throw Error('Appel non attendu');
    return typeof data === 'number' ? Response.json({}, { status: data }) : typeof data === 'string' ? new Response(data) : Response.json(data);
  } };
}

test('le test Octopus ne lit que les métadonnées Peppol récentes du seul dossier accessible', async () => {
  const fake = testApi();
  assert.deepEqual(await probeOctopus({ ...credentials, ...fake, now }), { status: 'direct-verified', fileCount: 2, since: '2026-11-07' });
  assert.deepEqual(fake.calls.map(({ url, opts }) => [url.pathname, opts.method || 'GET']), [
    ['/octopus-rest-api/v1/authentication', 'POST'],
    ['/octopus-rest-api/v1/dossiers', 'GET'],
    ['/octopus-filesync-api/v1/authentication/connect', 'POST'],
    ['/octopus-filesync-api/v1/dossiers/25/peppolfiles', 'GET'],
  ]);
  assert.deepEqual(JSON.parse(fake.calls[0].opts.body), { user: credentials.user, password: credentials.password });
  assert.equal(fake.calls[0].opts.headers.softwareHouseUuid, clientId);
  assert.equal(fake.calls[2].url.searchParams.get('dossierId'), '25');
  assert.equal(fake.calls[3].url.searchParams.get('modifiedTimeStamp'), '2026-11-07 00:00:00');
  for (const call of fake.calls) assert.equal(call.opts.redirect, 'error');
});

test('refus API, liste vide et plusieurs dossiers ne déclenchent pas de lecture non autorisée', async () => {
  const cases = [
    { responses: [401], size: 1, expect: { status: 'direct-rejected' } },
    { responses: [corpus[0], []], size: 2, expect: { status: 'direct-no-selection', dossierCount: 0 } },
    { responses: [corpus[0], [{ dossierKey: { id: 25 } }, { dossierKey: { id: 40 } }]], size: 2, expect: { status: 'direct-no-selection', dossierCount: 2 } },
    { responses: [corpus[0], corpus[1], 403], size: 3, expect: { status: 'direct-peppol-denied' } },
  ];
  for (const c of cases) {
    const fake = testApi(c.responses);
    assert.deepEqual(await probeOctopus({ ...credentials, ...fake, now }), c.expect);
    assert.equal(fake.calls.length, c.size);
  }
});

test('formulaire via HTTPS : sélection du seul fichier lu, sans exposer de jeton', async t => {
  const host = 'batibot.example:8443';
  const origin = 'https://' + host;
  const page = '/connexion-octopus';
  const fake = testApi([...corpus, invoiceXml]);
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.urlencoded({ extended: false }));
  app.locals.formatDate = d => d;
  app.set('view engine', 'ejs');
  registerOctopus(app, {
    config: configuration({ OCTOPUS_CLIENT_ID: clientId, OCTOPUS_REDIRECT_URI: origin + page + '/retour' }),
    ...fake, now,
    render: (_req, res, _view, data) => res.json(data),
  });
  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const signupParams = { octopus_user: credentials.user, octopus_password: credentials.password };
  function send(route, { method = 'GET', overrides = {}, form } = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1', port: server.address().port, path: route, method,
        headers: { Host: host, Origin: origin, 'X-Forwarded-Proto': 'https',
          ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form) } : {}),
          ...overrides },
      }, res => {
        let contents = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { contents += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, contents }));
      });
      req.on('error', reject);
      req.end(form);
    });
  }
  const formPage = await send(page);
  const formCookie = formPage.headers['set-cookie'][0].split(';')[0];
  const { octopusFormToken } = JSON.parse(formPage.contents);
  assert.match(octopusFormToken, /^[a-f0-9]{64}$/);
  assert.match(formPage.headers['set-cookie'][0], /HttpOnly; Secure; SameSite=Lax/i);
  const body = new URLSearchParams({ ...signupParams, octopus_form: octopusFormToken }).toString();
  const postForm = (overrides = {}, form = body) => send(page + '/tester', {
    method: 'POST', overrides: { Cookie: formCookie, ...overrides }, form,
  });
  assert.equal((await postForm({ 'X-Forwarded-Proto': 'http' })).status, 409);
  assert.equal((await postForm({ Origin: 'https://ailleurs.example' })).status, 403);
  assert.equal((await postForm({ Origin: 'null', 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await postForm({ Origin: 'null', Cookie: '' })).status, 403);
  assert.equal((await postForm({ Origin: 'null' }, new URLSearchParams(signupParams).toString())).status, 403);
  assert.equal(fake.calls.length, 0);
  // A real navigation with Referrer-Policy: no-referrer can serialize Origin as null.
  const post = await postForm({ Origin: 'null', 'Sec-Fetch-Site': 'same-origin' });
  assert.equal(post.status, 303);
  assert.equal(post.headers.location, page);
  assert.equal(post.headers['cache-control'], 'no-store');
  const resultCookie = post.headers['set-cookie'].find(cookie => cookie.startsWith('__Host-batibot-octopus-result='));
  assert.match(resultCookie, /HttpOnly; Secure; SameSite=Lax/i);
  const Cookie = resultCookie.split(';')[0];
  const result = await send(page, { overrides: { Cookie } });
  assert.match(result.contents, /"status":"direct-verified","fileCount":2/);
  assert.doesNotMatch(JSON.stringify({ post, result }), /user-test|ne doit pas revenir|doit pas revenir|octopus-.+token-fictif|Ne pas revenir|Ne doit pas revenir/i);
  assert.equal(JSON.parse((await send(page, { overrides: { Cookie } })).contents).octopusResult, null);
  assert.equal((await postForm({ Origin: 'null', 'Sec-Fetch-Site': 'same-origin' })).status, 403);
  assert.equal(fake.calls.length, 4);
  const previewCookie = post.headers['set-cookie'].find(cookie => cookie.startsWith('__Host-batibot-octopus-preview=')).split(';')[0];
  const previewPage = await send(page, { overrides: { Cookie: previewCookie } });
  const sessionCookie = previewPage.headers['set-cookie'].find(cookie => cookie.startsWith('__Host-batibot-octopus-form=')).split(';')[0];
  const choice = JSON.parse(previewPage.contents);
  assert.deepEqual(choice.previewFiles.map(f => f.fileName), ['Fournisseur.xml', 'Ancien.xml']);
  const submitted = new URLSearchParams({ octopus_file: '0', octopus_form: choice.octopusFormToken }).toString();
  const postPreview = () => send(page + '/apercu', { method: 'POST', overrides: { Origin: 'null', Cookie: [sessionCookie, previewCookie].join('; ') }, form: submitted });
  const viewed = await postPreview();
  assert.equal(viewed.status, 303);
  const previewResult = viewed.headers['set-cookie'].find(cookie => cookie.startsWith('__Host-batibot-octopus-result=')).split(';')[0];
  const summary = JSON.parse((await send(page, { overrides: { Cookie: previewResult } })).contents);
  assert.equal(summary.octopusResult.status, 'preview-ready');
  assert.equal(summary.octopusResult.invoice.number, 'SUP-005');
  assert.equal(summary.previewFiles.length, 0);
  assert.doesNotMatch(JSON.stringify(summary), /token-fictif|Client privé|Ancien.xml/);
  assert.equal(fake.calls.length, 5);
  assert.equal(fake.calls[4].opts.method, 'POST');
  assert.match(fake.calls[4].url.pathname, /25\/peppolfiles$/);
  assert.deepEqual(JSON.parse(fake.calls[4].opts.body), { fileDate: '2026-12-01', fileName: 'Fournisseur.xml' });
  assert.equal((await postPreview()).status, 403);
  assert.equal(fake.calls.length, 5);
});

test('la lecture UBL distingue TVA, TVAC et solde à payer et ne devine jamais un montant', () => {
  const view = readInvoice(Buffer.from(invoiceXml));
  assert.deepEqual(view, {
    number: 'SUP-005', supplierName: 'Test & Fils', date: '2026-12-01', currency: 'EUR',
    excludingTax: '100.00', tax: '21.00', includingTax: '121.00',
  });
  assert.equal(readInvoice(Buffer.from(invoiceXml.replace('currencyID="EUR">21.00','currencyID="GBP">21.00'))).tax, null);
  assert.equal(readInvoice(Buffer.from(invoiceXml.replace('TaxInclusiveAmount','OtherAmount').replace('</c:TaxInclusiveAmount>','</c:OtherAmount>'))).includingTax, null);
  assert.equal(readInvoice(Buffer.from(invoiceXml.replace('<Invoice', '<!DOCTYPE Invoice><Invoice'))), null);
  assert.equal(readInvoice(Buffer.from('not an XML invoice')), null);
  assert.equal(readInvoice(Buffer.from(invoiceXml.replace('2026-12-01','2026-02-31'))), null);
});

test('l’aperçu en lecture seule refuse un fichier trop grand avant analyse', async () => {
  const r = await previewOctopus({
    fetchImpl: async () => new Response('faux document', { headers: { 'Content-Length': '2097153' } }),
    dossier: 1, dossierToken: 'test', file: { fileDate: '2026-12-01', fileName: 'fichier.xml' },
  });
  assert.deepEqual(r, { status: 'preview-too-large' });
});
