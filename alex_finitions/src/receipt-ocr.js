'use strict';

const { execFile } = require('node:child_process');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { promisify } = require('node:util');
const { isValidISODate, formatFixed } = require('./format');
const { purchaseVat } = require('./chantier');
const { EXTENSIONS } = require('./receipt-photos');
const { buyerReference } = require('./purchase-chantier-match');

const run = promisify(execFile);
const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/[’‘]/g, "'").toLowerCase();
const legal = /\b(?:srl|sprl|sa|sarl|bvba|bv|nv|ltd|gmbh)\.?$/i;
const supplierKey = (s) => fold(s || '').replace(legal, '').replace(/[^a-z0-9]/g, '');

function receiptDate(input) {
  const printedDate = /^(20\d{2}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}[/.-]20\d{2})(?=\s|$)/.exec(input.trim());
  if (!printedDate) return '';
  let day = printedDate[1];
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

function hasUnpaidStatus(text) {
  return /\b(?:niet\s+betaald|non\s+paye|not\s+paid|unpaid|onbetaald|partiellement\s+paye|gedeeltelijk\s+betaald|partially\s+paid)\b/i.test(fold(text));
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
    const withoutBuyer = s.split(/\b(?:koper|acheteur|client|buyer|klant)\s*:/i)[0].trim();
    // Two-column OCR can concatenate the legal seller with the buyer name.
    const name = withoutBuyer.match(/^(.+?\b(?:srl|sprl|sa|sarl|bvba|bv|nv|ltd|gmbh)\.?)(?=\s|$)/i)?.[1] || withoutBuyer;
    const key = supplierKey(name);
    return key && key !== supplierKey(ownCompany) && key !== 'alexfinitions' && name.length <= 120
      && /\p{L}/u.test(name) && !/@|https?:|\+\d|\bBE\s*[01]\d{3}/i.test(name)
      && !/[:/]|^(?:client|facture|factuur|bill|klant|acheteur|buyer|koper|commande|adresse|vendeur|verkoper|seller|fournisseur|supplier)\b/i.test(name) ? name : '';
  };
  const sellers = new Set();
  for (const [i, line] of lines.entries()) {
    const sellerLabel = /^(?:fournisseur|vendeur|leverancier|verkoper|supplier|seller)\b\s*:?\s*/i.exec(line);
    if (!sellerLabel) continue;
    const raw = line.slice(sellerLabel[0].length).trim();
    const explicit = cleanSupplier(raw);
    if (explicit) sellers.add(explicit);
    else {
      for (const next of lines.slice(i + 1, i + 4)) {
        // Do not assume a company below an explicitly separate buyer heading is the seller.
        if (/^(?:koper|acheteur|buyer|klant|client)\s*:?$/i.test(next)) break;
        const candidate = cleanSupplier(next);
        if (candidate) { sellers.add(candidate); break; }
      }
    }
  }
  const supplier = sellers.size === 1 ? sellers.values().next().value : '';
  const headers = [...new Set(lines.slice(0, 6).filter(s => legal.test(s)).map(cleanSupplier).filter(Boolean))];
  const invoice = labelled(/^(?:facture\s*(?:n(?:[°ºo]|umero)\.?|#)|(?:n(?:[°ºo]|umero)\.?|#)\s*(?:de\s+)?facture|factuurnummer|factuur\s*nr\.?|invoice\s*(?:number|no\.?|#))\s*[:#]?\s*/, s => {
    return /^(?=.*\d)[\p{L}\d][\p{L}\d./_-]{0,49}$/u.test(s) ? s : '';
  });
  const reference = labelled(/^(?:(?:reference|referentie)(?:\s+(?:de\s+)?facture)?|factuurreferentie|invoice\s+reference)\b\s*[:.-]?\s*/, s => {
    const value = /^[\p{L}\d][\p{L}\d./_-]{0,59}/u.exec(s)?.[0] || '';
    return /\d/.test(value) ? value : '';
  }) || labelled(/^ikea\s+referentie\b\s*[:.-]?\s*/, s => /^(\d{10})(?=\s|$)/.exec(s)?.[1] || '');
  const markedPaid = lines.some(line => /^(?:(?:btw\s+tarief|tva|vat rate)\s+)?(?:betaald|paye|paid)(?:\s*[/|]\s*(?:betaald|paye|paid))*[.!]?$/i.test(fold(line)))
    && !hasUnpaidStatus(text);
  const day = labelled(/^(?:date\s+(?:(?:de\s+(?:la\s+)?)?facture|de\s+facturation)|factuurdat(?:um|ue)|invoice\s+date)\s*:?\s*/, receiptDate)
    || labelled(/^date\s*:\s*/, receiptDate);
  const totalHt = labelled(/^(?:total\s+(?:h\.?t\.?v\.?a\.?|h\.?t\.?|hors\s+tva|excl\.?\s*btw|excl\.?\s*vat)|(?:montant|net)\s+(?:htva|hors\s+tva)|(?:totaal|bedrag)\s+excl\.?\s*btw|total\s+before\s+tax)\s*:?\s*/, receiptAmount);
  const totalTax = labelled(/^(?:total\s+(?:tva|btw|vat)|totaal\s+btw|(?:tva|btw|vat)\s+total(?:e)?)\s*:?\s*/, receiptAmount);
  const totalGross = labelled(/^(?:total\s+(?:t\.?v\.?a\.?c\.?|t\.?t\.?c\.?|tva\s+comprise|incl\.?\s*(?:btw|vat))|totaal\s+incl\.?\s*btw)\s*:?\s*/, receiptAmount);
  // A bilingual footer sometimes separates the total label, caption and number.
  const dutchTotals = new Set();
  for (const [i, line] of lines.entries()) {
    const label = /^(?:detail\s+btw\s*:?\s+)?totaal[ -]*bedra[gq]\b\s*[:.]?\s*/.exec(fold(line));
    if (!label) continue;
    let raw = line.slice(label[0].length).trim();
    if (!raw || /^(?:eur|€)$/i.test(raw)) {
      let j = i + 1;
      if (/^(?:montant total|total amount)(?:\s*[/|]\s*(?:montant total|total amount))?\s*:?$/i.test(fold(lines[j] || ''))) j++;
      raw = lines[j] || '';
    }
    const cents = receiptAmount(raw);
    if (cents !== null) dutchTotals.add(cents);
  }
  const finalGross = typeof totalGross === 'number' ? totalGross
    : dutchTotals.size === 1 ? dutchTotals.values().next().value : '';

  const fields = {};
  if (supplier || (sellers.size === 0 && headers.length === 1)) fields.supplier = supplier || headers[0];
  if (invoice) fields.invoice = invoice;
  if (day) fields.day = day;
  if (reference) fields.reference = reference;
  if (markedPaid) fields.payment = 'Payé';
  if (typeof totalHt === 'number') fields.net = formatFixed(totalHt, 2);
  return { fields, ...(typeof finalGross === 'number' ? { gross: formatFixed(finalGross, 2) } : {}), vatMismatch: typeof totalHt === 'number' && (
    (typeof totalTax === 'number' && Math.abs(totalTax - purchaseVat(totalHt)) > 1)
    || (typeof finalGross === 'number' && Math.abs(finalGross - totalHt - purchaseVat(totalHt)) > 1)
  ) };
}

