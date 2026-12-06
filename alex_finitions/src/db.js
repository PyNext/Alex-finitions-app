'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { createChantierStore } = require('./chantier');
const { reducedVatNoticeFromQuote } = require('./invoice');

const DEFAULT_SETTINGS = {
  company_name: 'Alex Finitions SRL',
  street: 'Excelsiorlaan 10',
  postal_code: '1930',
  city: 'Zaventem',
  country: 'Belgique',
  vat_number: 'BE0800478939',
  phone: '+32 491 88 84 24',
  email: 'alexfinitions@gmail.com',
  iban: 'BE10 0689 4825 0304',
  logo_path: '',
};

let db;
let chantierStore;

function plain(row) {
  if (!row) return null;
  return { ...row };
}

function openDatabase(dataDir) {
  if (db) {
    try {
      db.close();
    } catch {
      /* déjà fermée */
    }
    db = null;
  }
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true });
  db = new DatabaseSync(path.join(dataDir, 'app.db'));
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  migrate();
  chantierStore = createChantierStore(db, withTransaction);
  return db;
}

function closeDatabase() {
  if (!db) return;
  try {
    db.close();
  } catch {
    /* ignore */
  }
  db = null;
  chantierStore = null;
}

function migrate() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS clients (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      vat_number TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      billing_address TEXT NOT NULL DEFAULT '',
      jobsite_address TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS articles (
      id INTEGER PRIMARY KEY,
      description TEXT NOT NULL,
      unit TEXT NOT NULL,
      purchase_cents INTEGER NOT NULL CHECK (purchase_cents >= 0),
      margin_bps INTEGER NOT NULL,
      sale_cents INTEGER NOT NULL CHECK (sale_cents >= 0),
      vat_rate INTEGER NOT NULL CHECK (vat_rate IN (6, 21)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS quotes (
      id INTEGER PRIMARY KEY,
      number TEXT NOT NULL UNIQUE,
      date TEXT NOT NULL,
      validity_days INTEGER NOT NULL,
      reference TEXT NOT NULL DEFAULT '',
      responsable TEXT NOT NULL DEFAULT '',
      client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
      client_name TEXT NOT NULL DEFAULT '',
      client_vat TEXT NOT NULL DEFAULT '',
      client_email TEXT NOT NULL DEFAULT '',
      client_phone TEXT NOT NULL DEFAULT '',
      client_billing_address TEXT NOT NULL DEFAULT '',
      jobsite_address TEXT NOT NULL DEFAULT '',
      default_vat_rate INTEGER NOT NULL CHECK (default_vat_rate IN (6, 21)),
      payment_conditions TEXT NOT NULL DEFAULT '',
      remarks TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('brouillon', 'a_envoyer', 'envoye', 'accepte', 'refuse')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS quote_lines (
      id INTEGER PRIMARY KEY,
      quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      line_type TEXT NOT NULL CHECK (line_type IN ('titre', 'sous_titre', 'texte', 'poste')),
      description TEXT NOT NULL DEFAULT '',
      quantity_milli INTEGER NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT '',
      unit_price_cents INTEGER NOT NULL DEFAULT 0,
      vat_rate INTEGER NOT NULL DEFAULT 21 CHECK (vat_rate IN (6, 21))
    );

    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      company_name TEXT NOT NULL,
      street TEXT NOT NULL,
      postal_code TEXT NOT NULL,
      city TEXT NOT NULL,
      country TEXT NOT NULL,
      vat_number TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT NOT NULL,
      iban TEXT NOT NULL,
      logo_path TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY,
      quote_id INTEGER NOT NULL UNIQUE REFERENCES quotes(id) ON DELETE RESTRICT,
      quote_number TEXT NOT NULL,
      number TEXT UNIQUE,
      sequence_year INTEGER,
      sequence_number INTEGER,
      date TEXT NOT NULL,
      due_date TEXT NOT NULL,
      client_id INTEGER,
      client_name TEXT NOT NULL DEFAULT '',
      client_vat TEXT NOT NULL DEFAULT '',
      client_email TEXT NOT NULL DEFAULT '',
      client_phone TEXT NOT NULL DEFAULT '',
      client_billing_address TEXT NOT NULL DEFAULT '',
      jobsite_address TEXT NOT NULL DEFAULT '',
      default_vat_rate INTEGER NOT NULL CHECK (default_vat_rate IN (6, 21)),
      reduced_vat_notice TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon', 'validee', 'payee')),
      paid_on TEXT,
      company_snapshot TEXT,
      logo_snapshot BLOB,
      UNIQUE (sequence_year, sequence_number),
      CHECK (
        (status = 'brouillon' AND number IS NULL AND sequence_year IS NULL AND sequence_number IS NULL AND company_snapshot IS NULL)
        OR (status IN ('validee', 'payee') AND number IS NOT NULL AND sequence_year IS NOT NULL AND sequence_number > 0 AND company_snapshot IS NOT NULL)
      ),
      CHECK ((status = 'payee' AND paid_on IS NOT NULL) OR (status != 'payee' AND paid_on IS NULL))
    );

    CREATE TABLE IF NOT EXISTS invoice_lines (
      invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      line_type TEXT NOT NULL CHECK (line_type IN ('titre', 'sous_titre', 'texte', 'poste')),
      description TEXT NOT NULL,
      quantity_milli INTEGER NOT NULL,
      unit TEXT NOT NULL,
      unit_price_cents INTEGER NOT NULL,
      vat_rate INTEGER NOT NULL CHECK (vat_rate IN (6, 21)),
      PRIMARY KEY (invoice_id, position)
    );

    CREATE TABLE IF NOT EXISTS fixed_costs (
      id INTEGER PRIMARY KEY,
      title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 100),
      amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents BETWEEN 1 AND 999999999),
      frequency TEXT NOT NULL CHECK (frequency IN ('mois', 'trimestre', 'an'))
    );

    CREATE TABLE IF NOT EXISTS dashboard_purchase_vat (
      quarter_start TEXT PRIMARY KEY NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents BETWEEN 0 AND 999999999)
    );

    CREATE INDEX IF NOT EXISTS idx_quotes_status ON quotes(status);
    CREATE INDEX IF NOT EXISTS idx_lines_quote ON quote_lines(quote_id, position);
  `);

  ensureColumn('settings', 'smtp_user', "smtp_user TEXT NOT NULL DEFAULT 'alexfinitions@gmail.com'");
  ensureColumn('settings', 'smtp_password', "smtp_password TEXT NOT NULL DEFAULT ''");
  ensureColumn('settings', 'smtp_from_name', "smtp_from_name TEXT NOT NULL DEFAULT 'Alex Finitions'");
  ensureColumn('quotes', 'sent_at', "sent_at TEXT NOT NULL DEFAULT ''");
  ensureColumn('quote_lines', 'is_optional', 'is_optional INTEGER NOT NULL DEFAULT 0 CHECK (is_optional IN (0, 1))');
  ensureColumn('quotes', 'sent_to', "sent_to TEXT NOT NULL DEFAULT ''");
  ensureColumn('clients', 'default_vat_rate', 'default_vat_rate INTEGER NOT NULL DEFAULT 21');
  ensureColumn('clients', 'billing_address_point', "billing_address_point TEXT NOT NULL DEFAULT ''");
  ensureColumn('clients', 'jobsite_point', "jobsite_point TEXT NOT NULL DEFAULT ''");
  ensureColumn('clients', 'client_type', "client_type TEXT NOT NULL DEFAULT '' CHECK (client_type IN ('', 'contact', 'entreprise'))");

  const count = db.prepare('SELECT COUNT(*) AS c FROM settings').get().c;
  if (Number(count) === 0) {
    db.prepare(`
      INSERT INTO settings (
        id, company_name, street, postal_code, city, country,
        vat_number, phone, email, iban, logo_path
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')
    `).run(
      DEFAULT_SETTINGS.company_name,
      DEFAULT_SETTINGS.street,
      DEFAULT_SETTINGS.postal_code,
      DEFAULT_SETTINGS.city,
      DEFAULT_SETTINGS.country,
      DEFAULT_SETTINGS.vat_number,
      DEFAULT_SETTINGS.phone,
      DEFAULT_SETTINGS.email,
      DEFAULT_SETTINGS.iban,
    );
  }
}

function ensureColumn(table, name, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((column) => column.name === name)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
  }
}

function withTransaction(fn, immediate = false) {
  db.exec(immediate ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw error;
  }
}

function nowIso() {
  return new Date().toISOString();
}

function listClients() {
  return db.prepare('SELECT * FROM clients ORDER BY name COLLATE NOCASE, id').all().map(plain);
}

function getClient(id) {
  return plain(db.prepare('SELECT * FROM clients WHERE id = ?').get(id));
}

function createClient(input) {
  const now = nowIso();
  const result = db.prepare(`
    INSERT INTO clients (
      name, vat_number, email, phone, billing_address, jobsite_address,
      default_vat_rate, client_type, jobsite_point, billing_address_point, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    input.name,
    input.vat_number || '',
    input.email || '',
    input.phone || '',
    input.billing_address || '',
    input.jobsite_address || '',
    Number(input.default_vat_rate) === 6 ? 6 : 21,
    input.client_type || '',
    input.jobsite_point || '',
    input.billing_address_point || '',
    now,
    now,
  );
  return Number(result.lastInsertRowid);
}

