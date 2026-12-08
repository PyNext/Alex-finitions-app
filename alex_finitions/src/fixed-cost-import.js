'use strict';

const { cleanText, divRound, formatMoney, isValidISODate, parseDecimal, todayISO } = require('./format');
const { bankInvoiceReference, bankSalesReference } = require('./bank-references');
const { reviewExisting } = require('./fixed-cost-review');
const normalize = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function csvRows(buffer) {
  let text;
  if (buffer[0] === 255 && buffer[1] === 254) text = buffer.toString('utf16le');
  else {
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
    catch { text = new TextDecoder('windows-1252').decode(buffer); }
  }
  text = text.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], field = '', quoted = false, closed = false;
  const cell = () => { row.push(field.trim()); field = ''; closed = false; };
  const end = () => {
    cell();
    if (row.some(Boolean)) rows.push(row);
    row = [];
    if (rows.length > 20000) throw new Error('Cet export dépasse 20 000 lignes.');
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') { quoted = false; closed = true; }
      else field += c;
    } else if (c === ';') cell();
    else if (c === '\r' || c === '\n') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      end();
    } else if (c === '"' && !field.trim() && !closed) { field = ''; quoted = true; }
    else if (!closed || /\s/.test(c)) field += c;
    else throw new Error('Une cellule CSV est mal fermée.');
  }
  if (quoted) throw new Error('Le CSV est incomplet : guillemet non fermé.');
  if (row.length || field) end();
  return rows;
}

function readBankDate(s) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
  const iso = m ? `${m[3]}-${m[2]}-${m[1]}` : s;
  return isValidISODate(iso) ? iso : null;
}

function parseBelfius(buffer) {
  const rows = csvRows(buffer);
  const index = rows.findIndex((row) => row.map(normalize).includes('numero de transaction') && row.map(normalize).includes('montant'));
  if (index < 0) throw new Error('Format non reconnu. Utilise l’export CSV des transactions Belfius.');
  const columns = rows[index].map(normalize);
  const get = (...names) => names.map((name) => columns.indexOf(name)).find((n) => n >= 0);
  const account = get('compte'), date = get('date de comptabilisation', 'date comptable');
  const statement = get('numero d extrait'), transaction = get('numero de transaction');
  const name = get('nom contrepartie contient', 'nom contrepartie', 'nom de la contrepartie');
  const label = get('transaction'), amount = get('montant'), currency = get('devise');
  if ([account, date, statement, transaction, name, label, amount, currency].some((n) => n === undefined)) {
    throw new Error('Il manque une colonne de l’export Belfius. Réexporte les transactions sans modifier le CSV.');
  }
  const peer = get('compte contrepartie');
  const booking = get('date valeur');
  const country = get('code pays');
  const message = get('communications', 'communication');
  const seenReferences = new Map(), occurrences = new Map();
  return rows.slice(index + 1).flatMap((row, i) => {
    if (row.length !== columns.length) throw new Error(`La ligne de transaction ${i + 1} est incomplète.`);
    const day = readBankDate(row[date]);
    const raw = row[amount].replace(/\s/g, '').replace(/−/g, '-');
    const cents = /^[+-]?\d+(?:[,.]\d{1,2})?$/.test(raw) ? parseDecimal(raw, 2) : null;
    const iban = row[account].replace(/\s/g, '').toUpperCase();
    if (!day || !Number.isSafeInteger(cents) || !iban || !row[currency]) {
      throw new Error(`La ligne de transaction ${i + 1} contient une date, un montant ou une référence invalide.`);
    }
    const currencyCode = row[currency].toUpperCase();
    // Belfius transaction exports can leave both statement and transaction numbers empty.
    // Preserve two identical payments in one export while removing their overlap in another.
    const fingerprint = JSON.stringify([iban, day, cents, currencyCode, readBankDate(row[booking]) || '',
      row[peer]?.replace(/\s/g, '').toUpperCase() || '', normalize(row[name]), normalize(row[label]), normalize(row[message])]);
    let sequence = null;
    if (/^\d{1,15}$/.test(row[statement]) && /^\d{1,15}$/.test(row[transaction])) {
      sequence = [iban, day.slice(0, 4), Number(row[statement]), Number(row[transaction])].join('|');
      if (seenReferences.has(sequence)) {
        if (seenReferences.get(sequence) !== fingerprint) throw new Error('Une référence bancaire désigne deux opérations différentes.');
        return [];
      }
      seenReferences.set(sequence, fingerprint);
    }
    const position = (occurrences.get(fingerprint) || 0) + 1;
    occurrences.set(fingerprint, position);
    const payee = cleanText(row[name]).slice(0, 75);
    const explicitCountry=String(row[country]||'').trim().toUpperCase();
    const countryHint=/^[A-Z]{2}$/.test(explicitCountry)?explicitCountry:(/^([A-Z]{2})\d{2}/.exec(String(row[peer]||'').replace(/\s/g,'').toUpperCase())?.[1]||'');
    return [{ account: iban, day, cents, sequence,countryHint, invoiceReference:cents>0 ? bankInvoiceReference(row[message]) : '', salesReference:cents>0 ? bankSalesReference(row[message]) : '', key: JSON.stringify([fingerprint, position]), payee, label: normalize(row[label]).slice(0, 180), memo: normalize(row[message]).slice(0, 200), currency: currencyCode }];
  });
}

