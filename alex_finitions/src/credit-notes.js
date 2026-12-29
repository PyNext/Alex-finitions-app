'use strict';

const { DatabaseSync } = require('node:sqlite');
const { summarize, percentOf, isValidISODate, todayISO } = require('./format');
const { invoiceBankHash, invoiceNumberKeys } = require('./bank-references');
const { readPurchaseVat } = require('./dashboard');

const historicalSaleSchema=`(
  bank_id INTEGER PRIMARY KEY REFERENCES cashflow_movements(id) ON DELETE RESTRICT,
  sale_key TEXT NOT NULL, journal TEXT NOT NULL, sequence INTEGER NOT NULL,
  sale_day TEXT NOT NULL, cents INTEGER NOT NULL CHECK(cents>0)
)`;
const hasLegacySaleConstraint=sql=>sql.prepare("PRAGMA index_list('bank_octopus_sale_matches')").all().some(i=>i.origin==='u');
const saleBalanceSql=`SELECT os.sale_key,SUM(m.cents) AS linked,MIN(os.cents) AS total,MAX(os.cents) AS max_total,
  MIN(os.sale_day) AS day,MAX(os.sale_day) AS last_day
  FROM bank_octopus_sale_matches os JOIN cashflow_movements m ON m.id=os.bank_id`;