function updateClient(id, input) {
  db.prepare(`
    UPDATE clients SET
      name = ?, vat_number = ?, email = ?, phone = ?,
      billing_address = ?, jobsite_address = ?, default_vat_rate = ?, client_type = COALESCE(?, client_type), jobsite_point = ?, billing_address_point = ?, updated_at = ?
    WHERE id = ?
  `).run(
    input.name,
    input.vat_number || '',
    input.email || '',
    input.phone || '',
    input.billing_address || '',
    input.jobsite_address || '',
    Number(input.default_vat_rate) === 6 ? 6 : 21,
    input.client_type ?? null,
    input.jobsite_point || '',
    input.billing_address_point || '',
    nowIso(),
    id,
  );
}

function deleteClient(id) {
  db.prepare('DELETE FROM clients WHERE id = ?').run(id);
}

function listArticles() {
  return db.prepare('SELECT * FROM articles ORDER BY description COLLATE NOCASE, id').all().map(plain);
}

function getArticle(id) {
  return plain(db.prepare('SELECT * FROM articles WHERE id = ?').get(id));
}

function createArticle(input) {
  const now = nowIso();
  const result = db.prepare(`
    INSERT INTO articles (
      description, unit, purchase_cents, margin_bps, sale_cents, vat_rate, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    input.description,
    input.unit,
    input.purchase_cents,
    input.margin_bps,
    input.sale_cents,
    input.vat_rate,
    now,
    now,
  );
  return Number(result.lastInsertRowid);
}

function updateArticle(id, input) {
  db.prepare(`
    UPDATE articles SET
      description = ?, unit = ?, purchase_cents = ?, margin_bps = ?,
      sale_cents = ?, vat_rate = ?, updated_at = ?
    WHERE id = ?
  `).run(
    input.description,
    input.unit,
    input.purchase_cents,
    input.margin_bps,
    input.sale_cents,
    input.vat_rate,
    nowIso(),
    id,
  );
}

function deleteArticle(id) {
  db.prepare('DELETE FROM articles WHERE id = ?').run(id);
}

function listQuotes(status) {
  const rows = status
    ? db.prepare('SELECT * FROM quotes WHERE status = ? ORDER BY date DESC, number DESC').all(status)
    : db.prepare('SELECT * FROM quotes ORDER BY date DESC, number DESC').all();
  return rows.map((row) => plain(row));
}

function getQuote(id) {
  return plain(db.prepare('SELECT * FROM quotes WHERE id = ?').get(id));
}

function getLines(quoteId) {
  return db
    .prepare('SELECT * FROM quote_lines WHERE quote_id = ? ORDER BY position, id')
    .all(quoteId)
    .map(plain);
}

function nextNumber(year) {
  const rows = db.prepare('SELECT number FROM quotes WHERE number LIKE ?').all(`${year}-%`);
  let max = 0;
  for (const row of rows) {
    const match = /^(\d{4})-(\d+)$/.exec(row.number);
    if (match && Number(match[1]) === year) max = Math.max(max, Number(match[2]));
  }
  return `${year}-${String(max + 1).padStart(3, '0')}`;
}

function insertQuote(input) {
  const result = db.prepare(`
    INSERT INTO quotes (
      number, date, validity_days, reference, responsable, client_id,
      client_name, client_vat, client_email, client_phone, client_billing_address,
      jobsite_address, default_vat_rate, payment_conditions, remarks, status,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    input.number,
    input.date,
    input.validity_days,
    input.reference || '',
    input.responsable || '',
    input.client_id || null,
    input.client_name || '',
    input.client_vat || '',
    input.client_email || '',
    input.client_phone || '',
    input.client_billing_address || '',
    input.jobsite_address || '',
    input.default_vat_rate,
    input.payment_conditions || '',
    input.remarks || '',
    input.status,
    input.created_at,
    input.updated_at,
  );
  return Number(result.lastInsertRowid);
}

function updateQuote(id, input) {
  db.prepare(`
    UPDATE quotes SET
      date = ?, validity_days = ?, reference = ?, responsable = ?, client_id = ?,
      client_name = ?, client_vat = ?, client_email = ?, client_phone = ?,
      client_billing_address = ?, jobsite_address = ?, default_vat_rate = ?,
      payment_conditions = ?, remarks = ?, status = ?, updated_at = ?
    WHERE id = ?
  `).run(
    input.date,
    input.validity_days,
    input.reference || '',
    input.responsable || '',
    input.client_id || null,
    input.client_name || '',
    input.client_vat || '',
    input.client_email || '',
    input.client_phone || '',
    input.client_billing_address || '',
    input.jobsite_address || '',
    input.default_vat_rate,
    input.payment_conditions || '',
    input.remarks || '',
    input.status,
    input.updated_at,
    id,
  );
}

function acceptSentQuote(id) {
  return db.prepare("UPDATE quotes SET status = 'accepte', updated_at = ? WHERE id = ? AND status = 'envoye'")
    .run(nowIso(), id).changes === 1;
}

function replaceLines(quoteId, lines) {
  db.prepare('DELETE FROM quote_lines WHERE quote_id = ?').run(quoteId);
  const insert = db.prepare(`
    INSERT INTO quote_lines (
      quote_id, position, line_type, description, quantity_milli, unit, unit_price_cents, vat_rate, is_optional
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  lines.forEach((line, index) => {
    insert.run(
      quoteId,
      index,
      line.line_type,
      line.description || '',
      line.quantity_milli || 0,
      line.unit || '',
      line.unit_price_cents || 0,
      line.vat_rate === 6 ? 6 : 21,
      line.line_type === 'poste' && Number(line.is_optional) === 1 ? 1 : 0,
    );
  });
}

function getInvoice(id) {
  return plain(db.prepare('SELECT * FROM invoices WHERE id = ?').get(id));
}

function invoiceForQuote(quoteId) {
  return plain(db.prepare('SELECT id, number, status FROM invoices WHERE quote_id = ?').get(quoteId));
}

function deleteDraftInvoice(id) {
  return db.prepare("DELETE FROM invoices WHERE id = ? AND status = 'brouillon' AND number IS NULL").run(id).changes === 1;
}

function listInvoices() {
  return db.prepare(`
    SELECT id, number, quote_number, client_name, jobsite_address, status, date, due_date, paid_on
    FROM invoices ORDER BY date DESC, sequence_number DESC, id DESC
  `).all().map(plain);
}

function getInvoiceLines(id) {
  return db.prepare('SELECT * FROM invoice_lines WHERE invoice_id = ? ORDER BY position').all(id).map(plain);
}

function createInvoiceFromQuote(quoteId, date, dueDate) {
  return withTransaction(() => {
    const quote = getQuote(quoteId);
    if (!quote) return { error: 'missing' };
    const existing = invoiceForQuote(quoteId);
    if (existing) return { id: existing.id };
    if (quote.status !== 'accepte') return { error: 'not_accepted' };
    const result = db.prepare(`
      INSERT INTO invoices (
        quote_id, quote_number, date, due_date, client_id, client_name, client_vat,
        client_email, client_phone, client_billing_address, jobsite_address, default_vat_rate, reduced_vat_notice
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      quote.id, quote.number, date, dueDate, quote.client_id, quote.client_name, quote.client_vat,
      quote.client_email, quote.client_phone, quote.client_billing_address, quote.jobsite_address, quote.default_vat_rate,
      reducedVatNoticeFromQuote(quote),
    );
    const id = Number(result.lastInsertRowid);
    db.prepare(`
      INSERT INTO invoice_lines (invoice_id, position, line_type, description, quantity_milli, unit, unit_price_cents, vat_rate)
      SELECT ?, position, line_type, description, quantity_milli, unit, unit_price_cents, vat_rate FROM quote_lines WHERE quote_id = ? AND is_optional = 0
    `).run(id, quote.id);
    return { id };
  }, true);
}

