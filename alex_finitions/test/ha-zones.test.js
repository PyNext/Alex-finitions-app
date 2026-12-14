'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'batibot-gps-zones-'));
process.env.DATA_DIR = directory;
process.env.INGRESS_MODE = '1';
process.env.SUPERVISOR_TOKEN = 'test-fixture-not-a-secret';
fs.writeFileSync(path.join(directory, 'options.json'), JSON.stringify({ pointage_entite: 'person.test' }));
const { app } = require('../src/server');
const db = require('../src/db');
const { connectSupervisor, createZoneSync } = require('../src/ha-zones');
const { parsePoint } = require('../src/chantier-gps');
const day = '2025-11-18';
const address = 'Rue du Test 1, 1400 Nivelles';
const gps = { address, lat: 50.603, lon: 4.329 };
const token = process.env.SUPERVISOR_TOKEN;
let httpServer;
let url;

test.before(async () => {
  httpServer = http.createServer(app);
  await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));
  url = 'http://127.0.0.1:' + httpServer.address().port;
});
test.after(async () => {
  await new Promise(resolve => httpServer.close(resolve));
  db.closeDatabase();
  fs.rmSync(directory, { recursive: true, force: true });
});

const request = (p, body) => fetch(url + p, { method: body ? 'POST' : 'GET', body: body && new URLSearchParams(body), redirect: 'manual' });
const idFrom = r => Number(/\/(\d+)/.exec(r.headers.get('location') ?? '')?.[1]);
const quoteForm = (id, status, addr) => ({ client_id: id, date: day, status,
  default_vat_rate: 21, jobsite_address: addr, validity_days: 30, action: 'save' });

function fakeHA() {
  const calls = [];
  const zones = [{ id: 'existing', name: 'Zone manuelle', latitude: 50, longitude: 4, passive: false }];
  const callbacks = new Map();
  let active = true;
  let callId = 0;
  let failCreate = false;
  const session = {
    get alive() { return active; },
    calls, zones, callbacks,
    close() { active = false; callbacks.clear(); },
    async unsubscribe(id) { callbacks.delete(id); },
    async checkEntity(id) {
      const match = zones.find(z => 'zone.' + z.name === id);
      return match && { attributes: { ...match, friendly_name: match.name } };
    },
    async command(message, cb) {
      calls.push(message);
      const id = ++callId;
      if (message.type === 'ping') return { id };
      if (message.type === 'zone/list') return { id, result: structuredClone(zones) };
      if (message.type === 'zone/create') {
        const { type, ...fields } = message;
        const zone = { id: 'managed-' + id, ...fields };
        zones.push(zone);
        if (failCreate) { failCreate = false; throw Error('ack lost'); }
        return { id, result: structuredClone(zone) };
      }
      if (message.type === 'zone/update') {
        const { zone_id, type, ...fields } = message;
        Object.assign(zones.find(z => z.id === zone_id), fields);
        return { id };
      }
      if (message.type === 'zone/delete') {
        zones.splice(zones.findIndex(z => z.id === message.zone_id), 1);
        return { id };
      }
      if (message.type === 'subscribe_trigger') {
        callbacks.set(id, { cb, zone: message.trigger[0].zone });
        return { id };
      }
      throw Error('Unexpected request ' + message.type);
    },
    loseNextCreateAck() { failCreate = true; },
  };
  return session;
}

