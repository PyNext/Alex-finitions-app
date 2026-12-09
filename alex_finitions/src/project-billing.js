'use strict';

const { createHash } = require('node:crypto');
const { validBelgianVat } = require('./reverse-vat');
const { summarize, formatDate } = require('./format');
const KINDS = { acompte: 'Acompte', avancement: 'Avancement', finale: 'Facture finale' };
class ProjectBillingError extends Error {}

function migrateInvoiceQuote(sql, tx) {
  // Rebuild only this table: children keep their existing invoice IDs and FKs.
  if (!sql.prepare('PRAGMA table_info(invoices)').all().find(c => c.name === 'quote_id')?.notnull) return;
  sql.exec('PRAGMA foreign_keys=OFF');
  try {
    tx(() => {
      if (!sql.prepare('PRAGMA table_info(invoices)').all().find(c => c.name === 'quote_id')?.notnull) return;
      const current = sql.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='invoices'").get().sql;
      const replacement = current.replace(/^CREATE TABLE (?:IF NOT EXISTS )?(?:"invoices"|invoices)\s*(?=\()/i, 'CREATE TABLE invoices_project_migration')
        .replace(/quote_id INTEGER NOT NULL UNIQUE/, 'quote_id INTEGER UNIQUE');
      if (!replacement.startsWith('CREATE TABLE invoices_project_migration') || replacement.includes('quote_id INTEGER NOT NULL')) {
        throw new Error('Schéma de facturation inattendu');
      }
      const extras = sql.prepare("SELECT sql FROM sqlite_master WHERE tbl_name='invoices' AND type IN ('index','trigger') AND sql IS NOT NULL").all();
      // Some companion tables are created lazily; compare invoice-related FK violations only.
      const checks = () => sql.prepare('PRAGMA foreign_key_check').all().filter(r => r.table === 'invoices' || r.parent === 'invoices');
      const before = JSON.stringify(checks());
      sql.exec(replacement + '; INSERT INTO invoices_project_migration SELECT * FROM invoices; DROP TABLE invoices; ALTER TABLE invoices_project_migration RENAME TO invoices;');
      for (const row of extras) sql.exec(row.sql);
      if (JSON.stringify(checks()) !== before) throw new Error('Intégrité des factures non confirmée');
    }, true);
  } finally { sql.exec('PRAGMA foreign_keys=ON'); }
}

function createProjectBilling(sql, tx, projects) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS chantier_bills (
      invoice_id INTEGER PRIMARY KEY REFERENCES invoices(id) ON DELETE CASCADE,
      chantier_id INTEGER NOT NULL REFERENCES chantiers(id) ON DELETE RESTRICT,
      kind TEXT NOT NULL CHECK (kind IN ('acompte','avancement','finale')),
      period_from TEXT, period_to TEXT,
      reverse_vat INTEGER NOT NULL DEFAULT 0 CHECK (reverse_vat IN (0,1)),
      CHECK ((kind='avancement' AND period_from IS NOT NULL AND period_to IS NOT NULL AND period_to>=period_from)
        OR (kind!='avancement' AND period_from IS NULL AND period_to IS NULL))
    );
    CREATE INDEX IF NOT EXISTS idx_chantier_bills_chantier ON chantier_bills(chantier_id);
    CREATE TABLE IF NOT EXISTS chantier_prior_bills (
      id INTEGER PRIMARY KEY,
      chantier_id INTEGER NOT NULL REFERENCES chantiers(id) ON DELETE CASCADE,
      reference TEXT NOT NULL COLLATE NOCASE,
      kind TEXT NOT NULL CHECK (kind IN ('acompte','avancement')),
      date TEXT NOT NULL,
      base_cents INTEGER NOT NULL CHECK (base_cents BETWEEN 1 AND 99999999),
      vat INTEGER NOT NULL CHECK (vat IN (0,6,21)),
      reverse_vat INTEGER NOT NULL DEFAULT 0 CHECK (reverse_vat IN (0,1) AND (reverse_vat=0 OR vat=0)),
      UNIQUE (chantier_id, reference)
    );
  `);
  tx(()=>{
    for(const table of ['chantier_bills','chantier_prior_bills']) {
      if(!sql.prepare('PRAGMA table_info('+table+')').all().some(col=>col.name==='reverse_vat')) {
        sql.exec('ALTER TABLE '+table+' ADD COLUMN reverse_vat INTEGER NOT NULL DEFAULT 0 CHECK(reverse_vat IN (0,1))');
      }
    }
  },true);
  const info = id => sql.prepare(`SELECT b.*, p.name AS chantier_name FROM chantier_bills b JOIN chantiers p ON p.id=b.chantier_id WHERE b.invoice_id=?`).get(id);
  const history = id => sql.prepare(`SELECT b.*, i.number, i.date, i.status FROM chantier_bills b JOIN invoices i ON i.id=b.invoice_id
    WHERE b.chantier_id=? ORDER BY CASE i.status WHEN 'brouillon' THEN 0 ELSE 1 END,i.date DESC,i.id DESC`).all(id);
  const manual = id => sql.prepare('SELECT * FROM chantier_prior_bills WHERE chantier_id=? ORDER BY date DESC,id DESC').all(id);
  const legacy = quoteId => quoteId == null ? null : sql.prepare('SELECT id,number,status FROM invoices WHERE quote_id=?').get(quoteId);
  function deductions(projectId) {
    const rows = [];
    const hasNotes = !!sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='invoice_credit_notes'").get();
    const linesFor = sql.prepare('SELECT * FROM invoice_lines WHERE invoice_id=? ORDER BY position');
    const noteHasBase0 = hasNotes && sql.prepare('PRAGMA table_info(invoice_credit_notes)').all().some(col=>col.name==='base0');
    const notesFor = hasNotes && sql.prepare('SELECT '+(noteHasBase0?'base0':'0 AS base0')+',base6,base21 FROM invoice_credit_notes WHERE invoice_id=?');
    const add = (kind, ref, date, bases, invoiceId) => {
      for (const rate of [0,6,21]) if (bases[rate]>0) rows.push({
        line_type:'poste', description:KIND_LABEL(kind) + ' déjà facturé · ' + ref + ' du ' + formatDate(date),
        unit:'forfait', quantity_milli:1000, unit_price_cents:-bases[rate], vat_rate:rate, invoiceId,date,
      });
    };
    for (const i of history(projectId).filter(i=>i.number && i.kind!=='finale').reverse()) {
      const s = summarize(linesFor.all(i.invoice_id));
      const notes = notesFor ? notesFor.all(i.invoice_id) : [];
      add(i.kind,i.number,i.date,{0:(s.base0??0)-notes.reduce((sum,n)=>sum+n.base0,0),6:s.base6-notes.reduce((sum,n)=>sum+n.base6,0),21:s.base21-notes.reduce((sum,n)=>sum+n.base21,0)},i.invoice_id);
    }
    const prior = manual(projectId);
    for (const i of [...prior].reverse()) if (i.vat || i.reverse_vat) add(i.kind,i.reference,i.date,{[i.vat]:i.base_cents},null);
    const unsupported = prior.some(i=>i.vat===0&&!i.reverse_vat);
    const stamp = createHash('sha256').update(JSON.stringify([rows,unsupported])).digest('hex');
    return {rows,stamp,unsupported, base0:rows.filter(r=>r.vat_rate===0).reduce((s,r)=>s+r.unit_price_cents,0), base6:rows.filter(r=>r.vat_rate===6).reduce((s,r)=>s+r.unit_price_cents,0),
      base21:rows.filter(r=>r.vat_rate===21).reduce((s,r)=>s+r.unit_price_cents,0)};
  }
  function checkDraft(projectId) {
    const p = projects().get(projectId);
    if (!p) throw new ProjectBillingError('Chantier introuvable.');
    if (p.archived || legacy(p.quote_id)) throw new ProjectBillingError('Ce chantier est archivé ou déjà facturé par son devis.');
    return p;
  }
  const billing = {
    info, history, manual, deductions,
    blocksQuote(quoteId) {
      return !!sql.prepare(`SELECT 1 FROM chantiers p WHERE p.quote_id=? AND
        (EXISTS(SELECT 1 FROM chantier_bills b WHERE b.chantier_id=p.id) OR EXISTS(SELECT 1 FROM chantier_prior_bills b WHERE b.chantier_id=p.id))`).get(quoteId);
    },
    create(projectId, input, buildLines) {
      return tx(() => {
        const p = checkDraft(projectId);
        const old = history(projectId);
        const draft = old.find(i => i.status==='brouillon');
        if (draft) return draft.invoice_id;
        if (!Object.hasOwn(KINDS,input.kind)) throw new ProjectBillingError('Choisis le type de facture.');
        if (input.kind==='avancement' && old.some(i=>i.kind==='avancement' && i.period_from<=input.to && i.period_to>=input.from)) {
          throw new ProjectBillingError('Cette période recoupe un avancement déjà facturé. Choisis uniquement les jours non facturés.');
        }
        const client = sql.prepare('SELECT * FROM clients WHERE id=?').get(p.client_id);
        if (input.reverse && !validBelgianVat(client.vat_number)) throw new ProjectBillingError('Le client doit avoir un numéro de TVA belge valide sur sa fiche.');
        const id = Number(sql.prepare(`INSERT INTO invoices
          (quote_id,quote_number,date,due_date,client_id,client_name,client_vat,client_email,client_phone,client_billing_address,jobsite_address,default_vat_rate)
          VALUES (NULL,'',?,?,?,?,?,?,?,?,?,?)`).run(input.date,input.due,client.id,client.name,client.vat_number,client.email,client.phone,
            client.billing_address,p.address,input.reverse ? 21 : input.vat).lastInsertRowid);
        sql.prepare('INSERT INTO chantier_bills (invoice_id,chantier_id,kind,period_from,period_to,reverse_vat) VALUES (?,?,?,?,?,?)').run(id,projectId,input.kind,input.from||null,input.to||null,Number(Boolean(input.reverse)));
        const insert = sql.prepare('INSERT INTO invoice_lines (invoice_id,position,line_type,description,quantity_milli,unit,unit_price_cents,vat_rate) VALUES (?,?,?,?,?,?,?,?)');
        buildLines(p).forEach((l,i)=>insert.run(id,i,l.line_type,l.description,l.quantity_milli,l.unit,l.unit_price_cents,l.vat_rate));
        return id;
      },true);
    },
    addPrior(projectId,input) {
      return tx(()=>{
        checkDraft(projectId);
        if (history(projectId).some(i=>i.number?.toUpperCase()===input.ref.toUpperCase())) throw new ProjectBillingError('Cette facture figure déjà dans ce chantier.');
        const added=sql.prepare(`INSERT INTO chantier_prior_bills (chantier_id,reference,kind,date,base_cents,vat,reverse_vat)
          VALUES (?,?,?,?,?,?,?) ON CONFLICT(chantier_id,reference) DO NOTHING`).run(projectId,input.ref,input.kind,input.date,input.base,input.vat,Number(Boolean(input.reverse)));
        if (!added.changes) throw new ProjectBillingError('Cette référence est déjà enregistrée pour ce chantier.');
      },true);
    },
    removePrior(projectId,priorId) {
      return tx(()=>{ checkDraft(projectId); return !!sql.prepare('DELETE FROM chantier_prior_bills WHERE id=? AND chantier_id=?').run(priorId,projectId).changes; },true);
    },
    saveFinal(invoice, lines, final) {
      return tx(()=>{
        const current=sql.prepare('SELECT status FROM invoices WHERE id=?').get(invoice.id);
        if (current?.status!=='brouillon') return false;
        const finalLines=billing.finalize(invoice.id,invoice,lines,final.projectStamp);
        const year=Number(invoice.date.slice(0,4));
        const next=sql.prepare('SELECT COALESCE(MAX(sequence_number),0)+1 AS next FROM invoices WHERE sequence_year=?').get(year).next;
        const number=year+'-'+String(next).padStart(3,'0');
        const update=sql.prepare(`UPDATE invoices SET date=?, due_date=?, jobsite_address=?, default_vat_rate=?,
          status='validee',number=?,sequence_year=?,sequence_number=?,company_snapshot=?,logo_snapshot=?,reduced_vat_notice=?
          WHERE id=? AND status='brouillon'`).run(invoice.date,invoice.due_date,invoice.jobsite_address,invoice.default_vat_rate,
            number,year,next,JSON.stringify(final.company),final.logo,final.notice,invoice.id);
        if (!update.changes) return false;
        sql.prepare('DELETE FROM invoice_lines WHERE invoice_id=?').run(invoice.id);
        const insert=sql.prepare('INSERT INTO invoice_lines (invoice_id,position,line_type,description,quantity_milli,unit,unit_price_cents,vat_rate) VALUES (?,?,?,?,?,?,?,?)');
        finalLines.forEach((l,i)=>insert.run(invoice.id,i,l.line_type,l.description,l.quantity_milli,l.unit,l.unit_price_cents,l.vat_rate));
        return true;
      },true);
    },
    finalize(id, invoice, lines, stamp) {
      const meta=info(id);
      if (!meta) return lines;
      const p=checkDraft(meta.chantier_id);
      if (invoice.client_id!==p.client_id) throw new ProjectBillingError('Le client doit rester celui du chantier.');
      if (meta.reverse_vat && (!validBelgianVat(invoice.client_vat) || !invoice.reverseConfirmed)) {
        throw new ProjectBillingError('Confirme que les travaux sont éligibles et que ton client, identifié à la TVA belge, dépose des déclarations périodiques.');
      }
      if (lines.some(l=>l.line_type==='poste' && (meta.reverse_vat ? l.vat_rate!==0 : ![6,21].includes(l.vat_rate)))) {
        throw new ProjectBillingError('Le régime de TVA des lignes ne correspond pas à celui de la facture.');
      }
      if (meta.kind==='avancement' && invoice.date<meta.period_to) throw new ProjectBillingError('La facture ne peut pas précéder la fin de sa période.');
      if (summarize(lines).htva<=0) throw new ProjectBillingError('Le montant des travaux ou de l’acompte avant déduction doit être positif.');
    if (meta.kind==='finale') {
        const d=deductions(p.id);
        if (d.unsupported) throw new ProjectBillingError('Une facture précédente est sans TVA, hors autoliquidation. Vérifie son régime avant de préparer la finale.');
        if (d.rows.some(r=>meta.reverse_vat ? r.vat_rate!==0 : r.vat_rate===0)) throw new ProjectBillingError('Les factures précédentes n’utilisent pas toutes le même régime que cette finale. Vérifie le traitement avec ton comptable.');
        if (d.stamp!==stamp) throw new ProjectBillingError('Les factures précédentes ont changé. Vérifie les déductions affichées avant de valider.');
        if (d.rows.some(r=>r.date>invoice.date)) throw new ProjectBillingError('La facture finale ne peut pas précéder une facture qu’elle déduit.');
        lines=[...lines,...d.rows];
      }
      const s=summarize(lines);
      if ((s.base0??0)<0 || s.base6<0 || s.base21<0) throw new ProjectBillingError('Les déductions dépassent les travaux saisis pour un des taux de TVA. Vérifie les montants et les taux.');
        return lines;
    },
  };
  return billing;
}

function KIND_LABEL(kind) { return kind==='acompte'?'Acompte':'Avancement'; }

module.exports={ createProjectBilling,migrateInvoiceQuote,ProjectBillingError,KINDS };