function historicalLocalIndex(sql) {
  const local=new Map();
  const lines=sql.prepare('SELECT * FROM invoice_lines WHERE invoice_id=?');
  for(const inv of sql.prepare("SELECT id,number,date FROM invoices WHERE status IN ('validee','payee') AND number IS NOT NULL").all()) {
    const found={...inv,cents:summarize(lines.all(inv.id)).tvac};
    for(const key of invoiceNumberKeys(inv.number)) {
      if(!local.has(key))local.set(key,[]);
      local.get(key).push(found);
    }
  }
  return local;
}
function localHistoricalInvoice(sale,local) {
  const candidates=sale.numberKeys.flatMap(key=>local.get(key)||[]);
  return candidates.find(i=>i.date===sale.day&&i.cents===sale.cents);
}
function creditStore(file) {
  function withDb(fn) {
    const sql = new DatabaseSync(file);
    try {
      sql.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
        CREATE TABLE IF NOT EXISTS invoice_credit_notes (
          id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL REFERENCES invoices(id),
          number TEXT NOT NULL UNIQUE, year INTEGER NOT NULL, seq INTEGER NOT NULL,
          date TEXT NOT NULL, reason TEXT NOT NULL, base6 INTEGER NOT NULL, base21 INTEGER NOT NULL, base0 INTEGER NOT NULL DEFAULT 0,
          vat6 INTEGER NOT NULL, vat21 INTEGER NOT NULL, token TEXT NOT NULL UNIQUE,
          UNIQUE(year,seq));
        CREATE INDEX IF NOT EXISTS invoice_credit_notes_invoice ON invoice_credit_notes(invoice_id);
        CREATE TABLE IF NOT EXISTS invoice_credit_refunds (
          id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL REFERENCES invoices(id),
          date TEXT NOT NULL, cents INTEGER NOT NULL CHECK(cents>0), token TEXT NOT NULL UNIQUE);
        CREATE TABLE IF NOT EXISTS invoice_credit_settlements (
          invoice_id INTEGER PRIMARY KEY REFERENCES invoices(id), cents INTEGER NOT NULL, htva INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS invoice_receipts (
          id INTEGER PRIMARY KEY,invoice_id INTEGER NOT NULL REFERENCES invoices(id),
          bank_id INTEGER UNIQUE REFERENCES cashflow_movements(id) ON DELETE RESTRICT,
          date TEXT NOT NULL,cents INTEGER NOT NULL CHECK(cents>0),htva INTEGER NOT NULL CHECK(htva>=0)
        );
        CREATE INDEX IF NOT EXISTS invoice_receipts_invoice ON invoice_receipts(invoice_id);
        CREATE TABLE IF NOT EXISTS bank_receipt_explanations (
          bank_id INTEGER PRIMARY KEY REFERENCES cashflow_movements(id) ON DELETE RESTRICT,
          category TEXT NOT NULL,note TEXT NOT NULL,mime TEXT,document BLOB
        );
        CREATE TABLE IF NOT EXISTS bank_octopus_sale_matches ${historicalSaleSchema};
      `);
      if (!sql.prepare('PRAGMA table_info(invoice_credit_notes)').all().some(col=>col.name==='base0')) {
        sql.exec('ALTER TABLE invoice_credit_notes ADD COLUMN base0 INTEGER NOT NULL DEFAULT 0');
      }
      if (hasLegacySaleConstraint(sql)) {
        sql.exec('BEGIN IMMEDIATE');
        try {
          if (hasLegacySaleConstraint(sql)) sql.exec(`
            ALTER TABLE bank_octopus_sale_matches RENAME TO bank_octopus_sale_matches_legacy;
            CREATE TABLE bank_octopus_sale_matches ${historicalSaleSchema};
            INSERT INTO bank_octopus_sale_matches SELECT * FROM bank_octopus_sale_matches_legacy;
            DROP TABLE bank_octopus_sale_matches_legacy;
          `);
          sql.exec('COMMIT');
        } catch (error) { sql.exec('ROLLBACK'); throw error; }
      }
      sql.exec('CREATE INDEX IF NOT EXISTS bank_octopus_matches_sale ON bank_octopus_sale_matches(sale_key)');
      return fn(sql);
    } finally { sql.close(); }
  }
  function transaction(fn) {
    return withDb((sql) => {
      sql.exec('BEGIN IMMEDIATE');
      try { const result = fn(sql); sql.exec('COMMIT'); return result; }
      catch (error) { sql.exec('ROLLBACK'); throw error; }
    });
  }
  function snapshot(sql, invoice, totals) {
    const notes = sql.prepare('SELECT * FROM invoice_credit_notes WHERE invoice_id=? ORDER BY id DESC').all(invoice.id)
      .map(n => ({...n, tvac:n.base0+n.base6+n.base21+n.vat6+n.vat21}));
    const refunds = sql.prepare('SELECT id,date,cents FROM invoice_credit_refunds WHERE invoice_id=? ORDER BY date DESC,id DESC').all(invoice.id);
    const receipts=sql.prepare('SELECT * FROM invoice_receipts WHERE invoice_id=? ORDER BY date DESC,id DESC').all(invoice.id);
    const paid=receipts.length ? receipts.reduce((sum,r)=>({cents:sum.cents+r.cents,htva:sum.htva+r.htva}),{cents:0,htva:0})
      : invoice.status === 'payee' ? (sql.prepare('SELECT cents,htva FROM invoice_credit_settlements WHERE invoice_id=?').get(invoice.id)
      || { cents:totals.tvac, htva:totals.htva }) : { cents:0, htva:0 };
    const refunded = refunds.reduce((s,n) => s+n.cents,0);
    const credit = notes.reduce((s,n) => s+n.tvac,0);
    const base0 = (totals.base0??0) - notes.reduce((s,n) => s+n.base0,0);
    const base6 = totals.base6 - notes.reduce((s,n) => s+n.base6,0);
    const base21 = totals.base21 - notes.reduce((s,n) => s+n.base21,0);
    const net = totals.tvac-credit;
    return {notes,refunds,receipts,paid,credit,base0,base6,base21,net,
      due:Math.max(0,net-paid.cents+refunded), refundDue:Math.max(0,paid.cents-refunded-net)};
  }
  function originals(sql,id) {
    const invoice = sql.prepare('SELECT * FROM invoices WHERE id=? AND number IS NOT NULL').get(id);
    return invoice && [invoice,summarize(sql.prepare('SELECT * FROM invoice_lines WHERE invoice_id=?').all(id))];
  }
  function validToken(token) { return typeof token==='string' && /^[a-f0-9-]{36}$/.test(token); }
  const categories={
    historique:'Ancien paiement client',acompte:'Acompte non lié',trop_percu:'Trop-perçu',
    remboursement:'Remboursement fournisseur',virement:'Virement entre mes comptes',autre:'Autre',
  };
  const joined=`FROM cashflow_movements m
    LEFT JOIN invoice_receipts r ON r.bank_id=m.id
    LEFT JOIN bank_receipt_explanations e ON e.bank_id=m.id
    LEFT JOIN bank_octopus_sale_matches os ON os.bank_id=m.id`;
  const eligible='m.cents>0 AND m.day<=?';
  const unexplained="os.bank_id IS NULL AND e.bank_id IS NULL AND (r.id IS NULL OR r.cents<m.cents)";
  const columns="m.id,m.day,m.cents,m.payee,m.label,m.invoice_ref_hash,r.invoice_id,r.cents AS allocated,e.category,e.note,e.mime,os.journal AS sale_journal,os.sequence AS sale_sequence,os.sale_day,os.sale_key,os.cents AS sale_total";
  function octopusPurchaseGuard(sql) {
    if(!sql.prepare("SELECT 1 FROM sqlite_schema WHERE name='bank_octopus_reviews'").get()) return '';
    const booking=sql.prepare("PRAGMA table_info(bank_octopus_reviews)").all().some(col=>col.name==='booking_id');
    return booking
      ? ' AND NOT EXISTS (SELECT 1 FROM bank_octopus_reviews br WHERE br.bank_id=m.id AND (br.invoice_id IS NOT NULL OR br.booking_id IS NOT NULL))'
      : ' AND NOT EXISTS (SELECT 1 FROM bank_octopus_reviews br WHERE br.bank_id=m.id AND br.invoice_id IS NOT NULL)';
  }
  function enter(sql,invoice,s,day,cents,bank=null) {
    const htva=s.net>0?Math.max(0,Math.round(cents*(s.base0+s.base6+s.base21)/s.net)):0;
    sql.prepare('INSERT INTO invoice_receipts(invoice_id,bank_id,date,cents,htva) VALUES(?,?,?,?,?)').run(invoice.id,bank,day,cents,htva);
    if(cents===s.due){
      const last=s.receipts[0]?.date;
      sql.prepare("UPDATE invoices SET status='payee',paid_on=? WHERE id=? AND status='validee'").run(last&&last>day?last:day,invoice.id);
    }
  }

  return {
    snapshot:(invoice,totals) => withDb(sql => snapshot(sql,invoice,totals)),
    note:(id,invoiceId) => withDb(sql => sql.prepare('SELECT * FROM invoice_credit_notes WHERE id=? AND invoice_id=?').get(id,invoiceId)),
    settlements:() => withDb(sql => new Map(sql.prepare('SELECT * FROM invoice_credit_settlements').all().map(row=>[row.invoice_id,row]))),
    create(id,body) {
      return transaction(sql => {
        const original=originals(sql,id);
        if (!original) return {missing:true};
        const [invoice,totals]=original;
        const {date,token,mode} = body;
        const reason=typeof body.reason==='string' ? body.reason.trim() : '';
        if(!validToken(token)) return {error:'Rouvre le formulaire avant de continuer.'};
        const existing=sql.prepare('SELECT id,invoice_id FROM invoice_credit_notes WHERE token=?').get(token);
        if(existing) return existing.invoice_id===id ? {id:existing.id} : {error:'Rouvre le formulaire avant de continuer.'};
        const state=snapshot(sql,invoice,totals);
        if(!isValidISODate(date)||date<invoice.date||date>todayISO()||date<(state.notes[0]?.date||invoice.date))
          return {error:'Choisis une date entre le dernier document et aujourd’hui.'};
        if(!reason||reason.length>300) return {error:'Indique un motif (300 caractères maximum).'};
        if(!['partial','full'].includes(mode)) return {error:'Choisis une correction partielle ou totale.'};
        if(state.base0<0||state.base6<0||state.base21<0) return {error:'Cette facture ne permet pas une correction automatique.'};
        const read = value => readPurchaseVat(typeof value==='string'?value:'');
        const a=read(body.base6), b=read(body.base21), r=read(body.base0);
        if(mode==='partial' && (a.error||b.error||r.error)) return {error:a.error||b.error||r.error};
        const base0=mode==='full'?state.base0:(r.cents||0);
        const base6=mode==='full'?state.base6:(a.cents||0);
        const base21=mode==='full'?state.base21:(b.cents||0);
        if(base0+base6+base21<=0||base0>state.base0||base6>state.base6||base21>state.base21)
          return {error:'Le crédit doit être positif et ne peut pas dépasser le montant restant à chaque taux de TVA.'};
        // Calcul cumulatif par taux : une correction complète annule la TVA d’origine au centime.
        const vat6=percentOf(state.base6,6)-percentOf(state.base6-base6,6);
        const vat21=percentOf(state.base21,21)-percentOf(state.base21-base21,21);
        const year=Number(date.slice(0,4));
        const latest=sql.prepare('SELECT MAX(date) AS date, COALESCE(MAX(seq),0) AS seq FROM invoice_credit_notes WHERE year=?').get(year);
        if(latest.date&&date<latest.date) return {error:'La date précède la dernière note de crédit de cette série.'};
        const seq=latest.seq+1;
        const number=`NC-${year}-${String(seq).padStart(3,'0')}`;
        const result=sql.prepare(`INSERT INTO invoice_credit_notes
          (invoice_id,number,year,seq,date,reason,base0,base6,base21,vat6,vat21,token) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(id,number,year,seq,date,reason,base0,base6,base21,vat6,vat21,token);
        return {id:Number(result.lastInsertRowid)};
      });
    },
    pay(id,date) {
      return transaction(sql=>{
        const original=originals(sql,id);
        if(!original||original[0].status!=='validee') return false;
        const s=snapshot(sql,...original);
        if(s.due<=0 || (s.notes.length && date<s.notes[0].date)) return false;
        enter(sql,original[0],s,date,s.due);
        return true;
      });
    },
    creditVatCount: (period) => withDb(sql=>sql.prepare('SELECT COUNT(*) AS n FROM invoice_credit_notes WHERE date BETWEEN ? AND ? AND vat6+vat21>0').get(period.from,period.today).n),
    receiptEvents:() => withDb(sql=>sql.prepare('SELECT invoice_id,date,cents,htva FROM invoice_receipts').all()),
    categories,
    bankCount:()=>withDb(sql=>sql.prepare('SELECT COUNT(*) AS n '+joined+' WHERE '+eligible+' AND '+unexplained).get(todayISO()).n),
    bankList({offset=0,done=false}={}) {
      return withDb(sql=>sql.prepare('SELECT '+columns+' '+joined+' WHERE '+eligible+' AND '+(done?'NOT ('+unexplained+')':unexplained)+' ORDER BY m.day DESC,m.id DESC LIMIT 51 OFFSET ?').all(todayISO(),offset));
    },
    bankDetail(id) { return withDb(sql=>sql.prepare('SELECT '+columns+' '+joined+' WHERE '+eligible+' AND m.id=?').get(todayISO(),id)); },
    historicalRow(id) {
      return withDb(sql=>sql.prepare(`SELECT ${columns},m.sales_ref_hash,m.signature ${joined} WHERE ${eligible}
        AND ${unexplained} AND r.bank_id IS NULL AND m.id=? ${octopusPurchaseGuard(sql)}`).get(todayISO(),id));
    },
    historicalRows({includeUnreferenced=false}={}) {
      return withDb(sql=>sql.prepare(`SELECT ${columns},m.sales_ref_hash,m.signature ${joined} WHERE ${eligible}
        AND ${unexplained} AND r.bank_id IS NULL ${includeUnreferenced?'':"AND m.sales_ref_hash<>''"} ${octopusPurchaseGuard(sql)} ORDER BY m.day DESC,m.id DESC LIMIT 2001`).all(todayISO()));
    },
    historicalLocalInvoices() { return withDb(historicalLocalIndex); },
    historicalBalances(key) {
      return withDb(sql=>key
        ? sql.prepare(saleBalanceSql+' WHERE os.sale_key=? GROUP BY os.sale_key').get(key)
        : new Map(sql.prepare(saleBalanceSql+' GROUP BY os.sale_key').all().map(row=>[row.sale_key,row])));
    },
    historicalKeys() {
      return withDb(sql=>new Set(sql.prepare('SELECT sale_key FROM bank_octopus_sale_matches').all().map(row=>row.sale_key)));
    },
    matchHistoricalSales(proposals) {
      if(!proposals.length || proposals.length>50) return false;
      return transaction(sql=>{
        const used=new Set(), ids=new Set();
        const manual=proposals.some(p=>p.method==='manual'||(p.method==='audit'&&p.sale.journal.startsWith('V')))?historicalLocalIndex(sql):null;
        const localRows=sql.prepare('SELECT number FROM invoices WHERE number IS NOT NULL').all();
        const localNumbers=new Set(localRows.flatMap(row=>invoiceNumberKeys(row.number)));
        const localHashes=new Set(localRows.map(row=>invoiceBankHash(row.number)).filter(Boolean));
        const get=sql.prepare(`SELECT ${columns},m.sales_ref_hash,m.signature ${joined}
          WHERE ${eligible} AND m.id=? AND os.bank_id IS NULL AND e.bank_id IS NULL AND r.bank_id IS NULL ${octopusPurchaseGuard(sql)}`);
        const getAudit=sql.prepare(`SELECT ${columns},m.sales_ref_hash,m.signature ${joined}
          WHERE m.cents<>0 AND m.day<=? AND m.id=? AND os.bank_id IS NULL AND e.bank_id IS NULL AND r.bank_id IS NULL ${octopusPurchaseGuard(sql)}`);
        const balanceFor=sql.prepare(saleBalanceSql+' WHERE os.sale_key=? GROUP BY os.sale_key');
        for(const {bank,sale,key,method,alreadyLinked} of proposals) {
          const isManual=method==='manual', byName=method==='name',isAudit=method==='audit';
          const row=(isAudit?getAudit:get).get(todayISO(),bank.id);
          const balance=balanceFor.get(key);
          const expectedRef=isManual||byName||isAudit?bank.sales_ref_hash:sale.hash;
          if(!row||row.signature!==bank.signature||row.sales_ref_hash!==expectedRef||
            (isManual||byName||isAudit?row.payee!==bank.payee:!sale.hash)||row.cents!==bank.cents||row.day!==bank.day
            ||(!isManual&&row.day<sale.day)||used.has(key)||ids.has(row.id))return false;
          if(isAudit){
            if((row.cents>0?!sale.journal.startsWith('V'):!sale.journal.startsWith('A'))||
              (row.cents>0&&(localHistoricalInvoice(sale,manual)||localHashes.has(row.invoice_ref_hash))))return false;
          } else if(isManual?localHistoricalInvoice(sale,manual)
            :sale.numberKeys.some(n=>localNumbers.has(n))||localHashes.has(row.invoice_ref_hash))return false;
          if (isManual) {
            const linked=balance?.linked??0;
            if(alreadyLinked!==linked||linked+row.cents>sale.cents||
              (balance&&(balance.total!==sale.cents||balance.max_total!==sale.cents||balance.day!==sale.day||balance.last_day!==sale.day)))return false;
          } else if(balance||Math.abs(row.cents)!==sale.cents) return false;
          used.add(key);ids.add(row.id);
        }
        const insert=sql.prepare('INSERT INTO bank_octopus_sale_matches VALUES (?,?,?,?,?,?)');
        for(const {bank,sale,key} of proposals) insert.run(bank.id,key,sale.journal,sale.sequence,sale.day,sale.cents);
        return true;
      });
    },
    unlinkAccountingPurchase(id) {
      return transaction(sql=>Boolean(sql.prepare("DELETE FROM bank_octopus_sale_matches WHERE bank_id=? AND journal GLOB 'A[0-9]*'").run(id).changes));
    },
    unlinkHistoricalSale(id) {
      return transaction(sql=>Boolean(sql.prepare('DELETE FROM bank_octopus_sale_matches WHERE bank_id=?').run(id).changes));
    },
    suggestions(row,invoices) {
      return withDb(sql=>invoices.filter(i=>i.status==='validee'&&i.number&&i.date<=row.day)
        .map(i=>({...i,match:Boolean(row.invoice_ref_hash&&invoiceBankHash(i.number)===row.invoice_ref_hash),
          due:snapshot(sql,i,summarize(sql.prepare('SELECT * FROM invoice_lines WHERE invoice_id=?').all(i.id))).due}))
        .filter(i=>i.due>0).sort((a,b)=>Number(b.match)-Number(a.match)||Number(b.due===row.cents)-Number(a.due===row.cents)));
    },
    allocations(id,invoiceId,expected) {
      return transaction(sql=>{
        const row=sql.prepare('SELECT '+columns+' '+joined+' WHERE '+eligible+' AND m.id=?').get(todayISO(),id);
        if(!row) return {missing:true};
        if(row.invoice_id) return row.invoice_id===invoiceId ? {} : {error:'Cette entrée est déjà liée à une facture.'};
        if(row.sale_journal) return {error:'Ce virement est déjà lié à une ancienne vente Octopus.'};
        if(row.category) return {error:'Cette entrée a déjà été classée.'};
        const original=originals(sql,invoiceId);
        if(!original||original[0].status!=='validee') return {error:'Choisis une facture avec un solde à encaisser.'};
        const [invoice,totals]=original;
        if(row.day<invoice.date) return {error:'Le virement précède la facture. Classe-le comme acompte ou vérifie la référence.'};
        const s=snapshot(sql,invoice,totals);
        const cents=Math.min(row.cents,s.due);
        if(cents<=0||s.due!==expected) return {error:'Le reste à encaisser a changé. Vérifie le montant et confirme à nouveau.'};
        enter(sql,invoice,s,row.day,cents,row.id);
        return {};
      });
    },
    unlink(id) {
      return transaction(sql=>{
        const receipt=sql.prepare('SELECT * FROM invoice_receipts WHERE bank_id=?').get(id);
        if(!receipt) return {missing:true};
        const original=originals(sql,receipt.invoice_id);
        if(!original) return {missing:true};
        const [invoice,totals]=original;
        const previous=snapshot(sql,invoice,totals);
        if(previous.refunds.length) return {error:'Un remboursement est déjà enregistré. Le paiement a été conservé.'};
        if(sql.prepare('SELECT 1 FROM bank_receipt_explanations WHERE bank_id=?').get(id)) return {error:'Le reliquat est déjà classé. Le lien et son justificatif ont été conservés.'};
        sql.prepare('DELETE FROM invoice_receipts WHERE id=?').run(receipt.id);
        const remaining=snapshot(sql,{...invoice,status:'validee'},totals);
        if(invoice.status==='payee') {
          if(remaining.receipts.length&&remaining.due===0) sql.prepare("UPDATE invoices SET paid_on=? WHERE id=?").run(remaining.receipts[0].date,invoice.id);
          else sql.prepare("UPDATE invoices SET status='validee',paid_on=NULL WHERE id=?").run(invoice.id);
        }
        return {};
      });
    },
    explain(id,{category,note},document) {
      return transaction(sql=>{
        const row=sql.prepare('SELECT '+columns+' '+joined+' WHERE '+eligible+' AND m.id=?').get(todayISO(),id);
        if(!row) return {missing:true};
        if(row.sale_journal) return {error:'Ce virement est déjà lié à une ancienne vente Octopus.'};
        if(!Object.hasOwn(categories,category)||typeof note!=='string'||note.length>400) return {error:'Choisis une catégorie et limite la note à 400 caractères.'};
        if(row.allocated>=row.cents) return {error:'La totalité de ce virement est déjà liée à une facture.'};
        const current=sql.prepare('SELECT mime FROM bank_receipt_explanations WHERE bank_id=?').get(id);
        if(current&&!document) sql.prepare('UPDATE bank_receipt_explanations SET category=?,note=? WHERE bank_id=?').run(category,note.trim(),id);
        else sql.prepare(`INSERT INTO bank_receipt_explanations(bank_id,category,note,mime,document) VALUES(?,?,?,?,?)
          ON CONFLICT(bank_id) DO UPDATE SET category=excluded.category,note=excluded.note,mime=excluded.mime,document=excluded.document`)
          .run(id,category,note.trim(),document?.mime??null,document?.bytes??null);
        return {};
      });
    },
    document(id) { return withDb(sql=>sql.prepare('SELECT mime,document FROM bank_receipt_explanations WHERE bank_id=? AND document IS NOT NULL').get(id)); },
    refund(id,body) {
      return transaction(sql=>{
        const original=originals(sql,id);
        if(!original) return {missing:true};
        if(!validToken(body.token)) return {error:'Rouvre la facture avant de continuer.'};
        const previous=sql.prepare('SELECT invoice_id FROM invoice_credit_refunds WHERE token=?').get(body.token);
        if(previous) return previous.invoice_id===id ? {} : {error:'Rouvre la facture avant de continuer.'};
        const s=snapshot(sql,...original);
        const parsed=readPurchaseVat(body.amount);
        if(parsed.error||!parsed.cents||parsed.cents>s.refundDue) return {error:'Indique un montant positif qui ne dépasse pas le remboursement restant.'};
        if(!isValidISODate(body.date)||body.date>todayISO()||body.date<(s.receipts[0]?.date||original[0].paid_on||'')||body.date<s.notes.at(-1)?.date)
          return {error:'Indique la date réelle du remboursement, après le paiement et la note de crédit.'};
        sql.prepare('INSERT INTO invoice_credit_refunds(invoice_id,date,cents,token) VALUES(?,?,?,?)').run(id,body.date,parsed.cents,body.token);
        return {};
      });
    },
  };
}

module.exports={creditStore,localHistoricalInvoice};