test('devis brouillon : la fiche localisée démarre le pointage avant acceptation ; doublon et modification d’adresse gérés', async () => {
  const client = db.createClient({ name: 'Fictif', jobsite_address: address, jobsite_point: JSON.stringify(gps) });
  const result = await request('/devis', quoteForm(client, 'brouillon', address));
  assert.equal(result.status, 302);
  const quote = idFrom(result);
  assert.equal(db.getQuote(quote).status, 'brouillon');
  const p = db.chantiers().forQuote(quote);
  assert.ok(p);
  assert.equal(p.managed_state, 'pending');
  assert.match(p.zone, /^batibot_\d+_[a-f0-9]{16}$/);
  assert.ok(!p.zone.includes('Fictif'));
  const detail = await request('/chantiers/' + p.id).then(r => r.text());
  assert.match(detail, /<h2>Heures<\/h2>/);
  assert.doesNotMatch(detail, /Pointage Home Assistant|Pointage non confirmé/);
  assert.doesNotMatch(detail, /Bearer /);
  const second = await request('/devis', quoteForm(client, 'brouillon', address));
  assert.equal(db.chantiers().forQuote(idFrom(second)), undefined);
  assert.match(second.headers.get('location'), /zone=double/);
  const ha = fakeHA();
  const sync = createZoneSync({ store: db.chantiers, entity: 'person.test', connect: async () => ha });
  ha.loseNextCreateAck();
  await sync.kick();
  assert.equal(db.chantiers().managed(p.id).sync_state, 'retry');
  await sync.kick();
  assert.equal(ha.calls.filter(c => c.type === 'zone/create').length, 1, 'recover the zone instead of duplicating');
  assert.equal(db.chantiers().managed(p.id).sync_state, 'active');
  assert.equal(ha.zones.find(z => z.name === p.zone).passive, true);
  const before = [...ha.callbacks.values()][0];
  const emit = (event, at, entity = 'person.test') => before.cb({ variables: { trigger: {
    zone: { entity_id: before.zone }, entity_id: entity, event,
    to_state: { last_updated: day + 'T' + at + ':00+01:00', attributes: { latitude: 50, longitude: 4 } },
  } } });
  emit('enter', '07:45', 'person.other');
  emit('enter', '08:00');
  emit('leave', '12:00');
  assert.equal(db.chantiers().days(p.id)[0].seconds, 4 * 3600);
  const activeDetail=await request('/chantiers/' + p.id).then(r => r.text());
  assert.match(activeDetail,/08:00 → 12:00/);
  assert.doesNotMatch(activeDetail, /Pointage Home Assistant|Automatique, dès le devis/);
  await request('/devis/' + quote, quoteForm(client, 'brouillon', 'Nouvelle adresse'));
  assert.equal(db.chantiers().managed(p.id).lat, null);
  await sync.kick();
  assert.equal(ha.zones.length, 1);
  assert.equal(ha.zones[0].id, 'existing');
  assert.equal(db.chantiers().managed(p.id).sync_state, 'address');
  assert.equal(db.chantiers().days(p.id).length, 1);
  sync.stop();
});

test('refuser le devis et valider sa facture arrêtent le pointage ; une facture brouillon ne l’arrête pas', async () => {
  const address2 = 'Rue Fictive 2';
  const client = db.createClient({ name: 'Autre test', jobsite_address: address2,
    jobsite_point: JSON.stringify({ ...gps, lat: 50.71, address: address2 }) });
  const first = idFrom(await request('/devis', quoteForm(client, 'brouillon', address2)));
  const p1 = db.chantiers().forQuote(first);
  const ha = fakeHA();
  const sync = createZoneSync({ store: db.chantiers, entity: 'person.test', connect: async () => ha });
  await sync.kick();
  await request('/devis/' + first, quoteForm(client, 'refuse', address2));
  assert.equal(db.chantiers().managed(p1.id).closed, 1);
  assert.equal(db.chantiers().managedEvent(p1.id, 'enter', day + 'T08:00:00+01:00'), false);
  await sync.kick();
  assert.equal(db.chantiers().managed(p1.id).sync_state, 'closed');
  assert.equal(ha.zones.some(z => z.name === p1.zone), false);
  const second = idFrom(await request('/devis', quoteForm(client, 'brouillon', address2)));
  assert.equal((await request('/devis/' + second, quoteForm(client, 'accepte', address2))).status, 302);
  const p2 = db.chantiers().forQuote(second);
  const { id } = db.createInvoiceFromQuote(second, day, '2025-12-03');
  assert.equal(db.chantiers().managed(p2.id).closed, 0);
  await sync.kick();
  assert.equal(ha.zones.some(z => z.name === p2.zone), true);
  const line = { line_type: 'poste', description: 'Test', quantity_milli: 1000, unit: 'u', unit_price_cents: 5000, vat_rate: 21 };
  assert.equal(db.saveInvoice(id, db.getInvoice(id), [line], { company: {}, logo: null, notice: '' }), true);
  assert.equal(db.chantiers().managed(p2.id).closed, 1);
  await sync.kick();
  assert.equal(ha.zones.some(z => z.name === p2.zone), false);
  assert.ok(ha.zones.some(z => z.id === 'existing'));
  sync.stop();
});

