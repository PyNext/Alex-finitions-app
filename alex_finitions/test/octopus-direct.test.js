'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const http = require('node:http');
const { configuration, registerOctopus } = require('../src/octopus');
const { probeOctopus } = require('../src/octopus-direct');

const clientId = '12345678-4321-4321-4321-123456789abc';
const credentials = { clientId, user: 'user-test', password: 'a&b ne doit pas revenir' };
const now = () => Date.parse('2026-12-07T18:00:00Z');
const corpus = [
  { token: 'octopus-api-token-fictif' },
  [{ dossierKey: { id: 25 }, dossierDescription: 'Ne doit pas revenir' }],
  { Dossiertoken: 'octopus-dossier-token-fictif' },
  [{ fileName: 'Ne doit pas revenir.xml', fileDate: '2026-12-01' }],
];
function testApi(responses = corpus) {
  const calls = [];
  return { calls, fetchImpl: async (url, opts) => {
    calls.push({ url: new URL(url), opts });
    const data = responses[calls.length - 1];
    if (data === undefined) throw Error('Appel non attendu');
    return typeof data === 'number' ? Response.json({}, { status: data }) : Response.json(data);
  } };
}

test('le test Octopus ne lit que les métadonnées Peppol récentes du seul dossier accessible', async () => {
  const fake = testApi();
  assert.deepEqual(await probeOctopus({ ...credentials, ...fake, now }), { status: 'direct-verified', fileCount: 1, since: '2026-11-07' });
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

test('formulaire via HTTPS : résultat unique, sans mot de passe, document ni jeton', async t => {
  const host = 'batibot.example:8443';
  const origin = 'https://' + host;
  const page = '/connexion-octopus';
  const fake = testApi();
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
  const body = new URLSearchParams({ octopus_user: credentials.user, octopus_password: credentials.password }).toString();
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
  assert.equal((await send(page + '/tester', { method: 'POST', overrides: { 'X-Forwarded-Proto': 'http' }, form: body })).status, 409);
  assert.equal((await send(page + '/tester', { method: 'POST', overrides: { Origin: 'https://ailleurs.example' }, form: body })).status, 403);
  assert.equal(fake.calls.length, 0);
  const post = await send(page + '/tester', { method: 'POST', form: body });
  assert.equal(post.status, 303);
  assert.equal(post.headers.location, page);
  assert.equal(post.headers['cache-control'], 'no-store');
  assert.match(post.headers['set-cookie'][0], /HttpOnly; Secure; SameSite=Lax/i);
  const Cookie = post.headers['set-cookie'][0].split(';')[0];
  const result = await send(page, { overrides: { Cookie } });
  assert.match(result.contents, /"status":"direct-verified","fileCount":1/);
  assert.doesNotMatch(JSON.stringify({ post, result }), /user-test|ne doit pas revenir|doit pas revenir|octopus-.+token-fictif|Ne pas revenir|Ne doit pas revenir/i);
  assert.equal(JSON.parse((await send(page, { overrides: { Cookie } })).contents).octopusResult, null);
  assert.equal(fake.calls.length, 4);
});
