'use strict';

const REVERSE_VAT_NOTICE = "En l'absence de contestation par écrit, dans un délai d'un mois à compter de la réception de la facture, le client est présumé reconnaître qu'il est un assujetti tenu au dépôt de déclarations périodiques. Si cette condition n'est pas remplie, le client endossera, par rapport à cette condition, la responsabilité quant au paiement de la taxe, des intérêts et des amendes dus.";

function validBelgianVat(value) {
  const match=String(value??'').toUpperCase().replace(/[.\s-]/g,'').match(/^BE(\d{8})(\d{2})$/);
  return !!match && Number(match[1])>0 && 97-(Number(match[1]) % 97)===Number(match[2]);
}

function migrateInvoiceLineRates(sql, tx) {
  const name='invoice_lines';
  const read=()=>sql.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(name)?.sql;
  if (!/vat_rate IN \(6, 21\)/.test(read()||'')) return;
  sql.exec('PRAGMA foreign_keys=OFF');
  try {
    tx(()=>{
      const old=read();
      if (!/vat_rate IN \(6, 21\)/.test(old||'')) return;
      const ddl=old.replace(/^CREATE TABLE (?:IF NOT EXISTS )?(?:"invoice_lines"|invoice_lines)\s*(?=\()/i,'CREATE TABLE invoice_lines_reverse_migration')
        .replace('vat_rate IN (6, 21)','vat_rate IN (0, 6, 21)');
      if (!ddl.startsWith('CREATE TABLE invoice_lines_reverse_migration')) throw new Error('Schéma des lignes de facture inattendu');
      const extras=sql.prepare("SELECT sql FROM sqlite_master WHERE tbl_name=? AND type IN ('index','trigger') AND sql IS NOT NULL").all(name);
      const check=()=>JSON.stringify(sql.prepare('PRAGMA foreign_key_check').all().filter(r=>r.table===name||r.parent===name));
      const before=check();
      sql.exec(ddl+'; INSERT INTO invoice_lines_reverse_migration SELECT * FROM invoice_lines; DROP TABLE invoice_lines; ALTER TABLE invoice_lines_reverse_migration RENAME TO invoice_lines;');
      for (const row of extras) sql.exec(row.sql);
      if (before!==check()) throw new Error('Intégrité des lignes de facture non confirmée');
    },true);
  } finally { sql.exec('PRAGMA foreign_keys=ON'); }
}
module.exports={REVERSE_VAT_NOTICE,validBelgianVat,migrateInvoiceLineRates};