test('déplace une zone gérée si l’adresse est confirmée, mais ne supprime pas une zone manuelle renommée', async () => {
  const addr = 'Rue Test 9';
  const c = db.createClient({ name: 'Fictif 3', jobsite_address: addr, jobsite_point: JSON.stringify({ ...gps, address: addr, lat: 50.78 }) });
  const id = idFrom(await request('/devis', quoteForm(c, 'brouillon', addr)));
  const p = db.chantiers().forQuote(id);
  const ha = fakeHA();
  const sync = createZoneSync({ store: db.chantiers, entity: 'person.test', connect: async () => ha });
  await sync.kick();
  const next = 'Rue Test 11';
  await request('/devis/' + id, { ...quoteForm(c, 'brouillon', next),
    jobsite_point: JSON.stringify({ ...gps, address: next, lat: 50.79 }) });
  await sync.kick();
  assert.equal(ha.zones.find(z => z.name === p.zone).latitude, 50.79);
  ha.zones.find(z => z.name === p.zone).name = 'Renommée dans HA';
  await request('/devis/' + id, quoteForm(c, 'refuse', next));
  await sync.kick();
  assert.equal(db.chantiers().managed(p.id).sync_state, 'conflict');
  assert.ok(ha.zones.some(z => z.name === 'Renommée dans HA'));
  sync.stop();
});

test('point GPS : seulement l’adresse correspondante ; l’API HA utilise son canal interne', async () => {
  assert.deepEqual(parsePoint(JSON.stringify(gps), address), gps);
  assert.equal(parsePoint(JSON.stringify(gps), 'Autre rue'), null);
  assert.equal(parsePoint(JSON.stringify({ ...gps, lat: 100 }), address), null);
  class MockSocket extends EventTarget {
    readyState = 1;
    constructor(path) {
      super();
      assert.equal(path, 'ws://supervisor/core/websocket');
      queueMicrotask(() => this.receive({ type: 'auth_required' }));
    }
    receive(m) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(m) })); }
    close() { this.readyState = 3; }
    send(content) {
      const m = JSON.parse(content);
      if (m.type === 'auth') {
        assert.equal(m.access_token, token);
        queueMicrotask(() => this.receive({ type: 'auth_ok' }));
      } else {
        assert.equal(m.type, 'zone/list');
        queueMicrotask(() => this.receive({ type: 'result', id: m.id, success: true, result: [] }));
      }
    }
  }
  const con = await connectSupervisor(token, MockSocket);
  const r = await con.command({ type: 'zone/list' });
  assert.deepEqual(r.result, []);
  con.close();
});

