'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { configuration, registerOctopus } = require('../src/octopus');

const callback = 'https://batibot.example:8443/connexion-octopus/retour';
const clientId = '12345678-4321-4321-4321-123456789abc';
const env = { OCTOPUS_CLIENT_ID: clientId, OCTOPUS_REDIRECT_URI: callback };
const page = '/connexion-octopus';
const target = new URL(callback);
const origin = target.origin;
const headers = { host: target.host, origin, 'x-forwarded-proto': 'https' };

test('Octopus exige une URL HTTPS stable, sans identifiant ni paramètres', () => {
  assert.equal(configuration(env).callback.href, callback);
  assert.equal(configuration({}, { octopus_client_id: clientId, octopus_redirect_uri: callback }).clientId, clientId);
  for (const uri of [callback.replace('https:', 'http:'), callback + '?secret=1',
    callback + '#', origin + '/api/hassio_ingress/changeant' + page + '/retour',
    callback.replace('https://', 'https://user:password@')]) {
    assert.equal(configuration({ ...env, OCTOPUS_REDIRECT_URI: uri }), null);
  }
  assert.equal(configuration({ ...env, OCTOPUS_CLIENT_ID: 'not-an-id' }), null);
});

test('Connexion comptable accessible depuis les réglages Ingress, sans liaison active', async t => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'batibot-octopus-ui-'));
  process.env.DATA_DIR = data;
  process.env.INGRESS_MODE = '1';
  const base = await start(t, require('../src/server').app);
  t.after(() => { require('../src/db').closeDatabase(); fs.rmSync(data, { force: true, recursive: true }); });
  const ingress = '/api/hassio_ingress/batibot_essai123456';
  const menu = await fetch(base + '/menu', { headers: { 'x-ingress-path': ingress } });
  assert.equal(menu.status, 200);
  assert.doesNotMatch(await menu.text(), /href="[^"]*\/connexion-octopus"/);
  const settings = await (await fetch(base + '/reglages', { headers: { 'x-ingress-path': ingress } })).text();
  assert.match(settings, /href="\/api\/hassio_ingress\/batibot_essai123456\/connexion-octopus"/);
  assert.match(settings,/Connexion comptable<\/strong><small>Octopus/);
  const response = await fetch(base + page, { headers: { 'x-ingress-path': ingress } });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Connexion à configurer/);
  assert.match(html,/Retour aux réglages/);
  assert.match(html, /sans importer, comptabiliser ni envoyer/);
  assert.doesNotMatch(html, /action="[^"]*\/autoriser"/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
});

async function start(t, app) {
  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}
function cookie(response, name) {
  const header = response.headers.getSetCookie().find(c => c.startsWith(name + '='));
  assert.ok(header);
  assert.match(header, /HttpOnly/i);
  assert.match(header, /Secure/i);
  assert.match(header, /SameSite=Lax/i);
  return header.split(';')[0];
}

test('OAuth teste la liste des dossiers sans enregistrer de jeton ni envoyer de facture', async t => {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.urlencoded({ extended: false }));
  const calls = [];
  let timestamp = 100;
  let mode = 'ok';
  registerOctopus(app, {
    config: configuration(env), now: () => timestamp,
    render: (_req, res, _view, data) => res.json(data),
    fetchImpl: async (url, opts) => {
      calls.push({ url, opts });
      return Response.json(url.endsWith('/token')
        ? { access_token: 'never-render-this', refresh_token: 'nor-this' }
        : [{ dossierDescription: 'Ne pas exposer ce nom' }], { status: mode === 'deny' && url.endsWith('/dossiers') ? 403 : 200 });
    },
  });
  const base = await start(t, app);
  const send = (route, options = {}) => new Promise((resolve, reject) => {
    const req = http.request(base + route, {
      method: options.method, headers: { ...headers, ...options.headers },
    }, reply => {
      const blocks = [];
      reply.on('data', chunk => blocks.push(chunk));
      reply.on('end', () => {
        const responseHeaders = new Headers();
        for (const [k,v] of Object.entries(reply.headers)) for (const value of [].concat(v)) responseHeaders.append(k, value);
        resolve(new Response(Buffer.concat(blocks), { status: reply.statusCode, headers: responseHeaders }));
      });
    });
    req.on('error', reject);
    req.end(options.body);
  });
  const authorize = async () => {
    const form = await send(page);
    const Cookie = cookie(form, '__Host-batibot-octopus-form');
    const { octopusFormToken } = await form.json();
    const r = await send(page + '/autoriser', {
      method: 'POST', headers: { Cookie, Origin: 'null', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ octopus_form: octopusFormToken }).toString(),
    });
    assert.equal(r.status, 303);
    const auth = new URL(r.headers.get('location'));
    assert.equal(auth.href.split('?')[0], 'https://service.inaras.be/octopus-oauth/authorize');
    assert.equal(auth.searchParams.get('redirect_uri'), callback);
    assert.equal(auth.searchParams.get('scope'), 'webservice');
    assert.equal(auth.searchParams.get('client_id'), clientId);
    return { state: auth.searchParams.get('state'), sc: cookie(r, '__Host-batibot-octopus-state') };
  };
  assert.equal((await send(page + '/autoriser', { method: 'POST', headers: { origin: 'https://other.example', 'content-type': 'application/x-www-form-urlencoded' } })).status, 403);
  const launch = await authorize();
  const ret = target.pathname + '?state=' + launch.state + '&code=fictif';
  assert.equal((await send(ret)).status, 400);
  assert.equal((await send(ret.replace(launch.state, '0'.repeat(64)), { headers: { cookie: launch.sc } })).status, 400);
  assert.equal(calls.length, 0);
  const done = await send(ret, { headers: { cookie: launch.sc } });
  assert.equal(done.status, 303);
  assert.equal(done.headers.get('location'), page);
  assert.equal(done.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].opts.body.get('code'), 'fictif');
  assert.equal(calls[1].url, 'https://service.inaras.be/octopus-rest-api/v1/dossiers');
  assert.equal(calls[1].opts.method, undefined);
  assert.equal(calls[1].opts.headers.Token, 'never-render-this');
  const rc = cookie(done, '__Host-batibot-octopus-result');
  const report = await (await send(page, { headers: { cookie: rc } })).text();
  assert.match(report, /"status":"verified","count":1/);
  assert.doesNotMatch(report, /never-render-this|nor-this|exposer ce nom/);
  assert.equal((await (await send(page, { headers: { cookie: rc } })).json()).octopusResult, null);
  assert.equal((await send(ret, { headers: { cookie: launch.sc } })).status, 400);
  assert.equal(calls.length, 2);
  const refusal = await authorize();
  const refused = await send(target.pathname + '?state=' + refusal.state + '&error=access_denied', { headers: { cookie: refusal.sc } });
  assert.match(await (await send(page, { headers: { cookie: cookie(refused, '__Host-batibot-octopus-result') } })).text(), /"status":"refused"/);
  assert.equal(calls.length, 2);
  mode = 'deny';
  const denied = await authorize();
  const noAccess = await send(target.pathname + '?state=' + denied.state + '&code=test', { headers: { cookie: denied.sc } });
  assert.match(await (await send(page, { headers: { cookie: cookie(noAccess, '__Host-batibot-octopus-result') } })).text(), /"status":"denied"/);
  const expiring = await authorize();
  timestamp += 300001;
  assert.equal((await send(target.pathname + '?state=' + expiring.state + '&code=test', { headers: { cookie: expiring.sc } })).status, 400);
  assert.equal(calls.length, 4);
});
