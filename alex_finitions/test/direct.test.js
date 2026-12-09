'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'batibot-direct-'));
process.env.DATA_DIR = dataDir;
process.env.INGRESS_MODE = '1';
process.env.APP_PASSWORD = 'mot-de-passe-local';
fs.writeFileSync(path.join(dataDir, 'options.json'), JSON.stringify({ password: 'secret-direct' }));

const { app, directHandler } = require('../src/server');

let ingress;
let direct;
let ingressBase;
let directBase;

test.before(async () => {
  ingress = http.createServer(app);
  direct = http.createServer(directHandler);
  ingress.listen(0, '127.0.0.1');
  direct.listen(0, '127.0.0.1');
  await Promise.all([
    new Promise((resolve) => ingress.once('listening', resolve)),
    new Promise((resolve) => direct.once('listening', resolve)),
  ]);
  ingressBase = `http://127.0.0.1:${ingress.address().port}`;
  directBase = `http://127.0.0.1:${direct.address().port}`;
});

test.after(async () => {
  await Promise.all([
    new Promise((resolve) => ingress.close(resolve)),
    new Promise((resolve) => direct.close(resolve)),
  ]);
});

async function request(base, method, urlPath, { form, cookie } = {}) {
  const response = await fetch(`${base}${urlPath}`, {
    method,
    redirect: 'manual',
    headers: {
      ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: form ? new URLSearchParams(form) : undefined,
  });
  return {
    status: response.status,
    location: response.headers.get('location') || '',
    cookies: typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [],
    text: await response.text(),
  };
}

function sessionCookie(cookies) {
  const raw = cookies.find((line) => line.startsWith('batibot='));
  assert.ok(raw, 'cookie batibot absente');
  assert.match(raw, /HttpOnly/i);
  assert.match(raw, /Secure/);
  assert.match(raw, /SameSite=Lax/i);
  return raw.split(';')[0];
}

test('ingress ouvert, accès direct protégé, mot de passe limité', async () => {
  const home = await request(ingressBase, 'GET', '/');
  assert.equal(home.status, 200);
  assert.match(home.text, /Batibot/);
  assert.match(home.text, /class="launch-splash" aria-hidden="true"/);
  assert.equal(home.location, '');

  const ingressMenu = await request(ingressBase, 'GET', '/menu');
  assert.equal(ingressMenu.status, 200);
  assert.doesNotMatch(ingressMenu.text, /Déconnexion/);

  const manifest = await request(directBase, 'GET', '/manifest.webmanifest');
  assert.equal(manifest.status, 200);
  assert.match(manifest.text, /"name": "Batibot"/);
  assert.match(manifest.text, /"start_url": "\.\/"/);

  const locked = await request(directBase, 'GET', '/');
  assert.equal(locked.status, 302);
  assert.match(locked.location, /\/login$/);

  const form = await request(directBase, 'GET', '/login');
  assert.equal(form.status, 200);
  assert.match(form.text, /batibot/);
  assert.match(form.text, /Mot de passe/);
  assert.doesNotMatch(form.text, /class="launch-splash"/);

  const wrong = await request(directBase, 'POST', '/login', { form: { password: 'non' } });
  assert.equal(wrong.status, 401);
  assert.match(wrong.text, /Mot de passe incorrect/);
  assert.equal(wrong.cookies.some((line) => line.startsWith('batibot=')), false);

  const ok = await request(directBase, 'POST', '/login', { form: { password: 'secret-direct' } });
  assert.equal(ok.status, 302);
  assert.match(ok.location, /\/$/);
  const cookie = sessionCookie(ok.cookies);

  const opened = await request(directBase, 'GET', '/', { cookie });
  assert.equal(opened.status, 200);
  assert.match(opened.text, /class="brand" aria-label="Batibot : accueil"/);
  assert.match(opened.text, /filter="url\(#wordmark-header\)"/);
  assert.match(opened.text, /filter="url\(#wordmark-desktop\)"/);
  assert.match(form.text, /filter="url\(#wordmark-login\)"/);
  assert.match(opened.text, /class="launch-splash" aria-hidden="true"/);

  const menu = await request(directBase, 'GET', '/menu', { cookie });
  assert.match(menu.text, /<form method="post" action="\/logout" class="menu-logout">[\s\S]*?Déconnexion[\s\S]*?<\/main>\s*<nav class="tabbar"/);

  assert.equal(menu.status, 200);
  assert.match(menu.text, /Déconnexion/);

  const out = await request(directBase, 'POST', '/logout', { cookie });
  assert.equal(out.status, 302);
  assert.match(out.location, /\/login$/);
  const again = await request(directBase, 'GET', '/');
  assert.equal(again.status, 302);

  for (let i = 0; i < 4; i += 1) {
    const failed = await request(directBase, 'POST', '/login', { form: { password: 'mauvais' } });
    assert.equal(failed.status, 401);
  }
  const limited = await request(directBase, 'POST', '/login', { form: { password: 'secret-direct' } });
  assert.equal(limited.status, 429);
  assert.match(limited.text, /Trop de tentatives/);
  assert.equal(limited.cookies.some((line) => /^batibot=[^;]/.test(line) && !/Max-Age=0/.test(line)), false);
});