function registeredVat(text) {
  const preferred = new Set(), rows = [];
  for (const original of text.split(/\r?\n/).slice(0,350)) {
    const line = fold(original.trim());
    const total = /^(?:total\s+(?:t\.?v\.?a\.?|btw|vat)|totaal\s+btw|(?:t\.?v\.?a\.?|btw|vat)\s+total(?:e)?)\s*[:=]?\s*(.+)$/.exec(line);
    if (total) {
      const cents = receiptAmount(total[1]);
      if (cents !== null) preferred.add(cents);
    }
    const explicit = /^(?:\d{2,5}\s+)?(?:t\.?v\.?a\.?|btw|vat)\s*\(\s*(?:tarif\s+)?\d+(?:[,.]\d+)?\s*%\s*\)\s+\(\s*base\s+[^)]+\)\s+(\d+[,.]\d{2})\s*$/.exec(line);
    if (explicit) rows.push(receiptAmount(explicit[1]));
  }
  if (preferred.size === 1) return formatFixed([...preferred][0], 2);
  if (!preferred.size && rows.length === 1 && rows[0] !== null) return formatFixed(rows[0], 2);
  return '';
}

function readRegisteredReceipt(text, ownCompany) {
  const result = readReceiptFields(text, ownCompany);
  const gross = text.split(/\r?\n/).slice(0,350).flatMap(line => {
    const m = /^\s*(?:total\s*(?:a payer)?|montant a payer)\s*[:=]?\s+(.+?)\s*$/.exec(fold(line));
    const cents = m && receiptAmount(m[1]);
    return Number.isInteger(cents) ? [cents] : [];
  });
  return { ...result, jobReference: buyerReference(text), vat: registeredVat(text), gross: result.gross || (new Set(gross).size === 1 ? formatFixed(gross[0],2) : '') };
}

const THUMB_W = 160;
const THUMB_H = 320;
const median = (n) => [...n].sort((a, b) => a - b)[Math.floor(n.length / 2)];

