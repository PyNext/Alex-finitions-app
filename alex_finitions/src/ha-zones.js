'use strict';

const { trackedEntity } = require('./chantier-gps');
const RADIUS = 80;
const WS_PATH = 'ws://supervisor/core/websocket';
const API_PATH = 'http://supervisor/core/api/';
const DEADLINE = 8000;

function connectSupervisor(token, WebSocketImpl = WebSocket) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocketImpl(WS_PATH);
    const pending = new Map();
    const handlers = new Map();
    let sequence = 0;
    let active = false;
    const handshake = setTimeout(fail, DEADLINE);
    function fail() {
      if (!active) reject(new Error('Home Assistant indisponible.'));
      active = false;
      clearTimeout(handshake);
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('Connexion Home Assistant interrompue.'));
      }
      pending.clear();
      handlers.clear();
      if (socket.readyState < 2) socket.close();
    }
    function command(payload, onEvent) {
      return new Promise((done, error) => {
        if (!active) return error(new Error('Home Assistant indisponible.'));
        const id = ++sequence;
        const timer = setTimeout(fail, DEADLINE);
        pending.set(id, { resolve: done, reject: error, timer });
        if (onEvent) handlers.set(id, onEvent);
        try { socket.send(JSON.stringify({ ...payload, id })); } catch { fail(); }
      });
    }
    const session = {
      get alive() { return active; },
      close: fail,
      async checkEntity(entityId) {
        const response = await fetch(API_PATH + 'states/' + encodeURIComponent(entityId), {
          headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(DEADLINE),
        });
        if (response.status === 404) return null;
        if (!response.ok) throw new Error('Entité Home Assistant indisponible.');
        return response.json();
      },
      command,
      async unsubscribe(id) {
        handlers.delete(id);
        await command({ type: 'unsubscribe_events', subscription: id });
      },
    };
    socket.addEventListener('close', fail);
    socket.addEventListener('error', fail);
    socket.addEventListener('message', ({ data }) => {
      let m;
      try { m = JSON.parse(data); } catch { return fail(); }
      if (m?.type === 'auth_required') {
        if (!active) socket.send(JSON.stringify({ type: 'auth', access_token: token }));
      } else if (m?.type === 'auth_ok') {
        clearTimeout(handshake);
        active = true;
        resolve(session);
      } else if (m?.type === 'auth_invalid') {
        fail();
      } else if (m?.type === 'event') {
        handlers.get(m.id)?.(m.event);
      } else if (m?.type === 'result' || m?.type === 'pong') {
        const p = pending.get(m.id);
        if (!p) return;
        clearTimeout(p.timer);
        pending.delete(m.id);
        if (m.success || m.type === 'pong') p.resolve({ id: m.id, result: m.result });
        else {
          handlers.delete(m.id);
          p.reject(new Error('Commande Home Assistant refusée.'));
        }
      }
    });
  });
}

function createZoneSync({ store, entity, connect }) {
  const target = trackedEntity(entity);
  let ws;
  const subscriptions = new Map();
  let stopped = false;
  let running;
  let rerun = false;
  let timer;
  function set(row, state, remoteId = row.remote_id, attempted = row.attempted) {
    store().managedState(row.id, state, remoteId, attempted);
  }
  async function unlisten(id) {
    const sub = subscriptions.get(id);
    subscriptions.delete(id);
    if (sub) await ws.unsubscribe(sub.id).catch(() => undefined);
  }
  async function sync() {
    if (!target || stopped) return;
    const rows = store().managedList().filter(r => !(r.closed && r.sync_state === 'closed' && !r.remote_id));
    if (!rows.length) return;
    if (!ws?.alive) {
      subscriptions.clear();
      ws = await connect();
      if (stopped) return ws.close();
    }
    await ws.command({ type: 'ping' });
    const { result: zones } = await ws.command({ type: 'zone/list' });
    if (!Array.isArray(zones)) throw new Error('Liste des zones invalide.');
    for (const row of rows) {
      if (stopped) return;
      try {
        const sameName = zones.filter(z => z.name === row.zone);
        const known = row.remote_id && zones.find(z => z.id === row.remote_id);
        if ((known && known.name !== row.zone) || sameName.length > 1 || (sameName.length && !row.attempted && !known)
          || (row.remote_id && !known && sameName.length)) {
          await unlisten(row.id);
          set(row, 'conflict');
          continue;
        }
        let zone = known || (row.attempted && !row.remote_id ? sameName[0] : null);
        const current = store().managed(row.id);
        if (!current || stopped) continue;
        if (current.closed || current.lat === null || current.lon === null) {
          await unlisten(row.id);
          if (zone) await ws.command({ type: 'zone/delete', zone_id: zone.id });
          set(row, current.closed ? 'closed' : 'address', null, false);
          continue;
        }
        const desired = { name: row.zone, latitude: current.lat, longitude: current.lon, radius: RADIUS, passive: true, icon: 'mdi:hammer' };
        if (!zone) {
          set(row, 'pending', null, true);
          ({ result: zone } = await ws.command({ type: 'zone/create', ...desired }));
          if (zone?.name !== row.zone || typeof zone.id !== 'string') throw new Error('Création de zone non confirmée.');
        }
        if (stopped) return;
        if (row.remote_id !== zone.id || row.sync_state !== 'active') set(row, 'pending', zone.id, true);
        if (zone.latitude !== desired.latitude || zone.longitude !== desired.longitude || zone.radius !== RADIUS || !zone.passive) {
          await unlisten(row.id);
          await ws.command({ type: 'zone/update', zone_id: zone.id, ...desired });
        }
        const zoneEntity = 'zone.' + row.zone;
        const zoneState = await ws.checkEntity(zoneEntity);
        // Match the exact auto-generated zone, not just an entity ID guessed from a client's name.
        if (zoneState?.attributes?.friendly_name !== row.zone || !zoneState.attributes.passive
          || zoneState.attributes.latitude !== desired.latitude || zoneState.attributes.longitude !== desired.longitude) {
          await unlisten(row.id);
          set(row, 'conflict', zone.id, true);
          continue;
        }
        if (!subscriptions.has(row.id)) {
          const s = await ws.command({
            type: 'subscribe_trigger',
            trigger: ['enter', 'leave'].map(event => ({ platform: 'zone', entity_id: target, zone: zoneEntity, event })),
          }, (message) => {
            const trigger = message?.variables?.trigger;
            if (stopped || trigger?.entity_id !== target || trigger.zone?.entity_id !== zoneEntity) return;
            // Keep pivots only; never save GPS or the full Home Assistant state.
            const at = trigger.to_state?.last_updated;
            if (typeof at === 'string') store().managedEvent(row.id, trigger.event, at);
          });
          subscriptions.set(row.id, s);
        }
        set(row, 'active', zone.id, true);
      } catch {
        if (stopped) return;
        const latest = store().managed(row.id);
        if (latest) set(latest, 'retry');
      }
    }
  }
  function kick() {
    if (stopped || !target) return Promise.resolve();
    if (running) { rerun = true; return running; }
    running = sync().catch(() => {
      if (!stopped) for (const row of store().managedList()) {
        if (row.sync_state !== 'closed' && row.sync_state !== 'address') set(row, 'retry');
      }
      ws?.close();
    }).finally(() => {
      running = null;
      if (rerun && !stopped) { rerun = false; void kick(); }
    });
    return running;
  }
  return {
    kick,
    start() { void kick(); timer = setInterval(kick, 30000); timer.unref(); },
    stop() { stopped = true; clearInterval(timer); ws?.close(); },
  };
}

module.exports = { createZoneSync, connectSupervisor };
