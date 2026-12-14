'use strict';

// A job reference is not an invoice number. Compare only the invoice ID and
// the supplier name; never infer a duplicate from the amount or date alone.
const legal = new Set(['srl','sprl','sa','snc','sc','bv','bvba','nv','vof','gmbh','ltd','llc','sarl','sas']);
function projectInvoiceKey(supplier, number) {
  const vendor = String(supplier ?? '').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) || [];
  while (vendor.length && legal.has(vendor[0])) vendor.shift();
  while (vendor.length && legal.has(vendor.at(-1))) vendor.pop();
  const ref = String(number ?? '').normalize('NFKC').trim().toUpperCase()
    .replace(/\s*([/.-])\s*/gu,'$1').replace(/\s+/gu,' ');
  return vendor.length && /[\p{L}\p{N}]/u.test(ref) ? JSON.stringify([vendor.join(' '), ref]) : '';
}
function projectInvoiceSources(db) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type IN ('table','view') AND name IN ('chantier_expenses','vat_purchase_register','peppol_project_links','peppol_project_assignments')").all().map(row=>row.name));
  return {
    manual: tables.has('chantier_expenses') ? db.prepare("SELECT id,chantier_id AS project_id,supplier,invoice_number AS reference FROM chantier_expenses WHERE kind='facture' AND trim(invoice_number)<>''").all() : [],
    vat: tables.has('vat_purchase_register') ? db.prepare("SELECT id,project_id,supplier,reference FROM vat_purchase_register WHERE project_id IS NOT NULL AND chantier_expense_id IS NULL").all() : [],
    peppol(buyer) {
      return tables.has('peppol_project_links') && (buyer || buyer===null) ? db.prepare(`SELECT a.id,l.project_id,a.supplier,a.reference FROM ${tables.has('peppol_project_assignments') ? 'peppol_project_assignments' : 'peppol_project_links'} l
        JOIN peppol_purchase_invoices a ON a.id=l.invoice_id WHERE a.direction='purchase' AND a.credit=0${buyer?' AND a.buyer=?':''}`).all(...(buyer?[buyer]:[])) : [];
    },
  };
}
const invoiceKey = row => projectInvoiceKey(row.supplier, row.reference);
function uniqueProjectPurchases(expenses, purchases) {
  const seen = new Set(expenses.filter(e=>e.kind==='facture').map(e=>projectInvoiceKey(e.supplier,e.invoice_number)).filter(Boolean));
  return purchases.filter(row=>{
    const key=invoiceKey(row);
    if(!key) return true;
    if(seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
module.exports = { projectInvoiceKey, invoiceKey, projectInvoiceSources, uniqueProjectPurchases };
