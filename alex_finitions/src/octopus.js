'use strict';

const { randomBytes } = require('node:crypto');

const PAGE = '/connexion-octopus';
const START = PAGE + '/autoriser';
const CALLBACK = PAGE + '/retour';
const AUTHORIZE = 'https://service.inaras.be/octopus-oauth/authorize';
const TOKEN = 'https://service.inaras.be/octopus-oauth/token';
const DOSSIERS = 'https://service.inaras.be/octopus-rest-api/v1/dossiers';
const STATE_COOKIE = '__Host-batibot-octopus-state';
const RESULT_COOKIE = '__Host-batibot-octopus-result';
const TTL = 5 * 60 * 1000;
const MAX_PENDING = 100;
const tokenPattern = /^[a-f0-9]{64}$/u;

function configuration(env = {}, options = {}) {
  const clientId = String(env.OCTOPUS_CLIENT_ID || options.octopus_client_id || '').trim();
  const raw = String(env.OCTOPUS_REDIRECT_URI || options.octopus_redirect_uri || '').trim();
  let callback;
  try { callback = new URL(raw); } catch { return null; }
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(clientId) ||
      callback.protocol !== 'https:' || !callback.hostname || callback.pathname !== CALLBACK ||
      callback.username || callback.password || raw.includes('?') || raw.includes('#')) return null;
  return { clientId, callback };
}

function getCookie(req, name) {
  const matches = String(req.get('cookie') || '').split(';').map(s => s.trim())
    .filter(s => s.startsWith(name + '='));
  if (matches.length !== 1) return '';
  const value = matches[0].slice(name.length + 1);
  return tokenPattern.test(value) ? value : '';
}

function registerOctopus(app, { config, render, fetchImpl = globalThis.fetch, now = Date.now }) {
  const pending = new Map();
  const results = new Map();
  const cookie = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' };
  const id = () => randomBytes(32).toString('hex');
  function prune(map, at) {
    for (const [key, record] of map) if (record.expires <= at) map.delete(key);
  }
  function prepare(req, res, next) {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    next();
  }
  function canConnect(req) {
    return Boolean(config && !req.basePath && req.secure &&
      String(req.get('host') || '').toLowerCase() === config.callback.host);
  }
  function show(req, res, result = null) {
    return render(req, res, 'octopus', {
      title: 'Connexion Octopus',
      configured: Boolean(config),
      canConnect: canConnect(req),
      directPage: config ? new URL(PAGE, config.callback).href : '',
      callbackUrl: config?.callback.href || '',
      octopusResult: result,
    });
  }
  function result(res, payload) {
    const at = now();
    prune(results, at);
    if (results.size >= MAX_PENDING) results.delete(results.keys().next().value);
    const key = id();
    results.set(key, { ...payload, expires: at + TTL });
    res.cookie(RESULT_COOKIE, key, { ...cookie, maxAge: TTL });
    return res.redirect(303, PAGE);
  }
  app.get(PAGE, prepare, (req, res) => {
    const key = getCookie(req, RESULT_COOKIE);
    const found = canConnect(req) && key ? results.get(key) : null;
    if (key) {
      results.delete(key);
      res.clearCookie(RESULT_COOKIE, cookie);
    }
    return show(req, res, found && found.expires > now() ? found : null);
  });
  app.post(START, prepare, (req, res) => {
    if (!canConnect(req)) return show(req, res.status(409));
    if (req.get('origin') !== config.callback.origin) return res.sendStatus(403);
    const at = now();
    prune(pending, at);
    pending.delete(getCookie(req, STATE_COOKIE));
    if (pending.size >= MAX_PENDING) return res.sendStatus(429);
    const state = id();
    pending.set(state, { expires: at + TTL });
    res.cookie(STATE_COOKIE, state, { ...cookie, maxAge: TTL });
    const destination = new URL(AUTHORIZE);
    destination.search = new URLSearchParams({
      scope: 'webservice', response_type: 'code', client_id: config.clientId,
      redirect_uri: config.callback.href, state,
    }).toString();
    return res.redirect(303, destination.href);
  });
  app.get(CALLBACK, prepare, async (req, res) => {
    const browserState = getCookie(req, STATE_COOKIE);
    const record = browserState ? pending.get(browserState) : null;
    const { state, code, error } = req.query;
    if (!canConnect(req) || !record || record.expires <= now() || state !== browserState) {
      return res.status(400).type('text').send('Retour Octopus invalide ou expiré. Relance la connexion depuis Batibot.');
    }
    pending.delete(browserState);
    res.clearCookie(STATE_COOKIE, cookie);
    if (error === 'access_denied') return result(res, { status: 'refused' });
    if (error || typeof code !== 'string' || !code.trim() || code.length > 2048) return result(res, { status: 'failed' });
    try {
      const tokenResponse = await fetchImpl(TOKEN, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code', client_id: config.clientId,
          code, redirect_uri: config.callback.href,
        }),
      });
      if (!tokenResponse.ok) return result(res, { status: 'failed' });
      const { access_token: accessToken } = await tokenResponse.json();
      if (typeof accessToken !== 'string' || !accessToken) return result(res, { status: 'failed' });
      // Only a read. No private dossier detail, password or token is rendered or persisted.
      const dossierResponse = await fetchImpl(DOSSIERS, {
        redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { Accept: 'application/json', Token: accessToken },
      });
      if (!dossierResponse.ok) return result(res, { status: 'denied' });
      const dossiers = await dossierResponse.json();
      if (!Array.isArray(dossiers)) return result(res, { status: 'failed' });
      return result(res, { status: 'verified', count: dossiers.length });
    } catch { return result(res, { status: 'failed' }); }
  });
}

module.exports = { configuration, registerOctopus };