function documentBounds(thumb, w, h) {
  if (thumb.length !== THUMB_W * THUMB_H) return null;
  const groups = [];
  let rows = [];
  for (let y = 0; y < THUMB_H; y++) {
    const row = thumb.subarray(y * THUMB_W, (y + 1) * THUMB_W);
    const left = row.findIndex(value => value >= 214);
    const right = row.findLastIndex(value => value >= 214);
    const span = right - left + 1;
    if (left < 6 || right >= THUMB_W - 6 || span < THUMB_W * 0.53) continue;
    const bright = row.subarray(left, right + 1).reduce((n, value) => n + (value >= 205), 0);
    if (bright < 0.73 * span || row[3] > 120 || row[THUMB_W - 4] > 120) continue;
    if (rows.length && y - rows.at(-1).y > 13) {
      groups.push(rows);
      rows = [];
    }
    rows.push({ left, right, y });
  }
  groups.push(rows);
  const page = groups.sort((a, b) => b.length - a.length)[0];
  if (!page || page.length < 65 || page.at(-1).y - page[0].y < THUMB_H * 0.36) return null;
  const left = Math.max(0, median(page.map(r => r.left)) - 1);
  const right = Math.min(THUMB_W, median(page.map(r => r.right)) + 2);
  const top = Math.max(0, page[0].y - 1);
  const bottom = Math.min(THUMB_H, page.at(-1).y + 3);
  const x = Math.floor(left * w / THUMB_W);
  const y = Math.floor(top * h / THUMB_H);
  return [Math.ceil(right * w / THUMB_W) - x, Math.ceil(bottom * h / THUMB_H) - y, x, y];
}

async function preparePhoto(path, dir, opts) {
  const limits = ['-limit', 'memory', '96MiB', '-limit', 'map', '192MiB', '-limit', 'disk', '256MiB',
    '-limit', 'thread', '1', '-limit', 'width', '12000', '-limit', 'height', '12000'];
  const normalized = join(dir, 'normalisee.png');
  const prepared = join(dir, 'lecture.png');
  const bounded = { ...opts, timeout: 5000 };
  try {
    const { stdout } = await run('convert', [...limits, path, '-auto-orient', '+repage', '-resize', '1900x3500>',
      '-write', normalized, '-format', '%w %h', 'info:'], bounded);
    const [w, h] = stdout.trim().split(/\s+/).map(Number);
    const small = await run('convert', [...limits, normalized, '-colorspace', 'Gray', '-resize', THUMB_W + 'x' + THUMB_H + '!', '-depth', '8', 'gray:-'],
      { ...bounded, encoding: 'buffer' });
    const bounds = documentBounds(small.stdout, w, h);
    if (!bounds) return normalized;
    const [cw, ch, x, y] = bounds;
    await run('convert', [...limits, normalized, '-crop', cw + 'x' + ch + '+' + x + '+' + y, '+repage', '-resize',
      '1550x3072', prepared], bounded);
    return prepared;
  } catch {
    return path;
  }
}

async function readReceiptPhoto(photo, ownCompany, forRegister = false) {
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
    path = await preparePhoto(path, dir, opts);
    const { stdout } = await run('tesseract', [path, 'stdout', '-l', 'fra+nld+eng', '--psm', '6'], opts);
    const result = forRegister ? readRegisteredReceipt(stdout, ownCompany) : readReceiptFields(stdout, ownCompany);
    if (!result.gross && !result.fields.net) {
      // A totals box can be sparse even when the main invoice is a dense table.
      // Keep only the explicitly labelled TVAC from the footer pass; never turn it into HTVA.
      try {
        const footer = join(dir, 'totaux.png');
        await run('convert', ['-limit', 'thread', '1', '-limit', 'memory', '96MiB', '-limit', 'map', '192MiB',
          '-limit', 'width', '12000', '-limit', 'height', '12000', path, '-gravity', 'southeast',
          '-crop', '76%x30%+0+0', '+repage', '-resize', '1400x1250', footer], { ...opts, timeout: 3500 });
        const sparse = await run('tesseract', [footer, 'stdout', '-l', 'fra+nld+eng', '--psm', '11'],
          { ...opts, timeout: 6000 });
        const fromFooter = readReceiptFields(sparse.stdout, ownCompany);
        if (fromFooter.gross) result.gross = fromFooter.gross;
        if (fromFooter.fields.payment === 'Payé' && !hasUnpaidStatus(stdout)) result.fields.payment = 'Payé';
      } catch { /* The main pass remains available. */ }
    }
    if (!result.fields.reference && /referen/i.test(fold(stdout))) {
      // Re-read the left header when a reference label is visible but its value
      // is unclear among adjacent invoice columns.
      try {
        const header = join(dir, 'reference.png');
        await run('convert', ['-limit', 'thread', '1', path, '-gravity', 'northwest',
          '-crop', '55%x49%+0+0', '+repage', '-resize', '1350x3000', header], { ...opts, timeout: 3000 });
        const head = await run('tesseract', [header, 'stdout', '-l', 'fra+nld+eng', '--psm', '6'],
          { ...opts, timeout: 6000 });
        const ref = readReceiptFields(head.stdout, ownCompany).fields.reference;
        if (ref) result.fields.reference = ref;
      } catch { /* Leave an unreadable reference blank. */ }
    }
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

module.exports = { readReceiptFields, readReceiptPhoto, readRegisteredReceipt };
