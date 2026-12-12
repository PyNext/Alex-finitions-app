'use strict';

const {createHash,timingSafeEqual}=require('node:crypto');
const validToken=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{43}$/.test(value);
const digest=value=>createHash('sha256').update(value).digest();
function createAgendaShareStore(sql) {
  sql.exec(`CREATE TABLE IF NOT EXISTS agenda_share_options(
    id INTEGER PRIMARY KEY CHECK(id=1), share TEXT, google TEXT
  ); INSERT OR IGNORE INTO agenda_share_options(id) VALUES(1);`);
  const read=sql.prepare('SELECT share,google FROM agenda_share_options WHERE id=1');
  return {
    read:()=>read.get(),
    setShare:value=>sql.prepare('UPDATE agenda_share_options SET share=? WHERE id=1').run(value),
    setGoogle:value=>sql.prepare('UPDATE agenda_share_options SET google=? WHERE id=1').run(value),
    clearGoogle:()=>sql.prepare('UPDATE agenda_share_options SET google=NULL,share=NULL WHERE id=1').run(),
  };
}
function matchesToken(value,expected) {
  return validToken(value)&&validToken(expected)&&timingSafeEqual(digest(value),digest(expected));
}
module.exports={createAgendaShareStore,matchesToken};