test('fiche client sans chantier : le devis utilise la facturation localisée ou une autre adresse choisie', async () => {
  const facturation = 'Rue du Test Facturation 1';
  const autre = 'Rue du Test Chantier 2';
  const pointBilling = { address: facturation, lat: 50.701, lon: 4.431 };
  const pointOther = { address: autre, lat: 50.791, lon: 4.521 };
  const created = await request('/clients', {
    name: 'Fictif deux adresses', billing_address: facturation, billing_address_point: JSON.stringify(pointBilling),
    retour: '/devis/nouveau',
  });
  const cid = Number(new URL(created.headers.get('location'), url).searchParams.get('client'));
  assert.ok(cid);
  assert.equal(db.getClient(cid).jobsite_address, '');
  assert.deepEqual(JSON.parse(db.getClient(cid).billing_address_point), pointBilling);
  const markup = await request('/devis/nouveau?client=' + cid).then(r => r.text());
  assert.match(markup, /Adresse de chantier différente/);
  assert.match(markup, /id="jobsite-editor" hidden/);
  const baseForm = { ...quoteForm(cid, 'brouillon', 'Texte dans le champ masqué'), jobsite_mode: '1' };
  const r1 = await request('/devis', baseForm);
  assert.equal(r1.status, 302);
  const q1 = idFrom(r1);
  assert.equal(db.getQuote(q1).jobsite_address, facturation);
  assert.equal(db.chantiers().managed(db.chantiers().forQuote(q1).id).lat, pointBilling.lat);
  const r2 = await request('/devis', { ...baseForm, jobsite_different: '1', jobsite_address: autre, jobsite_point: JSON.stringify(pointOther) });
  assert.equal(r2.status, 302);
  const q2 = idFrom(r2);
  assert.equal(db.getQuote(q2).jobsite_address, autre);
  assert.equal(db.getQuote(q2).client_billing_address, facturation);
  assert.equal(db.chantiers().managed(db.chantiers().forQuote(q2).id).lat, pointOther.lat);
  assert.match(await request('/devis/' + q2).then(r => r.text()), /name="jobsite_different"[^>]+checked/);
  const blank = await request('/devis', { ...baseForm, jobsite_different: '1', jobsite_address: '' });
  assert.equal(blank.status, 400);
  const legacy = db.createClient({ name: 'Fictif historique', jobsite_address: autre, jobsite_point: JSON.stringify(pointOther) });
  assert.equal((await request('/clients/' + legacy, { name: 'Fictif historique modifié' })).status, 302);
  assert.equal(db.getClient(legacy).jobsite_address, autre);
});

test('la carte du devis utilise des assets locaux et le point du client sélectionné', async () => {
  const facturation = 'Rue du Point de Carte 1';
  const point = { address: facturation, lat: 50.812, lon: 4.712 };
  const cid = db.createClient({ name: 'Fictif carte', billing_address: facturation, billing_address_point: JSON.stringify(point) });
  const reply = await request('/devis/nouveau?client=' + cid);
  assert.equal(reply.status, 200);
  const html = await reply.text();
  assert.match(html, /Choisir sur la carte/);
  assert.match(html, /<dialog id="chantier-map-dialog"/);
  assert.doesNotMatch(html, /Indiquer les coordonnées GPS manuellement/);
  assert.match(html, /\/cartes\/leaflet-1\.9\.4\.js/);
  assert.equal((await request('/cartes/leaflet-1.9.4.js')).status, 200);
  assert.equal((await request('/cartes/leaflet-1.9.4.css')).status, 200);
  const scoped = await request('/clients/' + cid + '/emplacement-devis');
  assert.equal(scoped.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await scoped.json(), { point });
  const moved = { ...point, lat: 50.813, lon: 4.714 };
  const r = await request('/devis', { ...quoteForm(cid, 'brouillon', ''), jobsite_mode: '1', jobsite_point: JSON.stringify(moved) });
  const project = db.chantiers().forQuote(idFrom(r));
  assert.equal(db.chantiers().managed(project.id).lat, moved.lat);
  assert.deepEqual(JSON.parse(db.getClient(cid).billing_address_point), point);
});

