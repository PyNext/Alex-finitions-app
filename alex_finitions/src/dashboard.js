'use strict';

const { isValidISODate, parseDecimal } = require('./format');
const monthYear = new Intl.DateTimeFormat('fr-BE', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const shortMonth = new Intl.DateTimeFormat('fr-BE', { month: 'short', timeZone: 'UTC' });

function monthlyReceipts(invoices, today, invoiceTotal, events = []) {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const months = new Map(Array.from({ length: 6 }, (_, index) => {
    const date = new Date(Date.UTC(year, month - 6 + index, 1));
    return [date.toISOString().slice(0, 7), {
      label: monthYear.format(date),
      shortLabel: shortMonth.format(date),
      cents: 0,
      htva: 0,
      count: 0,
    }];
  }));
  const itemized=new Set(events.map(e=>e.invoice_id));
  for (const e of events) {
    if(!isValidISODate(e.date)||e.date>today) continue;
    const bucket=months.get(e.date.slice(0,7));
    if(bucket) { bucket.cents+=e.cents; bucket.htva+=e.htva; bucket.count++; }
  }
  for (const { id, status, paid_on } of invoices) {
    if(itemized.has(id)) continue;
    if (status !== 'payee' || !isValidISODate(paid_on) || paid_on > today) continue;
    const bucket = months.get(paid_on.slice(0, 7));
    if (!bucket) continue;
    const total = invoiceTotal(id);
    bucket.cents += total.tvac;
    bucket.htva += total.htva;
    bucket.count++;
  }
  return [...months.values()];
}

function vatQuarter(today) {
  const year = Number(today.slice(0, 4));
  const quarter = Math.ceil(Number(today.slice(5, 7)) / 3);
  const from = new Date(Date.UTC(year, (quarter - 1) * 3, 1)).toISOString().slice(0, 10);
  const to = new Date(Date.UTC(year, quarter * 3, 0)).toISOString().slice(0, 10);
  return { from, to, today, label: `T${quarter} ${year}` };
}

function estimateVat(invoices, period, invoiceTotal, purchaseVat) {
  const sales = invoices.reduce((sum, invoice) => {
    if (!['validee', 'payee'].includes(invoice.status) || !isValidISODate(invoice.date)
      || invoice.date < period.from || invoice.date > period.today) return sum;
    const { vat6, vat21 } = invoiceTotal(invoice.id);
    return sum + vat6 + vat21;
  }, 0);
  const purchases = purchaseVat ?? null;
  return { period, sales, purchases, balance: purchases === null ? null : sales - purchases };
}

function readPurchaseVat(input) {
  if (typeof input !== 'string' || input.length > 20) return { error: 'Indique un montant valide.' };
  const raw = input.trim();
  if (raw === '') return { cents: null };
  if (!/^\d+(?:[,.]\d{1,2})?$/.test(raw)) return { error: 'Indique un montant positif ou nul avec deux décimales au maximum.' };
  const cents = parseDecimal(raw, 2);
  if (!Number.isSafeInteger(cents) || cents > 999999999) return { error: 'Indique un montant inférieur à 10 000 000 €.' };
  return { cents };
}

module.exports = { monthlyReceipts, vatQuarter, estimateVat, readPurchaseVat };
