'use strict';

const NBSP = '\u00a0';

const DEFAULT_PAYMENT =
  'Acompte de 30 % à la signature, solde à la fin des travaux.';
const DEFAULT_RESPONSABLE = 'Alexandre Gafanhao';

const STATUSES = [
  ['brouillon', 'Brouillon'],
  ['a_envoyer', 'À envoyer'],
  ['envoye', 'Envoyé'],
  ['accepte', 'Accepté'],
  ['refuse', 'Refusé'],
];

function divRound(num, den) {
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) {
    throw new Error('Division invalide');
  }
  if (den < 0) {
    num = -num;
    den = -den;
  }
  if (num >= 0) return Math.floor((num + Math.floor(den / 2)) / den);
  return -Math.floor((-num + Math.floor(den / 2)) / den);
}

function parseDecimal(input, scale) {
  if (input == null) return 0;
  let s = String(input)
    .trim()
    .replace(/\s/g, '')
    .replace(/€/g, '')
    .replace(/%/g, '');
  if (s === '' || s === '+' || s === '-') return 0;
  let neg = false;
  if (s[0] === '+' || s[0] === '-') {
    neg = s[0] === '-';
    s = s.slice(1);
  }
  if (!s) return 0;

  const hasComma = s.includes(',');
  const hasDot = s.includes('.');
  let normalized;
  if (hasComma && hasDot) {
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
      normalized = s.replace(/\./g, '').replace(',', '.');
    } else {
      normalized = s.replace(/,/g, '');
    }
  } else if (hasComma) {
    const parts = s.split(',');
    if (parts.length !== 2) return null;
    normalized = `${parts[0]}.${parts[1]}`;
  } else {
    normalized = s;
  }

  if (!/^\d+(\.\d+)?$/.test(normalized)) return null;
  const [whole, frac = ''] = normalized.split('.');
  if (whole.length > 12 || frac.length > 8) return null;

  const factor = 10 ** scale;
  const digits = (frac + '0'.repeat(scale + 1)).slice(0, scale + 1);
  const main = Number(digits.slice(0, scale) || '0');
  const next = Number(digits[scale] || '0');
  let fracValue = main + (next >= 5 ? 1 : 0);
  let wholeValue = Number(whole);
  if (fracValue >= factor) {
    wholeValue += 1;
    fracValue -= factor;
  }
  const result = wholeValue * factor + fracValue;
  if (!Number.isSafeInteger(result)) return null;
  return neg ? -result : result;
}

function formatFixed(value, scale, { trim = false, group = false } = {}) {
  if (!Number.isInteger(value)) throw new Error('Nombre entier attendu');
  const neg = value < 0;
  const abs = Math.abs(value);
  const factor = 10 ** scale;
  const whole = Math.floor(abs / factor);
  const frac = String(abs % factor).padStart(scale, '0');
  let wholeStr = String(whole);
  if (group) wholeStr = wholeStr.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
  let out = scale === 0 ? wholeStr : `${wholeStr},${frac}`;
  if (trim && scale > 0) out = out.replace(/0+$/, '').replace(/,$/, '');
  return (neg ? '-' : '') + out;
}

function formatMoney(cents) {
  return `${formatFixed(cents, 2, { group: true })}${NBSP}€`;
}

function formatSignedMoney(cents) {
  return (cents > 0 ? '+' : '') + formatMoney(cents);
}

function formatQtyInput(milli) {
  return formatFixed(milli, 3, { trim: true });
}

function formatQtyPdf(milli) {
  return formatFixed(milli, 3, { group: true });
}

function formatMargin(bps) {
  return formatFixed(bps, 2, { trim: true });
}

function saleFromMargin(purchaseCents, marginBps) {
  return divRound(purchaseCents * (10000 + marginBps), 10000);
}

function marginFromSale(purchaseCents, saleCents) {
  if (purchaseCents <= 0) return 0;
  return divRound((saleCents - purchaseCents) * 10000, purchaseCents);
}

function lineTotalCents(qtyMilli, unitPriceCents) {
  return divRound(qtyMilli * unitPriceCents, 1000);
}

function percentOf(cents, percent) {
  return divRound(cents * percent, 100);
}

