'use strict';

// Ces tables ne contiennent que des devis d'essai, jamais des données clients.
const { createHash, randomBytes }=require('node:crypto');
const { summarize, addDays, todayISO }=require('./format');

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const consent='J’ai lu et j’accepte le devis et ses conditions générales (essai sans engagement).';

function signatureDemoStore(db,{now=Date.now,readLocalTime}={}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS demo_signature_offers (
      id INTEGER PRIMARY KEY,
      token_hash TEXT UNIQUE NOT NULL,
      quote BLOB NOT NULL,
      terms BLOB NOT NULL,
      quote_hash TEXT NOT NULL,
      terms_hash TEXT NOT NULL,
      total_cents INTEGER NOT NULL,
      deposit_cents INTEGER NOT NULL,
      expires_ms INTEGER NOT NULL,
      signed_ms INTEGER,
      signatory TEXT,
      consent TEXT,
      remind_ms INTEGER,
      revoked INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS demo_deposit_drafts (
      offer_id INTEGER PRIMARY KEY REFERENCES demo_signature_offers(id),
      amount_cents INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'a_verifier',
      invoice_number TEXT,
      sent_ms INTEGER
    );
  `);
  const hashToken=token=>typeof token==='string' && /^[a-f0-9]{64}$/.test(token)?digest(token):'';
  const get=token=>db.prepare('SELECT * FROM demo_signature_offers WHERE token_hash=?').get(hashToken(token));
  function lookup(token) {
    const o=get(token);
    const until=o?.signed_ms===null?o?.expires_ms:(o?.signed_ms??0)+7*86400000;
    return o&&!o.revoked&&until>now()?o:null;
  }
  return {
    create({ lines,quote,terms,expiresMs,eligible }) {
      if(eligible!==true||!Buffer.isBuffer(quote)||!Buffer.isBuffer(terms)||!terms.length||!Number.isSafeInteger(expiresMs)||expiresMs<=now())throw Error('Données de test incomplètes ou acompte non applicable');
      const totals=summarize(lines);
      if(!Number.isSafeInteger(totals.tvac)||totals.acompte<1)throw Error('Total non valable');
      const token=randomBytes(32).toString('hex');
      const id=db.prepare(`INSERT INTO demo_signature_offers(token_hash,quote,terms,quote_hash,terms_hash,total_cents,deposit_cents,expires_ms)
        VALUES(?,?,?,?,?,?,?,?)`).run(hashToken(token),quote,terms,digest(quote),digest(terms),totals.tvac,totals.acompte,expiresMs).lastInsertRowid;
      return {id,token};
    },
    lookup,
    countActive(){return db.prepare('SELECT COUNT(*) AS n FROM demo_signature_offers WHERE revoked=0 AND expires_ms>?').get(now()).n;},
    complete(id) { return db.prepare("UPDATE demo_deposit_drafts SET status='essai_termine' WHERE offer_id=? AND status='a_verifier'").run(id).changes; },
    reminder(id) {return db.prepare(`SELECT d.*, o.total_cents,o.signatory
      FROM demo_deposit_drafts d JOIN demo_signature_offers o ON o.id=d.offer_id WHERE d.offer_id=?`).get(id);},
    sign(token,body) {
      const o=lookup(token);
      if(!o)return {status:404};
      if(o.signed_ms!==null)return {status:409};
      const signatory=typeof body.name==='string'?body.name.trim():'';
      if(signatory.length<2||signatory.length>150||/[\x00-\x1f\x7f]/.test(signatory)||body.accept!=='yes'
        || body.quote_hash!==o.quote_hash||body.terms_hash!==o.terms_hash)return {status:400};
      const signed=now();
      const tomorrow=addDays(todayISO(new Date(signed)),1);
      const due=readLocalTime(tomorrow,'08:30',null);
      const changed=db.prepare(`UPDATE demo_signature_offers SET signed_ms=?,signatory=?,consent=?,remind_ms=?
        WHERE id=? AND signed_ms IS NULL AND expires_ms>? AND revoked=0`).run(signed,signatory,consent,due,o.id,signed).changes;
      return {status:changed?204:409};
    },
    revoke(id) { return db.prepare('UPDATE demo_signature_offers SET revoked=1 WHERE id=? AND signed_ms IS NULL').run(id).changes; },
    tick() {
      return db.prepare(`INSERT INTO demo_deposit_drafts (offer_id,amount_cents)
         SELECT id,deposit_cents FROM demo_signature_offers WHERE signed_ms IS NOT NULL AND revoked=0 AND remind_ms<=?
         ON CONFLICT(offer_id) DO NOTHING`).run(now()).changes;
    },
    reminders() {return db.prepare("SELECT offer_id,amount_cents,status,invoice_number,sent_ms FROM demo_deposit_drafts WHERE status='a_verifier' ORDER BY offer_id").all();},
  };
}
module.exports={signatureDemoStore,consent};
