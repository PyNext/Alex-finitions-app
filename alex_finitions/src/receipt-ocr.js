'use strict';

const { execFile } = require('node:child_process');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { promisify } = require('node:util');
const { isValidISODate, formatFixed } = require('./format');
const { purchaseVat } = require('./chantier');
const { EXTENSIONS } = require('./receipt-photos');

const run = promisify(execFile);
const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/[’‘]/g, "'").toLowerCase();
const legal = /\b(?:srl|sprl|sa|sarl|bvba|bv|nv|ltd|gmbh)\.?$/i;
const supplierKey = (s) => fold(s || '').replace(legal, '').replace(/[^a-z0-9]/g, '');

function receiptDate(input) {
  let day = input.trim();
  const match = /^(\d{1,2})[/.-](\d{1,2})[/.-](20\d{2})$/.exec(day);
  if (match) day = match[3] + '-' + match[2].padStart(2, '0') + '-' + match[1].padStart(2, '0');
  return isValidISODate(day) ? day : '';
}

function receiptAmount(input) {
  let value = input.trim().replace(/^(?:EUR|€)\s*|\s*(?:EUR|€)$/gi, '').trim();
  if (!/^(?:\d+|\d{1,3}(?:[ .\u00a0\u202f]\d{3})+)[,.]\d{2}$/.test(value)) return null;
  const cents = Number(value.replace(/[ .\u00a0\u202f,]/g, ''));
  return Number.isSafeInteger(cents) && cents <= 1000000000 ? cents : null;
}

function readReceiptFields(text, ownCompany) {
  const lines = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 350);
  // Match named fields only. An order number or a due date is not a fallback.
  const labelled = (prefix, parse) => {
    const values = new Set();
    for (const [i, line] of lines.entries()) {
      const match = prefix.exec(fold(line));
      if (!match) continue;
      const raw = line.slice(match[0].length).trim() || lines[i + 1] || '';
      const value = parse(raw);
      if (value !== '' && value != null) values.add(value);
    }
    return values.size === 1 ? values.values().next().value : '';
  };
  const cleanSupplier = (s) => {
    const name = s.trim();
    const key = supplierKey(name);
    return key && key !== supplierKey(ownCompany) && key !== 'alexfinitions' && name.length <= 120
      && /\p{L}/u.test(name) && !/@|https?:|\+\d|\bBE\s*[01]\d{3}/i.test(name)
      && !/^(?:client|factur|bill|klant|acheteur|command|adresse)\b/i.test(name) ? name : '';
  };
  const supplier = labelled(/^(?:fournisseur|vendeur|leverancier|verkoper|supplier)\s*:\s*/, cleanSupplier);
  const headers = [...new Set(lines.slice(0, 6).filter(s => legal.test(s)).map(cleanSupplier).filter(Boolean))];
  const invoice = labelled(/^(?:facture\s*(?:n(?:[°ºo]|umero)\.?|#)|(?:n(?:[°ºo]|umero)\.?|#)\s*(?:de\s+)?facture|factuurnummer|factuur\s*nr\.?|invoice\s*(?:number|no\.?|#))\s*[:#]?\s*/, s => {
    return /^(?=.*\d)[\p{L}\d][\p{L}\d./_-]{0,49}$/u.test(s) ? s : '';
  });
  const day = labelled(/^(?:date\s+(?:(?:de\s+(?:la\s+)?)?facture|de\s+facturation)|factuurdatum|invoice\s+date)\s*:?\s*/, receiptDate)
    || labelled(/^date\s*:\s*/, receiptDate);
  const totalHt = labelled(/^(?:total\s+(?:h\.?t\.?v\.?a\.?|h\.?t\.?|hors\s+tva|excl\.?\s*btw|excl\.?\s*vat)|(?:montant|net)\s+(?:htva|hors\s+tva)|(?:totaal|bedrag)\s+excl\.?\s*btw|total\s+before\s+tax)\s*:?\s*/, receiptAmount);
  const totalTax = labelled(/^(?:total\s+(?:tva|btw|vat)|totaal\s+btw|(?:tva|btw|vat)\s+total(?:e)?)\s*:?\s*/, receiptAmount);
  const totalGross = labelled(/^(?:total\s+(?:t\.?v\.?a\.?c\.?|t\.?t\.?c\.?|tva\s+comprise|incl\.?\s*(?:btw|vat))|totaal\s+incl\.?\s*btw)\s*:?\s*/, receiptAmount);
  const fields = {};
  if (supplier || headers.length === 1) fields.supplier = supplier || headers[0];
  if (invoice) fields.invoice = invoice;
  if (day) fields.day = day;
  if (typeof totalHt === 'number') fields.net = formatFixed(totalHt, 2);
  return { fields, vatMismatch: typeof totalHt === 'number' && (
    (typeof totalTax === 'number' && Math.abs(totalTax - purchaseVat(totalHt)) > 1)
    || (typeof totalGross === 'number' && Math.abs(totalGross - totalHt - purchaseVat(totalHt)) > 1)
  ) };
}

async function readReceiptPhoto(photo, ownCompany) {
  const dir = await mkdtemp(join(tmpdir(), 'batibot-ocr-'));
  const opts = { cwd: dir, timeout: 18000, maxBuffer: 128 * 1024, env: { ...process.env, OMP_THREAD_LIMIT: '1' } };
  try {
    let path = join(dir, 'photo.' + EXTENSIONS[photo.mime]);
    await writeFile(path, photo.buffer, { mode: 0o600 });
    if (photo.mime === 'image/heic') {
      const converted = join(dir, 'photo.jpg');
      await run('heif-convert', [path, converted], { ...opts, timeout: 7000 });
      path = converted;
    }
    const { stdout } = await run('tesseract', [path, 'stdout', '-l', 'fra+nld+eng', '--psm', '6'], opts);
    return readReceiptFields(stdout, ownCompany);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

module.exports = { readReceiptFields, readReceiptPhoto };