function saveInvoice(id, invoice, lines, final) {
  return withTransaction(() => {
    const update = db.prepare(`
      UPDATE invoices SET date = ?, due_date = ?, client_id = ?, client_name = ?, client_vat = ?,
        client_email = ?, client_phone = ?, client_billing_address = ?, jobsite_address = ?, default_vat_rate = ?
      WHERE id = ? AND status = 'brouillon'
    `).run(
      invoice.date, invoice.due_date, invoice.client_id, invoice.client_name, invoice.client_vat,
      invoice.client_email, invoice.client_phone, invoice.client_billing_address, invoice.jobsite_address,
      invoice.default_vat_rate, id,
    );
    if (!update.changes) return false;
    db.prepare('DELETE FROM invoice_lines WHERE invoice_id = ?').run(id);
    const insert = db.prepare(`
      INSERT INTO invoice_lines (invoice_id, position, line_type, description, quantity_milli, unit, unit_price_cents, vat_rate)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    lines.forEach((line, position) => insert.run(
      id, position, line.line_type, line.description, line.quantity_milli,
      line.unit, line.unit_price_cents, line.vat_rate,
    ));
    if (final) {
      const year = Number(invoice.date.slice(0, 4));
      const { next } = db.prepare(`
        SELECT COALESCE(MAX(sequence_number), 0) + 1 AS next FROM invoices WHERE sequence_year = ?
      `).get(year);
      const number = `${year}-${String(next).padStart(3, '0')}`;
      db.prepare(`
        UPDATE invoices SET status = 'validee', number = ?, sequence_year = ?, sequence_number = ?,
          company_snapshot = ?, logo_snapshot = ?, reduced_vat_notice = ? WHERE id = ?
      `).run(number, year, next, JSON.stringify(final.company), final.logo, final.notice, id);
    }
    return true;
  }, true);
}

function markInvoicePaid(id, date) {
  return Boolean(db.prepare(`
    UPDATE invoices SET status = 'payee', paid_on = ? WHERE id = ? AND status = 'validee'
  `).run(date, id).changes);
}

function deleteQuote(id) {
  db.prepare('DELETE FROM quotes WHERE id = ?').run(id);
}

function markQuoteSent(id, sentAt, sentTo) {
  db.prepare(`
    UPDATE quotes SET status = 'envoye', sent_at = ?, sent_to = ?, updated_at = ?
    WHERE id = ?
  `).run(sentAt, sentTo, sentAt, id);
}

function getSettings() {
  return plain(db.prepare('SELECT * FROM settings WHERE id = 1').get());
}

function updateSettings(input) {
  db.prepare(`
    UPDATE settings SET
      company_name = ?, street = ?, postal_code = ?, city = ?, country = ?,
      vat_number = ?, phone = ?, email = ?, iban = ?, logo_path = ?,
      smtp_user = ?, smtp_password = ?, smtp_from_name = ?
    WHERE id = 1
  `).run(
    input.company_name,
    input.street || '',
    input.postal_code || '',
    input.city || '',
    input.country || '',
    input.vat_number || '',
    input.phone || '',
    input.email || '',
    input.iban || '',
    input.logo_path || '',
    input.smtp_user || 'alexfinitions@gmail.com',
    input.smtp_password || '',
    input.smtp_from_name || 'Alex Finitions',
  );
}

function listFixedCosts() {
  return db.prepare('SELECT id, title, amount_cents, frequency FROM fixed_costs ORDER BY id').all().map(plain);
}

function getFixedCost(id) {
  return plain(db.prepare('SELECT id, title, amount_cents, frequency FROM fixed_costs WHERE id = ?').get(id));
}

function saveFixedCost({ title, amount_cents, frequency }, id = null) {
  if (id === null) {
    return db.prepare('INSERT INTO fixed_costs (title, amount_cents, frequency) VALUES (?, ?, ?)')
      .run(title, amount_cents, frequency).changes === 1;
  }
  return db.prepare('UPDATE fixed_costs SET title = ?, amount_cents = ?, frequency = ? WHERE id = ?')
    .run(title, amount_cents, frequency, id).changes === 1;
}

function deleteFixedCost(id) {
  return db.prepare('DELETE FROM fixed_costs WHERE id = ?').run(id).changes === 1;
}

function getDashboardPurchaseVat(from) {
  return db.prepare('SELECT amount_cents FROM dashboard_purchase_vat WHERE quarter_start = ?')
    .get(from)?.amount_cents ?? null;
}

function setDashboardPurchaseVat(from, cents) {
  if (cents === null) {
    db.prepare('DELETE FROM dashboard_purchase_vat WHERE quarter_start = ?').run(from);
  } else {
    db.prepare(`INSERT INTO dashboard_purchase_vat (quarter_start, amount_cents) VALUES (?, ?)
      ON CONFLICT(quarter_start) DO UPDATE SET amount_cents = excluded.amount_cents`).run(from, cents);
  }
}

module.exports = {
  getDashboardPurchaseVat,
  setDashboardPurchaseVat,
  DEFAULT_SETTINGS,
  chantiers: () => chantierStore,
  openDatabase,
  closeDatabase,
  withTransaction,
  listClients,
  getClient,
  createClient,
  updateClient,
  deleteClient,
  listArticles,
  getArticle,
  createArticle,
  updateArticle,
  deleteArticle,
  listQuotes,
  getQuote,
  getLines,
  nextNumber,
  insertQuote,
  updateQuote,
  acceptSentQuote,
  replaceLines,
  deleteQuote,
  markQuoteSent,
  getInvoice,
  invoiceForQuote,
  listInvoices,
  listFixedCosts,
  getFixedCost,
  saveFixedCost,
  deleteFixedCost,
  deleteDraftInvoice,
  getInvoiceLines,
  createInvoiceFromQuote,
  saveInvoice,
  markInvoicePaid,
  getSettings,
  updateSettings,
};
