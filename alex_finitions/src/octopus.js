'use strict';

const { randomBytes, timingSafeEqual } = require('node:crypto');
const { probeOctopus, previewOctopus } = require('./octopus-direct');
const { probeFinancialJournal } = require('./octopus-bank-probe');
const { todayISO } = require('./format');
const { probeSalesJournal } = require('./octopus-sales-probe');

const PAGE = '/connexion-octopus';
const START = PAGE + '/autoriser';
const DIRECT = PAGE + '/tester';
const PREVIEW = PAGE + '/apercu';
const SALES = PAGE + '/tester-ventes';
const BANK = PAGE + '/tester-banque';
const CALLBACK = PAGE + '/retour';
const AUTHORIZE = 'https://service.inaras.be/octopus-oauth/authorize';
const TOKEN = 'https://service.inaras.be/octopus-oauth/token';
const DOSSIERS = 'https://service.inaras.be/octopus-rest-api/v1/dossiers';
const STATE_COOKIE = '__Host-batibot-octopus-state';
const RESULT_COOKIE = '__Host-batibot-octopus-result';
const FORM_COOKIE = '__Host-batibot-octopus-form';
const PREVIEW_COOKIE = '__Host-batibot-octopus-preview';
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

function registerOctopus(app, { config, render, requireDirect = false, salesConfig=()=>null, bankRows, fetchImpl = globalThis.fetch, now = Date.now }) {
  const pending = new Map();
  const results = new Map();
  const forms = new Map();
  const previews = new Map();
  let previewTimer;
  function prunePreviews(at) {
    prune(previews, at);
    if (!previews.size && previewTimer) { clearInterval(previewTimer); previewTimer = undefined; }
  }
  const recentDirectAttempts = [];
  let directBusy = false;
  const cookie = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' };
  const id = () => randomBytes(32).toString('hex');
  function prune(map, at) {
    for (const [key, record] of map) if (record.expires <= at) map.delete(key);
  }
  function prepare(req, res, next) {
    res.set({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "form-action 'self' https://service.inaras.be/octopus-oauth/authorize; frame-ancestors 'self'; base-uri 'self'",
    });
    next();
  }
  function canConnect(req) {
    return Boolean(config && (!requireDirect || req.direct) && !req.basePath && req.secure &&
      String(req.get('host') || '').toLowerCase() === config.callback.host);
  }
  function formToken(req, res) {
    const at = now();
    const previous = getCookie(req, FORM_COOKIE);
    prune(forms, at);
    if (previous && forms.has(previous)) return previous;
    if (forms.size >= MAX_PENDING) forms.delete(forms.keys().next().value);
    const fresh = id();
    forms.set(fresh, { expires: at + TTL });
    res.cookie(FORM_COOKIE, fresh, { ...cookie, maxAge: TTL });
    return fresh;
  }
  function consumeForm(req, res) {
    const origin = req.get('origin');
    const site = req.get('sec-fetch-site');
    if ((origin && origin !== 'null' && origin !== config.callback.origin) ||
        (site && site !== 'same-origin' && site !== 'none')) return false;
    const token = getCookie(req, FORM_COOKIE);
    const provided = req.body?.octopus_form;
    const record = token && forms.get(token);
    if (!record || record.expires <= now() || typeof provided !== 'string' ||
        !tokenPattern.test(provided) || !timingSafeEqual(Buffer.from(token), Buffer.from(provided))) return false;
    forms.delete(token);
    res.clearCookie(FORM_COOKIE, cookie);
    return true;
  }
  function show(req, res, result = null) {
    const canOpen = canConnect(req);
    prunePreviews(now());
    const availablePreview = canOpen ? previews.get(getCookie(req, PREVIEW_COOKIE)) : null;
    return render(req, res, 'octopus', {
      title: 'Connexion Octopus',
      configured: Boolean(config),
      salesConfigured: canOpen && Boolean(salesConfig()),
      canConnect: canOpen,
      octopusFormToken: canOpen ? formToken(req, res) : '',
      previewFiles: availablePreview?.candidates || [],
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
  app.post(DIRECT, prepare, async (req, res) => {
    if (!canConnect(req)) return show(req, res.status(409));
    if (!req.is('application/x-www-form-urlencoded')) return res.sendStatus(415);
    if (!consumeForm(req, res)) return show(req, res.status(403), { status: 'invalid-form' });
    const user = typeof req.body?.octopus_user === 'string' ? req.body.octopus_user.trim() : '';
    const password = typeof req.body?.octopus_password === 'string' ? req.body.octopus_password : '';
    if (req.body) {
      delete req.body.octopus_user;
      delete req.body.octopus_password;
    }
    if (!user || !password || user.length > 160 || password.length > 512) {
      return result(res, { status: 'direct-invalid' });
    }
    const at = now();
    while (recentDirectAttempts.length && recentDirectAttempts[0] <= at - 60000) recentDirectAttempts.shift();
    if (directBusy || recentDirectAttempts.length >= 5) return result(res, { status: 'direct-limited' });
    recentDirectAttempts.push(at);
    directBusy = true;
    try {
      clearPreview(req, res);
      const outcome = await probeOctopus({
        fetchImpl, clientId: config.clientId, user, password, now,
        offerPreview: data => {
          const time = now();
          prunePreviews(time);
          if (previews.size >= MAX_PENDING) previews.delete(previews.keys().next().value);
          const key = id();
          previews.set(key, { ...data, expires: time + TTL });
          if (!previewTimer) {
            previewTimer = setInterval(() => prunePreviews(now()), 15000);
            previewTimer.unref();
          }
          res.cookie(PREVIEW_COOKIE, key, { ...cookie, maxAge: TTL });
        },
      });
      return result(res, outcome);
    } catch { return result(res, { status: 'direct-unavailable' }); }
    finally { directBusy = false; }
  });
  app.post(SALES, prepare, async (req,res)=>{
    if(!canConnect(req)) return show(req,res.status(409));
    if(!req.is('application/x-www-form-urlencoded')) return res.sendStatus(415);
    if(!consumeForm(req,res)) return show(req,res.status(403),{status:'invalid-form'});
    const saved=salesConfig();
    if(!saved) return result(res,{status:'sales-no-dossier'});
    const parseIntField=(name,pattern)=>typeof req.body?.[name]==='string'&&pattern.test(req.body[name])?Number(req.body[name]):0;
    const year=parseIntField('sales_year',/^\d{4}$/);
    const journal=parseIntField('sales_journal',/^[1-9]\d{0,8}$/);
    const sequence=parseIntField('sales_sequence',/^[1-9]\d{0,9}$/);
    const at=now();
    while(recentDirectAttempts.length && recentDirectAttempts[0]<=at-60000) recentDirectAttempts.shift();
    if(directBusy||recentDirectAttempts.length>=5) return result(res,{status:'direct-limited'});
    recentDirectAttempts.push(at);
    directBusy=true;
    try{return result(res,await probeSalesJournal({fetchImpl,...saved,year,journal,sequence}));}
    finally{directBusy=false;}
  });
  app.post(BANK, prepare, async (req,res)=>{
    if(!canConnect(req)) return show(req,res.status(409));
    if(!req.is('application/x-www-form-urlencoded')) return res.sendStatus(415);
    if(!consumeForm(req,res)) return show(req,res.status(403),{status:'invalid-form'});
    const saved=salesConfig();
    if(!saved) return result(res,{status:'bank-no-dossier'});
    const at=now();
    while(recentDirectAttempts.length && recentDirectAttempts[0]<=at-60000) recentDirectAttempts.shift();
    if(directBusy||recentDirectAttempts.length>=5) return result(res,{status:'direct-limited'});
    recentDirectAttempts.push(at);
    directBusy=true;
    try {
      const today=todayISO(new Date(at));
      const rows=bankRows?.(today.slice(0,4)+'-01-01',today);
      return result(res,await probeFinancialJournal({fetchImpl,...saved,today,bankRows:rows}));
    }
    finally{directBusy=false;}
  });
  function clearPreview(req, res) {
    const key = getCookie(req, PREVIEW_COOKIE);
    const saved = key ? previews.get(key) : null;
    if (key) {
      previews.delete(key);
      res.clearCookie(PREVIEW_COOKIE, cookie);
    }
    return saved;
  }
  app.post(PREVIEW, prepare, async (req, res) => {
    if (!canConnect(req)) return show(req, res.status(409));
    if (!req.is('application/x-www-form-urlencoded')) return res.sendStatus(415);
    if (!consumeForm(req, res)) return show(req, res.status(403), { status: 'invalid-form' });
    // The preview session is consumed before making the one authorized read.
    const saved = clearPreview(req, res);
    if (!saved || saved.expires <= now()) return result(res, { status: 'preview-expired' });
    const selection = req.body?.octopus_file;
    if (typeof selection !== 'string' || !/^(?:0|[1-9]\d?)$/.test(selection) || !saved.candidates[Number(selection)]) {
      return result(res, { status: 'preview-select' });
    }
    try {
      return result(res, await previewOctopus({
        fetchImpl, dossier: saved.dossier, dossierToken: saved.dossierToken, file: saved.candidates[Number(selection)],
      }));
    } catch { return result(res, { status: 'preview-unavailable' }); }
  });
  app.post(START, prepare, (req, res) => {
    if (!canConnect(req)) return show(req, res.status(409));
    if (!req.is('application/x-www-form-urlencoded')) return res.sendStatus(415);
    if (!consumeForm(req, res)) return show(req, res.status(403), { status: 'invalid-form' });
    clearPreview(req, res);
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