// These clues suggest a category, never a frequency by themselves.
const categories = [
  ['Téléphone / internet', /\b(orange|proximus|telenet|voo|base telecom|mobile vikings|edpnet|scarlet|hey telecom|telecom)\b/],
  ['Assurance', /\b(assurance[s]?|verzekering(en)?|axa|ethias|ag insurance|baloise|p v assurance[s]?|allianz|vivium|yuzzu|protection juridique|das belgique)\b/],
  ['Énergie / eau', /\b(engie|luminus|totalenergies|mega energie|swde|electricite|electriciteit)\b/],
  ['Frais bancaires', /\b(frais de gestion|frais de compte|frais bancaires|forfait compte|frais de forfait|frais de tenue)\b/],
  ['Abonnement / logiciel', /\b(vertuoza|octopus|microsoft|adobe|google workspace)\b/],
  ['Cotisations / secrétariat social', /\b(xerius|sd worx|securex|partena professional|liantis|acerta)\b/],
];
const periods = { mois: [24, 37], trimestre: [75, 110], an: [330, 400] };
const elapsed = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

function cadence(items) {
  if (items.length < 2) return '';
  const gaps = items.slice(1).map((r, i) => elapsed(items[i].day, r.day));
  return Object.keys(periods).find((key) => gaps.every((n) => n >= periods[key][0] && n <= periods[key][1])) || '';
}

function suggestFixedCosts(buffers, existing = [], today = todayISO()) {
  const transactions = new Map();
  let duplicates = 0;
  const accounts = new Set();
  for (const buffer of buffers) {
    for (const row of parseBelfius(buffer)) {
      accounts.add(row.account);
      if (accounts.size > 1) throw new Error('Choisis des CSV d’un seul compte à la fois.');
      if (transactions.has(row.key)) {
        duplicates++;
      } else transactions.set(row.key, row);
    }
  }
  return suggestFromTransactions([...transactions.values()],existing,today,{duplicates});
}

function suggestFromTransactions(transactions,existing=[],today=todayISO(),{duplicates=0}={}) {
  let rejectedCurrency=0;
  const review = reviewExisting(transactions, existing.filter(cost=>Number.isSafeInteger(cost.id)), cadence, today);
  const groups = new Map();
  for (const row of transactions) {
    if (row.currency !== 'EUR') { rejectedCurrency++; continue; }
    if (row.cents >= 0 || !Number.isSafeInteger(row.cents) || -row.cents > 999999999) continue;
    const category = categories.find(([, pat]) => pat.test(normalize(row.payee) + ' ' + row.label))?.[0] || '';
    const name = row.payee || (category === 'Frais bancaires' ? category : '');
    if (!name) continue;
    const group = groups.get(normalize(name)) || { name, category, items: [] };
    group.category ||= category;
    group.items.push({ day: row.day, cents: -row.cents });
    groups.set(normalize(name), group);
  }
  const suggestions = [];
  const existingTitles = new Set(existing.map((item) => normalize(item.title)));
  for (const { name, category, items } of groups.values()) {
    items.sort((a, b) => a.day.localeCompare(b.day));
    const perAmount = new Map();
    for (const item of items) {
      if (!perAmount.has(item.cents)) perAmount.set(item.cents, []);
      perAmount.get(item.cents).push(item);
    }
    const stable = [...perAmount.values()].map((bucket) => ({ bucket, frequency: cadence(bucket) }))
      .filter(({ frequency }) => frequency);
    const fullCadence = cadence(items);
    const matches = stable.length ? stable
      : category ? [{ bucket: items, frequency: fullCadence }] : [];
    for (const { bucket, frequency } of matches) {
      const cents = frequency ? divRound(bucket.reduce((sum, n) => sum + n.cents, 0), bucket.length) : bucket.at(-1).cents;
      const title = (stable.length > 1 ? `${name} · ${formatMoney(cents)}` : name).slice(0, 100);
      suggestions.push({
        title, category, frequency, cents, count: bucket.length,
        series: [normalize(name), stable.length ? frequency : '', stable.length ? cents : null],
        latest: bucket.at(-1).day,
        variable: new Set(bucket.map((item) => item.cents)).size > 1,
        already: existingTitles.has(normalize(title)) || review.reserved.has(normalize(name)),
      });
    }
  }
  const days = transactions.map((item) => item.day).sort();
  suggestions.sort((a, b) => Number(a.already) - Number(b.already) || Number(Boolean(b.frequency)) - Number(Boolean(a.frequency))
    || Number(Boolean(b.category)) - Number(Boolean(a.category)) || a.title.localeCompare(b.title, 'fr'));
  return { suggestions: suggestions.slice(0, 100), omitted: Math.max(0, suggestions.length - 100),
    count: transactions.length, duplicates, rejectedCurrency, from: days[0], to: days.at(-1), updates: review.updates, ambiguous: review.unresolved };
}

module.exports = { parseBelfius, suggestFixedCosts, suggestFromTransactions, fixedCostImportKey: normalize };