function summarize(lines) {
  let htva = 0;
  const base = { 0: 0, 6: 0, 21: 0 };
  let reverse = false;
  for (const line of lines) {
    const type = line.line_type || line.type;
    if (type !== 'poste' || Number(line.is_optional) === 1) continue;
    const total = lineTotalCents(line.quantity_milli || 0, line.unit_price_cents || 0);
    const rate = line.vat_rate===0 || line.vat_rate==='0' ? 0 : Number(line.vat_rate) === 6 ? 6 : 21;
    reverse ||= rate===0;
    htva += total;
    base[rate] += total;
  }
  const vat6 = percentOf(base[6], 6);
  const vat21 = percentOf(base[21], 21);
  const tvac = htva + vat6 + vat21;
  const acompte = percentOf(tvac, 30);
  return {
    htva,
    ...(reverse ? { base0: base[0] } : {}),
    base6: base[6],
    base21: base[21],
    vat6,
    vat21,
    tvac,
    acompte,
  };
}

function summarizeOptions(lines) {
  const options = lines.filter((line) => (line.line_type || line.type) === 'poste' && Number(line.is_optional) === 1);
  return { ...summarize(options.map((line) => ({ ...line, is_optional: 0 }))), count: options.length };
}

function todayISO(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Brussels',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

function isValidISODate(iso) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function addDays(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  const y2 = dt.getUTCFullYear();
  const m2 = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d2 = String(dt.getUTCDate()).padStart(2, '0');
  return `${y2}-${m2}-${d2}`;
}

function formatDate(iso) {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function formatBrusselsDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Brussels',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(date);
  const value = (type) => parts.find((part) => part.type === type).value;
  return `${value('day')}/${value('month')}/${value('year')}`;
}

function isEmail(value) {
  return /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(String(value || '').trim());
}

function cleanText(value) {
  return String(value ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();
}

function ingressBase(header, enabled) {
  if (!enabled || typeof header !== 'string') return '';
  const value = header.trim().replace(/\/+$/, '');
  if (!/^\/api\/hassio_ingress\/[A-Za-z0-9_-]{16,128}$/.test(value)) return '';
  return value;
}

function statusLabel(code) {
  const found = STATUSES.find(([key]) => key === code);
  return found ? found[1] : code;
}

function formatTodayLabel(now = new Date()) {
  return new Intl.DateTimeFormat('fr-BE', {
    timeZone: 'Europe/Brussels',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(now);
}

function homeSummary(quotes, today) {
  const from = addDays(today, -90);
  let toSend = 0;
  let drafts = 0;
  let sentTvac = 0;
  let recentSent = 0;
  let recentAccepted = 0;
  let recentRefused = 0;
  for (const quote of quotes || []) {
    const status = quote.status;
    if (status === 'a_envoyer') toSend += 1;
    else if (status === 'brouillon') drafts += 1;
    else if (status === 'envoye') sentTvac += Number(quote.totals && quote.totals.tvac) || 0;
    if (quote.date >= from && quote.date <= today) {
      if (status === 'envoye') recentSent += 1;
      else if (status === 'accepte') recentAccepted += 1;
      else if (status === 'refuse') recentRefused += 1;
    }
  }
  const recent = recentSent + recentAccepted + recentRefused;
  const acceptedPercent = recent === 0 ? 0 : Math.round((recentAccepted * 100) / recent);
  return { toSend, drafts, sentTvac, recent, acceptedPercent };
}

module.exports = {
  NBSP,
  DEFAULT_PAYMENT,
  DEFAULT_RESPONSABLE,
  STATUSES,
  divRound,
  parseDecimal,
  formatFixed,
  formatMoney,
  formatSignedMoney,
  formatQtyInput,
  formatQtyPdf,
  formatMargin,
  saleFromMargin,
  marginFromSale,
  lineTotalCents,
  percentOf,
  summarize,
  summarizeOptions,
  todayISO,
  isValidISODate,
  addDays,
  formatDate,
  formatBrusselsDate,
  isEmail,
  cleanText,
  ingressBase,
  statusLabel,
  formatTodayLabel,
  homeSummary,
};