test('sans devis : confirme l’adresse, crée la zone et enregistre les passages sans doublon', async () => {
  const site = 'Rue Fictive 17, 1400 Nivelles';
  const point = JSON.stringify({ address: site, lat: 50.62217, lon: 4.32217 });
  const client = db.createClient({ name: 'Client fictif GPS', billing_address: site, billing_address_point: point });
  const form = await request('/chantiers/nouveau?client=' + client).then(r => r.text());
  assert.match(form, /name="jobsite_point".*50\.62217/);
  assert.match(form, /Choisir sur la carte/);
  const fields = { client, name: 'Chantier sans devis', address: site };
  const id = idFrom(await request('/chantiers', fields));
  const project = db.chantiers().get(id);
  assert.equal(project.quote_id, null);
  const managed = db.chantiers().managed(id);
  assert.equal(managed.lat, 50.62217);
  assert.equal(managed.sync_state, 'pending');
  assert.match(managed.zone, /^batibot_chantier_\d+_[a-f0-9]{16}$/);
  assert.notEqual(managed.zone, project.zone);
  const duplicate = await request('/chantiers', { ...fields, name: 'Sur la même adresse' });
  assert.match(duplicate.headers.get('location'), /gps=double/);
  assert.equal(db.chantiers().managed(idFrom(duplicate)), undefined);
  const before = db.chantiers().days(id);
  assert.deepEqual(before, []);
  const ha = fakeHA();
  const sync = createZoneSync({ store: db.chantiers, entity: 'person.test', connect: async () => ha });
  try {
    await sync.kick();
    const zone = ha.zones.find(z => z.name === managed.zone);
    assert.ok(zone?.passive);
    assert.equal(zone.radius, 80);
    assert.match(await request('/chantiers/' + id).then(r => r.text()), /Pointage GPS actif/);
    const subscription = [...ha.callbacks.values()].find(c => c.zone === 'zone.' + managed.zone);
    assert.ok(subscription);
    for (const [event, hour] of [['enter', '08'], ['leave', '12']]) {
      subscription.cb({ variables: { trigger: { entity_id: 'person.test', zone: { entity_id: subscription.zone },
        event, to_state: { last_updated: day + 'T' + hour + ':00:00+01:00' } } } });
    }
    assert.equal(db.chantiers().days(id).length, 1);
    assert.equal(db.chantiers().day(id, day).seconds, 4 * 3600);
    const legacy = db.chantiers().event(id, db.chantiers().token(id), {
      zone: project.zone, event: 'enter', at: day + 'T08:01:00+01:00',
    });
    assert.equal(legacy.status, 409);
  } finally { sync.stop(); }
});

test('sans devis déjà créé : pas de GPS sur adresse approximative, puis activation sans perdre l’historique', async () => {
  const client = db.createClient({ name: 'Client fictif existant' });
  const address = 'Rue Fictive 25, 1400 Nivelles';
  const validPoint = { address, lat: 50.62225, lon: 4.32225 };
  const badPoint = JSON.stringify({ ...validPoint, address: 'Autre rue' });
  const r = await request('/chantiers', { client, name: 'Existant', zone: 'Zone manuelle', address, jobsite_point: badPoint });
  const id = idFrom(r);
  const p = '/chantiers/' + id;
  assert.match(r.headers.get('location'), /gps=adresse/);
  assert.equal(db.chantiers().managed(id), undefined);
  const page = await request(p).then(r => r.text());
  assert.match(page, /Activer le pointage GPS/);
  assert.match(page, /Configurer le pointage Home Assistant/);
  assert.equal(db.chantiers().event(id, db.chantiers().token(id), {
    zone: 'Zone manuelle', event: 'enter', at: day + 'T09:00:00+01:00',
  }).status, 200);
  assert.match((await request(p + '/pointage-gps', { address, jobsite_point: badPoint })).headers.get('location'), /gps=adresse/);
  assert.equal(db.chantiers().managed(id), undefined);
  assert.equal((await request(p + '/pointage-gps', { address, jobsite_point: JSON.stringify(validPoint) })).status, 302);
  assert.equal(db.chantiers().managed(id).lat, validPoint.lat);
  assert.equal(db.chantiers().get(id).zone, 'Zone manuelle');
  assert.equal(db.chantiers().days(id).length, 1);
  assert.equal((await request(p + '/pointage-gps', { address, jobsite_point: JSON.stringify(validPoint) })).status, 409);
});
