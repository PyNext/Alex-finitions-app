'use strict';

const { isValidISODate } = require('./format');
const monthYear = new Intl.DateTimeFormat('fr-BE', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const shortMonth = new Intl.DateTimeFormat('fr-BE', { month: 'short', timeZone: 'UTC' });

function monthlyReceipts(invoices, today, invoiceTotal) {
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
  for (const { id, status, paid_on } of invoices) {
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

module.exports = { monthlyReceipts };
