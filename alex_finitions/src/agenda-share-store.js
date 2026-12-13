'use strict';

const {createHash,timingSafeEqual}=require('node:crypto');
const validToken=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{43}$/.test(value);
const digest=value=>createHash('sha256').update(value).digest();
function createAgendaShareStore(sql) {
  sql.exec(`CREATE TABLE IF NOT EXISTS agenda_share_options(
    id INTEGER PRIMARY KEY CHECK(id=1), share TEXT, google TEXT
  ); INSERT OR IGNORE INTO agenda_share_options(id) VALUES(1);
    CREATE TABLE IF NOT EXISTS agenda_booking_mode (id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS agenda_booking_rates (
      id INTEGER PRIMARY KEY CHECK(id=1), hourly INTEGER NOT NULL, half INTEGER NOT NULL, day INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agenda_booking_requests (
      id INTEGER PRIMARY KEY, day TEXT NOT NULL, period TEXT NOT NULL CHECK(period IN ('journee','matin','apres-midi')), created INTEGER NOT NULL,
      details TEXT NOT NULL, fingerprint TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','closed'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS agenda_booking_one_confirmed ON agenda_booking_requests(day,period) WHERE status='confirmed';
    CREATE UNIQUE INDEX IF NOT EXISTS agenda_booking_one_pending ON agenda_booking_requests(day,period,fingerprint) WHERE status='pending';`);
  const columns=sql.prepare('PRAGMA table_info(agenda_booking_requests)').all();
  if(!columns.some(c=>c.name==='client_id'))sql.exec('ALTER TABLE agenda_booking_requests ADD COLUMN client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL');
  if(!columns.some(c=>c.name==='notice_state'))sql.exec("ALTER TABLE agenda_booking_requests ADD COLUMN notice_state TEXT NOT NULL DEFAULT ''");
  const read=sql.prepare('SELECT share,google FROM agenda_share_options WHERE id=1');
  return {
    read:()=>read.get(),
    bookingsEnabled:()=>Boolean(sql.prepare('SELECT enabled FROM agenda_booking_mode WHERE id=1').get()?.enabled),
    enableBookings:value=>sql.prepare('INSERT INTO agenda_booking_mode(id,enabled) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled').run(Number(value)),
    bookingRates:()=>sql.prepare('SELECT hourly,half,day FROM agenda_booking_rates WHERE id=1').get(),
    setBookingRates:({hourly,half,day})=>sql.prepare('INSERT INTO agenda_booking_rates(id,hourly,half,day) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET hourly=excluded.hourly, half=excluded.half, day=excluded.day').run(hourly,half,day),
    book:(day,period,created,details,fingerprint)=>sql.prepare('INSERT OR IGNORE INTO agenda_booking_requests(day,period,created,details,fingerprint) VALUES(?,?,?,?,?)').run(day,period,created,details,fingerprint),
    booking:key=>sql.prepare('SELECT * FROM agenda_booking_requests WHERE id=?').get(key),
    bookingList:()=>sql.prepare("SELECT * FROM agenda_booking_requests WHERE status!='closed' OR notice_state IN ('sending','failed','uncertain') ORDER BY status='pending' DESC, day, id DESC").all(),
    pendingBookings:()=>sql.prepare("SELECT count(*) AS n FROM agenda_booking_requests WHERE status='pending'").get().n,
    confirmedBookings:(from,to)=>sql.prepare("SELECT id,day,period FROM agenda_booking_requests WHERE day BETWEEN ? AND ? AND status='confirmed'").all(from,to),
    confirmBooking:key=>sql.prepare("UPDATE OR IGNORE agenda_booking_requests AS r SET status='confirmed' WHERE id=? AND status='pending' AND NOT EXISTS (       SELECT 1 FROM agenda_booking_requests other WHERE other.day=r.day AND other.status='confirmed'       AND (other.period='journee' OR r.period='journee' OR other.period=r.period)     )").run(key).changes,
    clientIdsByEmail:email=>sql.prepare('SELECT id FROM clients WHERE lower(trim(email))=lower(?) ORDER BY id LIMIT 2').all(email).map(row=>row.id),
    linkBooking:(key,client)=>sql.prepare('UPDATE agenda_booking_requests SET client_id=? WHERE id=?').run(client,key),
    closePending:key=>sql.prepare("UPDATE agenda_booking_requests SET status='closed',details='',fingerprint='' WHERE id=? AND status='pending'").run(key).changes,
    beginCancellation:key=>sql.prepare("UPDATE agenda_booking_requests SET status='closed',notice_state='sending',fingerprint='' WHERE id=? AND (status='confirmed' OR (status='closed' AND notice_state='failed'))").run(key).changes,
    settleCancellation:(key,state)=>sql.prepare("UPDATE agenda_booking_requests SET notice_state=?,details=CASE WHEN ?='sent' THEN '' ELSE details END WHERE id=? AND status='closed' AND notice_state='sending'").run(state,state,key).changes,

    recentBookings:since=>sql.prepare("SELECT count(*) AS n FROM agenda_booking_requests WHERE created>=?").get(since).n,
    setShare:value=>sql.prepare('UPDATE agenda_share_options SET share=? WHERE id=1').run(value),
    setGoogle:value=>sql.prepare('UPDATE agenda_share_options SET google=? WHERE id=1').run(value),
    clearGoogle:()=>sql.prepare('UPDATE agenda_share_options SET google=NULL,share=NULL WHERE id=1').run(),
  };
}
function matchesToken(value,expected) {
  return validToken(value)&&validToken(expected)&&timingSafeEqual(digest(value),digest(expected));
}
module.exports={createAgendaShareStore,matchesToken};
