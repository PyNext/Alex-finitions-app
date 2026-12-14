'use strict';

const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const { isValidISODate } = require('./format');
const { createAgendaShareStore } = require('./agenda-share-store');
const { createAgendaStore } = require('./agenda');
const { signatureDemoStore } = require('./signature-demo-store');
const { createPlanningEstimateStore } = require('./planning-estimate');
const { createInvoiceSettings } = require('./invoice-settings');
const { createProjectBilling, migrateInvoiceQuote } = require('./project-billing');
const { migrateInvoiceLineRates } = require('./reverse-vat');
const { installChantierReferences, createWithChantierReference } = require('./chantier-reference');

const ZONE = 'Europe/Brussels';
const RATE_CENTS = 4500;
const MARGIN = 15;
const DEFAULT_PEOPLE = 2;
const PURCHASE_VAT = 21;
const STOCK = 'Stock Alexandre';
const MINUTE = 60_000;
const brussels = new Intl.DateTimeFormat('sv-SE', {
  timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
function localStamp(ms) { return brussels.format(ms); }
function dayKey(ms = Date.now()) { return localStamp(ms).slice(0, 10); }
function adjacentDay(key, offset) {
  // Arithmetic on the calendar date, not on a Brussels timestamp (DST).
  return new Date(Date.parse(key + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
}
function timeLabel(ms) { return ms == null ? '' : localStamp(ms).slice(11); }
function zoneKey(zone) { return zone.trim().normalize('NFC').toLocaleLowerCase('fr-BE'); }

function readEventTime(at, now) {
  if (at == null || at === '') return now;
  const canParse = typeof at === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(at)
    && isValidISODate(at.slice(0, 10)) && Number(at.slice(11, 13)) < 24;
  if (!canParse && typeof at !== 'number') return null;
  const ms = canParse ? Date.parse(at) : at;
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > now + MINUTE || dayKey(ms) > dayKey(now)) return null;
  return ms;
}

function readLocalTime(date, time, original) {
  if (!time) return null;
  if (!/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(time)) return NaN;
  const full = time.length === 5 ? time + ':00' : time;
  if (original != null && dayKey(original) === date && timeLabel(original) === full) return original;
  // Brussels uses UTC+01 and UTC+02. Validate the round-trip to reject the
  // skipped spring hour. For the repeated autumn hour, choose the first.
  const wall = Date.parse(date + 'T' + full + 'Z');
  for (const h of [2, 1]) {
    const ms = wall - h * 60 * MINUTE;
    if (localStamp(ms) === date + ' ' + full) return ms;
  }
  return NaN;
}

function aggregate(events) {
  let arrival = null;
  let departure = null;
  let lastExit = null;
  let pause = 0;
  let provenance = '';
  for (const { event, at_ms: at } of events) {
    if (event === 'enter') {
      if (arrival === null) {
        arrival = at;
        departure = null;
        provenance = 'Home Assistant — première arrivée';
      }
      if (lastExit !== null) {
        const gap = at - lastExit;
        if (gap >= 5 * MINUTE && gap <= 720 * MINUTE) pause += gap / MINUTE;
        lastExit = null;
      }
    } else {
      departure = at;
      lastExit = at;
      provenance = arrival === null ? 'Home Assistant — sortie sans arrivée' : 'Home Assistant — dernière sortie';
    }
  }
  return { arrival, departure, pause, people: null, note: '', provenance };
}

function equalToken(expected, supplied) {
  if (typeof supplied !== 'string' || !/^[a-f0-9]{64}$/.test(supplied)) return false;
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(supplied, 'hex'));
}

function createChantierStore(sql, transaction) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS chantiers (
      id INTEGER PRIMARY KEY,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
      quote_id INTEGER UNIQUE REFERENCES quotes(id) ON DELETE RESTRICT,
      name TEXT NOT NULL,
      address TEXT NOT NULL,
      zone TEXT NOT NULL,
      zone_key TEXT NOT NULL UNIQUE,
      token TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS chantier_managed_zones (
      chantier_id INTEGER PRIMARY KEY REFERENCES chantiers(id) ON DELETE CASCADE,
      lat REAL,
      lon REAL,
      remote_id TEXT,
      attempted INTEGER NOT NULL DEFAULT 0,
      sync_state TEXT NOT NULL DEFAULT 'pending'
    );
    CREATE INDEX IF NOT EXISTS idx_chantiers_client ON chantiers(client_id);
    CREATE TABLE IF NOT EXISTS chantier_days (
      chantier_id INTEGER NOT NULL REFERENCES chantiers(id) ON DELETE CASCADE,
      day TEXT NOT NULL,
      edits TEXT NOT NULL DEFAULT '{}',
      PRIMARY KEY (chantier_id, day)
    );
    CREATE TABLE IF NOT EXISTS chantier_labor_rates (
      chantier_id INTEGER PRIMARY KEY REFERENCES chantiers(id) ON DELETE CASCADE,
      rate_cents INTEGER NOT NULL CHECK (rate_cents BETWEEN 0 AND 999999)
    );
    CREATE TABLE IF NOT EXISTS chantier_crew_defaults (
      chantier_id INTEGER PRIMARY KEY REFERENCES chantiers(id) ON DELETE CASCADE,
      people INTEGER NOT NULL CHECK (people BETWEEN 1 AND 99)
    );
    CREATE TABLE IF NOT EXISTS chantier_day_crew (
      chantier_id INTEGER NOT NULL, day TEXT NOT NULL,
      people INTEGER NOT NULL CHECK (people BETWEEN 1 AND 99),
      PRIMARY KEY (chantier_id, day),
      FOREIGN KEY (chantier_id, day) REFERENCES chantier_days(chantier_id, day) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS chantier_events (
      chantier_id INTEGER NOT NULL,
      day TEXT NOT NULL,
      at_ms INTEGER NOT NULL,
      event TEXT NOT NULL CHECK (event IN ('enter','leave')),
      PRIMARY KEY (chantier_id, day, at_ms, event),
      FOREIGN KEY (chantier_id, day) REFERENCES chantier_days(chantier_id, day) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS chantier_expenses (
      id INTEGER PRIMARY KEY,
      chantier_id INTEGER NOT NULL REFERENCES chantiers(id) ON DELETE CASCADE,
      day TEXT NOT NULL,
      description TEXT NOT NULL,
      quantity_milli INTEGER NOT NULL CHECK (quantity_milli > 0),
      supplier TEXT NOT NULL,
      invoice_number TEXT NOT NULL,
      reference TEXT NOT NULL,
      net_cents INTEGER NOT NULL CHECK (net_cents >= 0),
      payment TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('facture','stock')),
      source TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chantier_expenses ON chantier_expenses(chantier_id, day);
    CREATE TABLE IF NOT EXISTS chantier_expense_photos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      expense_id INTEGER NOT NULL REFERENCES chantier_expenses(id) ON DELETE CASCADE,
      mime TEXT NOT NULL CHECK (mime IN ('image/jpeg','image/png','image/webp','image/heic')),
      data BLOB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chantier_expense_photos ON chantier_expense_photos(expense_id);
  `);

  migrateInvoiceQuote(sql, transaction);
  migrateInvoiceLineRates(sql, transaction);
  installChantierReferences(sql, transaction);
  const archived = `EXISTS(SELECT 1 FROM invoices i WHERE i.quote_id=p.quote_id AND i.status IN ('validee','payee'))
    OR EXISTS(SELECT 1 FROM chantier_bills b JOIN invoices i ON i.id=b.invoice_id
      WHERE b.chantier_id=p.id AND b.kind='finale' AND i.status IN ('validee','payee'))`;
  const joined = `SELECT p.id, p.name, p.address, p.zone, p.client_id, p.quote_id,
      c.name AS client_name, q.number AS quote_number, m.sync_state AS managed_state,
      CASE WHEN r.sequence IS NOT NULL THEN printf('C%02d%02d', r.year % 100, r.sequence) END AS reference,
      COALESCE(crew.people, ${DEFAULT_PEOPLE}) AS default_people,
      COALESCE(rate.rate_cents, ${RATE_CENTS}) AS rate_cents,
      CASE WHEN ${archived} THEN 1 ELSE 0 END AS archived
    FROM chantiers p JOIN clients c ON c.id = p.client_id LEFT JOIN quotes q ON q.id = p.quote_id
    LEFT JOIN chantier_references r ON r.chantier_id = p.id
    LEFT JOIN chantier_managed_zones m ON m.chantier_id = p.id
    LEFT JOIN chantier_crew_defaults crew ON crew.chantier_id=p.id
    LEFT JOIN chantier_labor_rates rate ON rate.chantier_id=p.id`;
  const managedSQL = `SELECT p.id, p.zone, p.address, p.quote_id, m.lat, m.lon, m.remote_id, m.attempted, m.sync_state,
      CASE WHEN q.status = 'refuse' OR ${archived} THEN 1 ELSE 0 END AS closed
      FROM chantier_managed_zones m JOIN chantiers p ON p.id = m.chantier_id LEFT JOIN quotes q ON q.id = p.quote_id`;
  // Keep the manual webhook's zone name intact. Only the HA-owned zone gets this
  // separate stable name so syncing never claims a manually configured zone.
  function managedZoneName(row) {
    if (!row || row.quote_id !== null) return row;
    const token = sql.prepare('SELECT token FROM chantiers WHERE id = ?').get(row.id).token;
    const suffix = createHash('sha256').update('batibot-managed-standalone:' + token).digest('hex').slice(0, 16);
    return { ...row, zone: 'batibot_chantier_' + row.id + '_' + suffix };
  }
  function overnightExit(previous, current) {
    if (!previous || !current) return null;
    const enter = previous.events.at(-1);
    const leave = current.events[0];
    if (enter?.event !== 'enter' || leave?.event !== 'leave' || leave.at_ms <= enter.at_ms) return null;
    const later = current.edits;
    // Leave next-day times alone if the user has already corrected them.
    // Corrections on the arrival day override the combined times in dayView.
    if ('arrival' in later || 'departure' in later) return null;
    return leave;
  }
  const defaultPeople = id => sql.prepare('SELECT people FROM chantier_crew_defaults WHERE chantier_id=?').get(id)?.people ?? DEFAULT_PEOPLE;
  function calculateDay(key, lookup, fallback=DEFAULT_PEOPLE) {
    const current = lookup(key) || { day: key, edits: {}, events: [], basePeople: fallback };
    const previous = lookup(adjacentDay(key, -1));
    const next = lookup(adjacentDay(key, 1));
    const incoming = overnightExit(previous, current);
    const outgoing = overnightExit(current, next);
    const events = incoming ? current.events.slice(1) : [...current.events];
    if (outgoing) events.push(outgoing);
    return dayView(current, events);
  }
  function readRows(id, from, to) {
    const range = from ? ' AND day BETWEEN ? AND ?' : '';
    const args = from ? [id, from, to] : [id];
    const dayRange=from ? ' AND d.day BETWEEN ? AND ?' : '';
    const byDay = new Map(sql.prepare(`SELECT d.day,d.edits,COALESCE(crew.people,${DEFAULT_PEOPLE}) AS basePeople
      FROM chantier_days d LEFT JOIN chantier_day_crew crew ON crew.chantier_id=d.chantier_id AND crew.day=d.day
      WHERE d.chantier_id=?` + dayRange + ' ORDER BY d.day DESC').all(...args).map(row => [row.day, { ...row, edits: JSON.parse(row.edits), events: [] }]));
    for (const e of sql.prepare('SELECT day, at_ms, event FROM chantier_events WHERE chantier_id = ?' + range
      + ' ORDER BY day, at_ms, event').all(...args)) {
      byDay.get(e.day)?.events.push(e);
    }
    return byDay;
  }
  function dayView(row, events) {
    const auto = aggregate(events);
    const edits = row.edits;
    const effective = { ...auto, ...edits };
    const durationMs = effective.arrival != null && effective.departure != null
      ? Math.max(0, effective.departure - effective.arrival) : 0;
    const people = effective.people ?? row.basePeople;
    const last = events.at(-1);
    return { day: row.day, auto, edits, ...effective, people, basePeople:row.basePeople, durationMs, seconds: durationMs / 1000,
      departureDay: effective.departure == null ? row.day : dayKey(effective.departure),
      visible: events.length > 0 || Object.keys(edits).length > 0,
      revision: createHash('sha256').update(JSON.stringify([row.edits, auto, events.length, last, row.basePeople])).digest('hex') };
  }
  function day(id, key) {
    const rows = readRows(id, adjacentDay(key, -1), adjacentDay(key, 1));
    return calculateDay(key, k => rows.get(k),rows.has(key)?DEFAULT_PEOPLE:defaultPeople(id));
  }
  function ensureDay(id,key) {
    const inserted=sql.prepare('INSERT OR IGNORE INTO chantier_days (chantier_id,day) VALUES (?,?)').run(id,key);
    if(inserted.changes) sql.prepare('INSERT INTO chantier_day_crew VALUES (?,?,?)').run(id,key,defaultPeople(id));
  }
  function writeEvent(id, kind, at) {
    const key = dayKey(at);
    return transaction(() => {
      ensureDay(id,key);
      const { changes } = sql.prepare('INSERT OR IGNORE INTO chantier_events VALUES (?, ?, ?, ?)').run(id, key, at, kind);
      return { status: 200, day: key, duplicate: changes === 0 };
    }, true);
  }
  function expense(id, expenseId) {
    return sql.prepare('SELECT * FROM chantier_expenses WHERE chantier_id = ? AND id = ?').get(id, expenseId);
  }
  const store = {
    agenda: createAgendaStore(sql),
    agendaShare: createAgendaShareStore(sql),
    signatureDemo: signatureDemoStore(sql,{readLocalTime}),
    planningEstimate: createPlanningEstimateStore(sql),
    invoiceSettings: createInvoiceSettings(sql),
    list: () => sql.prepare(joined + ' ORDER BY p.id DESC').all(),
    get: (id) => sql.prepare(joined + ' WHERE p.id = ?').get(id),
    forClient: (id) => sql.prepare(joined + ' WHERE p.client_id = ? ORDER BY p.id DESC').all(id),
    forQuote: (id) => sql.prepare(joined + ' WHERE p.quote_id = ?').get(id),
    hasZone: (zone) => Boolean(sql.prepare('SELECT 1 FROM chantiers WHERE zone_key = ?').get(zoneKey(zone))),
    create(p, now = Date.now()) {
      return createWithChantierReference(sql, Number(dayKey(now).slice(0, 4)), () => Number(sql.prepare(`INSERT INTO chantiers (client_id, quote_id, name, address, zone, zone_key, token)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(p.client, p.quote, p.name, p.address, p.zone, zoneKey(p.zone), randomBytes(32).toString('hex')).lastInsertRowid));
    },
    rename(id, name) {
      if (typeof name !== 'string' || name !== name.trim() || !name || name.length > 120 || /[\x00-\x1f\x7f]/.test(name)) return false;
      return sql.prepare('UPDATE chantiers SET name = ? WHERE id = ?').run(name, id).changes === 1;
    },
    managed: (id) => managedZoneName(sql.prepare(managedSQL + ' WHERE p.id = ?').get(id)),
    managedList: () => sql.prepare(managedSQL).all().map(managedZoneName),
    saveManaged(id, point, address) {
      sql.prepare(`INSERT INTO chantier_managed_zones (chantier_id, lat, lon) VALUES (?, ?, ?)
        ON CONFLICT(chantier_id) DO UPDATE SET
          sync_state = CASE WHEN lat IS NOT excluded.lat OR lon IS NOT excluded.lon THEN 'pending' ELSE sync_state END,
          lat = excluded.lat, lon = excluded.lon`).run(id, point?.lat ?? null, point?.lon ?? null);
      if (address) sql.prepare('UPDATE chantiers SET address = ? WHERE id = ?').run(address, id);
    },
    managedState(id, state, remoteId, attempted) {
      sql.prepare('UPDATE chantier_managed_zones SET sync_state = ?, remote_id = ?, attempted = ? WHERE chantier_id = ?')
        .run(state, remoteId, Number(attempted), id);
    },
    token: (id) => sql.prepare('SELECT token FROM chantiers WHERE id = ?').get(id)?.token,
    event(id, token, body, now = Date.now()) {
      const row = sql.prepare('SELECT token, zone_key FROM chantiers WHERE id = ?').get(id);
      if (!row || !equalToken(row.token, token)) return { status: 401, error: 'Clé de pointage invalide.' };
      if (typeof body.zone !== 'string' || body.zone.length > 120 || zoneKey(body.zone) !== row.zone_key) {
        return { status: 400, error: 'La zone ne correspond pas au chantier.' };
      }
      if (body.event !== 'enter' && body.event !== 'leave') return { status: 400, error: 'Utilise enter ou leave.' };
      const at = readEventTime(body.at, now);
      if (at == null) return { status: 400, error: 'Heure invalide ou future. Utilise ISO 8601 avec fuseau.' };
      const project = sql.prepare(joined + ' WHERE p.id=?').get(id);
      if (project?.archived) return { status: 409, error: 'Le pointage est arrêté pour ce chantier.' };
      const managed = sql.prepare(managedSQL + ' WHERE p.id = ?').get(id);
      if (managed && (managed.closed || managed.lat === null || managed.lon === null)) {
        return { status: 409, error: 'Le pointage est arrêté pour ce chantier.' };
      }
      if (managed?.quote_id === null && managed.sync_state === 'active') {
        return { status: 409, error: 'Cette zone est maintenant gérée par le pointage GPS automatique.' };
      }
      return writeEvent(id, body.event, at);
    },
    managedEvent(id, type, at, now = Date.now()) {
      if (type !== 'enter' && type !== 'leave') return false;
      const timestamp = readEventTime(at, now);
      const managed = sql.prepare(managedSQL + ' WHERE p.id = ?').get(id);
      if (!managed || managed.closed || managed.sync_state !== 'active' || timestamp == null) return false;
      writeEvent(id, type, timestamp);
      return true;
    },
    day,
    setLaborRate(id, rateCents) {
      if (!Number.isInteger(rateCents) || rateCents < 0 || rateCents > 999999) return false;
      return sql.prepare(`INSERT INTO chantier_labor_rates VALUES (?, ?)
        ON CONFLICT(chantier_id) DO UPDATE SET rate_cents=excluded.rate_cents`).run(id, rateCents).changes === 1;
    },
    setDefaultPeople(id,count) {
      if(!Number.isInteger(count)||count<1||count>99)return false;
      return sql.prepare(`INSERT INTO chantier_crew_defaults VALUES (?,?)
        ON CONFLICT(chantier_id) DO UPDATE SET people=excluded.people`).run(id,count).changes===1;
    },
    adjustDayPeople(id,key,delta,expected) {
      return transaction(()=>{
        const current=day(id,key), next=current.people+delta;
        if(!current.visible)return 'missing';
        if(current.people!==expected)return 'stale';
        if(![-1,1].includes(delta)||next<1||next>99)return 'limit';
        sql.prepare(`UPDATE chantier_days SET edits=json_set(edits,'$.people',?) WHERE chantier_id=? AND day=?`)
          .run(next,id,key);
        return 'saved';
      },true);
    },
    days(id) {
      const rows = readRows(id);
      return [...rows.keys()].map(key => calculateDay(key, k => rows.get(k))).filter(d => d.visible);
    },
    saveDay(id, key, edits) {
      return transaction(()=>{
        ensureDay(id,key);
        return sql.prepare('UPDATE chantier_days SET edits=? WHERE chantier_id=? AND day=?').run(JSON.stringify(edits),id,key);
      },true);
    },
    expense,
    bookedPurchaseTotal(from, through) {
      // The purchase date is stored, not the bank payment date. Stock is not a new purchase.
      return sql.prepare(`SELECT COALESCE(SUM(net_cents), 0) AS cents, COUNT(*) AS count
        FROM chantier_expenses WHERE kind = 'facture' AND day BETWEEN ? AND ?`).get(from, through);
    },
    expenses(id) {
      return sql.prepare(`SELECT e.*, (SELECT count(*) FROM chantier_expense_photos p WHERE p.expense_id = e.id) AS photo_count
        FROM chantier_expenses e WHERE e.chantier_id = ? ORDER BY e.day DESC, e.id DESC`).all(id);
    },
    saveExpense(id, expenseId, e) {
      const fields = [e.day, e.description, e.quantity, e.supplier, e.invoice, e.reference, e.net, e.payment, e.kind, e.source];
      if (expenseId) return sql.prepare(`UPDATE chantier_expenses SET day = ?, description = ?, quantity_milli = ?,
        supplier = ?, invoice_number = ?, reference = ?, net_cents = ?, payment = ?, kind = ?, source = ?
        WHERE chantier_id = ? AND id = ?`).run(...fields, id, expenseId).changes;
      return sql.prepare(`INSERT INTO chantier_expenses (day, description, quantity_milli, supplier, invoice_number,
        reference, net_cents, payment, kind, source, chantier_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...fields, id).lastInsertRowid;
    },
    expensePhotos(id, expenseId) {
      return sql.prepare(`SELECT p.id FROM chantier_expense_photos p JOIN chantier_expenses e ON e.id = p.expense_id
        WHERE e.chantier_id = ? AND e.id = ? ORDER BY p.id`).all(id, expenseId);
    },
    expensePhoto(id, expenseId, photoId) {
      return sql.prepare(`SELECT p.mime, p.data FROM chantier_expense_photos p JOIN chantier_expenses e ON e.id = p.expense_id
        WHERE e.chantier_id = ? AND e.id = ? AND p.id = ?`).get(id, expenseId, photoId);
    },
    updateExpensePhotos(id, expenseId, remove, photos) {
      const del = sql.prepare(`DELETE FROM chantier_expense_photos
        WHERE id = ? AND expense_id = (SELECT id FROM chantier_expenses WHERE id = ? AND chantier_id = ?)`);
      for (const photoId of remove) del.run(photoId, expenseId, id);
      const add = sql.prepare(`INSERT INTO chantier_expense_photos (expense_id, mime, data)
        SELECT id, ?, ? FROM chantier_expenses WHERE id = ? AND chantier_id = ?`);
      for (const { mime, buffer } of photos) add.run(mime, buffer, expenseId, id);
    },
    deleteExpense: (id, expenseId) => sql.prepare('DELETE FROM chantier_expenses WHERE chantier_id = ? AND id = ?').run(id, expenseId).changes,
  };
  store.billing = createProjectBilling(sql, transaction, () => store);
  return store;
}

function totals(days, expenses, rateCents = RATE_CENTS) {
  const billableMs = days.reduce((sum, d) => sum + d.durationMs * d.people, 0);
  const hours = billableMs / 3600000;
  const labor = Math.round(billableMs * rateCents / 3600000);
  const materials = expenses.reduce((sum, e) => sum + e.net_cents, 0);
  const margin = Math.round(materials * MARGIN / 100);
  return { hours, labor, materials, margin, billable: labor + materials + margin };
}
function purchaseVat(net) { return Math.round(net * PURCHASE_VAT / 100); }

module.exports = {
  createChantierStore, totals, purchaseVat, dayKey, adjacentDay, timeLabel, readLocalTime, aggregate,
  RATE_CENTS, MARGIN, DEFAULT_PEOPLE, PURCHASE_VAT, STOCK,
};
