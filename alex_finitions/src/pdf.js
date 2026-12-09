'use strict';

const fs = require('fs');
const PDFDocument = require('pdfkit');
const { REVERSE_VAT_NOTICE } = require('./reverse-vat');
const { paymentReference } = require('./invoice');
const {
  addDays,
  formatDate,
  formatMoney,
  formatQtyPdf,
  lineTotalCents,
  summarize,
  summarizeOptions,
} = require('./format');

const LEFT = 34;
const BOTTOM_GAP = 52;
const QUOTE_INK = '#1f2925';
const QUOTE_GREEN = '#284638';
const QUOTE_LINE = '#b6beba';
const REGULAR = 'DocumentRegular';
const BOLD = 'DocumentBold';
const MONTSERRAT_REGULAR = require.resolve('@fontsource/montserrat/files/montserrat-latin-400-normal.woff');
const MONTSERRAT_BOLD = require.resolve('@fontsource/montserrat/files/montserrat-latin-700-normal.woff');
const QUOTE_SHADE = '#edf0ee';

function renderPdf({ quote, lines, settings, logoPath, invoice = false, credit = null }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      bufferPages: true,
      autoFirstPage: true,
      info: {
        Title: `${credit ? 'Note de crédit' : invoice ? 'Facture' : 'Devis'} ${quote.number}`,
        Author: settings.company_name || 'Alex Finitions',
      },
    });
    doc.registerFont(REGULAR, invoice ? 'Helvetica' : MONTSERRAT_REGULAR);
    doc.registerFont(BOLD, invoice ? 'Helvetica-Bold' : MONTSERRAT_BOLD);
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    try {
      draw(doc, { quote, lines, settings, logoPath, invoice, credit });
      const range = doc.bufferedPageRange();
      for (let i = 0; i < range.count; i += 1) {
        doc.switchToPage(range.start + i);
        drawFooter(doc, settings, i + 1, range.count, !invoice);
      }
      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}

function draw(doc, { quote, lines, settings, logoPath, invoice, credit }) {
  const pageWidth = doc.page.width;
  const contentWidth = pageWidth - LEFT * 2;
  const rightColW = 250;
  const rightX = LEFT + contentWidth - rightColW;
  let y = 30;

  let logoBottom = y;
  if (Buffer.isBuffer(logoPath) || (logoPath && fs.existsSync(logoPath))) {
    const img = doc.openImage(logoPath);
    const maxW = 176;
    const maxH = 64;
    const scale = Math.min(maxW / img.width, maxH / img.height);
    const w = img.width * scale;
    const h = img.height * scale;
    doc.image(img, LEFT, y, { width: w, height: h });
    logoBottom = y + h;
  }

  let metaY = y;
  doc.fillColor(invoice ? '#111111' : QUOTE_INK).font(BOLD).fontSize(credit ? 12 : invoice ? 16 : 24);
  const documentLabel = `${credit ? 'NOTE DE CRÉDIT' : invoice ? 'FACTURE' : 'DEVIS'} N° ${quote.number}`;
  doc.text(documentLabel, rightX, metaY, {
    width: rightColW, align: invoice ? 'left' : 'right', lineBreak: false,
  });
  metaY += invoice ? 22 : 31;
  const meta = [];
  if (invoice) {
    meta.push(['Date', formatDate(quote.date)]);
    if (credit) {
      meta.push(['Facture corrigée',credit.original]);
      meta.push(['Date de la facture',formatDate(credit.originalDate)]);
    } else {
      meta.push(['Échéance', formatDate(quote.due_date)]);
      if (quote.quote_number) meta.push(['Référence du devis', quote.quote_number]);
      if (quote.projectBill) {
        const labels = {acompte:'Acompte',avancement:'Avancement',finale:'Finale'};
        meta.push(['Type de facture',labels[quote.projectBill.kind]]);
        if (quote.projectBill.period_from) meta.push(['Période',formatDate(quote.projectBill.period_from) + ' au ' + formatDate(quote.projectBill.period_to)]);
      }
    }
  } else {
    if (quote.reference) meta.push(['Référence', quote.reference]);
    meta.push(['Date', formatDate(quote.date)]);
    meta.push(["Valable jusqu'au", formatDate(addDays(quote.date, quote.validity_days))]);
    meta.push(['Responsable', quote.responsable || '—']);
  }
  for (const [label, value] of meta) {
    if (invoice) {
      metaY = labelValue(doc, rightX, metaY, rightColW, label, value, 8.5);
    } else {
      doc.font(REGULAR).fontSize(9).fillColor(QUOTE_INK)
        .text(`${label} : ${value || '—'}`, rightX, metaY, { width: rightColW, align: 'right', lineGap: 1 });
      metaY = doc.y;
    }
    metaY += 2;
  }

  y = Math.max(logoBottom, metaY) + 12;

  const company = companyLines(settings);
  const client = clientLines(quote);
  const leftW = contentWidth - rightColW - 18;
  const companyH = measureLines(doc, company, leftW);
  const clientInnerW = rightColW - 16;
  const clientH = measureLines(doc, client, clientInnerW) + 16;
  const companyY = invoice ? y : logoBottom + 9;
  const clientTop = invoice ? y : metaY + 10;

  let cy = companyY;
  for (const line of company) {
    doc.font(line.bold ? BOLD : REGULAR).fontSize(line.size).fillColor('#111111');
    doc.text(line.text, LEFT, cy, { width: leftW });
    cy = doc.y + 1;
  }

  doc.lineWidth(invoice ? 1 : 0.6).strokeColor(invoice ? '#222222' : QUOTE_LINE)
    .rect(rightX, clientTop, rightColW, clientH).stroke();
  let clientY = clientTop + 8;
  for (const line of client) {
    doc.font(line.bold ? BOLD : REGULAR).fontSize(line.size).fillColor('#111111');
    doc.text(line.text, rightX + 8, clientY, { width: clientInnerW });
    clientY = doc.y + 1;
  }

  y = Math.max(companyY + companyH, clientTop + clientH) + 12;
  const chantier = String(quote.jobsite_address || '').replace(/\s*\n\s*/g, ', ').trim();
  y = labelValue(doc, LEFT, y, contentWidth, 'Adresse du chantier', chantier || '—', 9.5);
  if (!invoice) {
    y += 3;
    y = labelValue(doc, LEFT, y, contentWidth, 'Gestionnaire du chantier', quote.responsable || '—', 9.5);
  }
  y += 12;

  const prepared = [];
  let number = 0;
  for (const line of lines) {
    if (line.line_type === 'poste') {
      number += 1;
      prepared.push({
        ...line,
        description: !invoice && line.is_optional === 1 ? `Option : ${line.description || ''}` : line.description,
        number,
        total: lineTotalCents(line.quantity_milli, line.unit_price_cents),
      });
    } else {
      prepared.push(line);
    }
  }

  const state = { y, contentWidth, documentLabel, quoteStyle: !invoice };
  let index = 0;
  while (index < prepared.length) {
    const line = prepared[index];
    if (line.line_type !== 'poste') {
      drawHeading(doc, state, line);
      index += 1;
      continue;
    }
    const group = [];
    while (index < prepared.length && prepared[index].line_type === 'poste') {
      group.push(prepared[index]);
      index += 1;
    }
    if (invoice) drawTable(doc, state, group);
    else drawQuoteTable(doc, state, group);
    state.y += 8;
  }

  const totals = summarize(lines);
  const reverse = invoice && Object.hasOwn(totals,'base0');
  if (invoice) {
    if(credit) {
      drawInvoiceTotals(doc,state,{...totals,vat6:credit.vat6,vat21:credit.vat21,tvac:totals.htva+credit.vat6+credit.vat21},true);
      drawWrappedSection(doc,state,'Motif de la note de crédit',credit.reason);
      if (reverse) drawWrappedSection(doc,state,'Autoliquidation','Correction de la facture d’origine émise en autoliquidation.');
      if(credit.vat6+credit.vat21>0) drawWrappedSection(doc,state,'TVA','TVA à reverser à l’État dans la mesure où elle a été initialement déduite.');
    } else {
      drawInvoiceTotals(doc, state, totals);
      drawWrappedSection(doc, state, 'Communication de paiement', paymentReference(quote.number));
      if (reverse) drawWrappedSection(doc,state,'Autoliquidation :',REVERSE_VAT_NOTICE);
      else drawWrappedSection(doc, state, 'Taux de TVA à 6 %', quote.reduced_vat_notice);
    }
  } else {
    drawQuoteTotals(doc, state, totals, summarizeOptions(lines));
    drawQuoteClosing(doc, state, quote, totals);
  }
}

function companyLines(settings) {
  const city = [settings.postal_code, settings.city].filter(Boolean).join(' ');
  const place = [city, settings.country].filter(Boolean).join(', ');
  const lines = [];
  if (settings.company_name) lines.push({ text: settings.company_name, bold: true, size: 11 });
  if (settings.street) lines.push({ text: settings.street, bold: false, size: 9 });
  if (place) lines.push({ text: place, bold: false, size: 9 });
  if (settings.email) lines.push({ text: settings.email, bold: false, size: 9 });
  if (settings.phone) lines.push({ text: settings.phone, bold: false, size: 9 });
  if (settings.vat_number) lines.push({ text: `TVA ${settings.vat_number}`, bold: false, size: 9 });
  if (settings.iban && settings.iban.trim()) {
    lines.push({ text: `IBAN : ${settings.iban.trim()}`, bold: false, size: 9 });
  }
  return lines;
}

function clientLines(quote) {
  const lines = [];
  if (quote.client_name) lines.push({ text: quote.client_name, bold: true, size: 10 });
  for (const part of String(quote.client_billing_address || '').split('\n')) {
    const text = part.trim();
    if (text) lines.push({ text, bold: false, size: 9 });
  }
  if (quote.client_vat) lines.push({ text: `TVA ${quote.client_vat}`, bold: false, size: 9 });
  if (quote.client_email) lines.push({ text: quote.client_email, bold: false, size: 8.5 });
  if (quote.client_phone) lines.push({ text: quote.client_phone, bold: false, size: 8.5 });
  if (!lines.length) lines.push({ text: '—', bold: false, size: 9 });
  return lines;
}

function measureLines(doc, lines, width) {
  let height = 0;
  for (const line of lines) {
    doc.font(line.bold ? BOLD : REGULAR).fontSize(line.size);
    height += doc.heightOfString(line.text || ' ', { width }) + 1;
  }
  return height;
}

function labelValue(doc, x, y, width, label, value, size) {
  const labelText = `${label} : `;
  doc.font(BOLD).fontSize(size);
  const labelW = doc.widthOfString(labelText);
  doc.fillColor('#111111').text(labelText, x, y, { lineBreak: false });
  doc.font(REGULAR).fontSize(size);
  doc.text(value || '—', x + labelW, y, { width: Math.max(40, width - labelW) });
  return doc.y;
}

function pageLimit(doc) {
  return doc.page.height - BOTTOM_GAP;
}

function continuation(doc, documentLabel) {
  doc.addPage();
  doc.font(REGULAR).fontSize(9).fillColor('#444444');
  doc.text(`${documentLabel} (suite)`, LEFT, 28, {
    width: doc.page.width - LEFT * 2,
    lineBreak: false,
  });
  return 48;
}

function drawHeading(doc, state, line) {
  const text = line.description || '';
  if (!text) return;
  const isTitle = line.line_type === 'titre';
  const isSub = line.line_type === 'sous_titre';
  const font = line.line_type === 'texte' ? REGULAR : BOLD;
  const size = isTitle ? 12 : isSub ? 10.5 : 9;
  const gap = isTitle ? 8 : 3;
  doc.font(font).fontSize(size);
  const height = doc.heightOfString(text, { width: state.contentWidth, lineGap: 1 });
  if (state.y + gap + height > pageLimit(doc)) state.y = continuation(doc, state.documentLabel);
  state.y += gap;
  doc.fillColor(line.line_type === 'texte' ? '#333333' : '#111111');
  doc.text(text, LEFT, state.y, { width: state.contentWidth, lineGap: 1 });
  state.y = doc.y + (isTitle ? 3 : 1);
  if (isTitle) {
    doc.strokeColor('#dddddd').lineWidth(0.6)
      .moveTo(LEFT, state.y)
      .lineTo(LEFT + state.contentWidth, state.y)
      .stroke();
    state.y += 4;
  }
}

function columnWidths(contentWidth) {
  const fixed = [28, 54, 48, 72, 36, 74];
  const description = contentWidth - fixed.reduce((sum, value) => sum + value, 0);
  return [fixed[0], description, fixed[1], fixed[2], fixed[3], fixed[4], fixed[5]];
}

const HEADERS = [
  { text: 'N°', align: 'center' },
  { text: 'Description', align: 'left' },
  { text: 'Qté', align: 'right' },
  { text: 'U', align: 'center' },
  { text: 'Prix U.', align: 'right' },
  { text: 'TVA', align: 'center' },
  { text: 'Total', align: 'right' },
];

function drawTable(doc, state, rows) {
  const widths = columnWidths(state.contentWidth);
  const drawHeader = () => {
    const height = 16;
    if (state.y + height > pageLimit(doc)) state.y = continuation(doc, state.documentLabel);
    drawCells(doc, state.y, widths, HEADERS.map((cell) => ({
      text: cell.text,
      align: cell.align,
      font: BOLD,
      fill: '#f2f2f2',
    })), height, false);
    state.y += height;
  };
  drawHeader();
  for (const row of rows) {
    const cells = rowCells(row);
    const height = rowHeight(doc, widths, cells);
    if (state.y + height > pageLimit(doc)) {
      state.y = continuation(doc, state.documentLabel);
      drawHeader();
    }
    drawCells(doc, state.y, widths, cells, height, false);
    state.y += height;
  }
}

// Calculate visual lines before emitting PDF text: PDFKit never clips or repeats
// the description, and the financial columns only belong to the first fragment.
function quoteDescriptionLines(doc, description, width) {
  const visual = [];
  const paragraphs = String(description || '').split('\n');
  paragraphs.forEach((value, index) => {
    const text = value.trim();
    if (!text) {
      if (visual.length) visual.push({ text: '', height: 5, indent: 0 });
      return;
    }
    const bullet = /^[•▪◦‣*–-]\s+/.exec(text);
    const heading = /^\d+[.)]\s+/.test(text);
    const font = heading || (index === 0 && paragraphs.length > 1 && !bullet)
      ? BOLD : REGULAR;
    const baseIndent = Math.min(20, (value.match(/^\s*/) || [''])[0].length * 2);
    const bodyIndent = baseIndent + (bullet ? 12 : 0);
    const available = width - bodyIndent;
    doc.font(font).fontSize(9);
    const height = Math.max(10.7, doc.currentLineHeight(true) + 0.3);
    const words = (bullet ? text.slice(bullet[0].length) : text).split(/\s+/);
    let line = '';
    let first = true;
    function flush() {
      if (!line) return;
      visual.push({
        text: line, height, indent: bodyIndent, font,
        bullet: Boolean(bullet && first), keepWithNext: heading && first,
      });
      line = '';
      first = false;
    }
    for (const word of words) {
      const proposed = line ? line + ' ' + word : word;
      if (doc.widthOfString(proposed) <= available) {
        line = proposed;
        continue;
      }
      flush();
      // Also wrap long uninterrupted references or URLs.
      for (const char of word) {
        if (line && doc.widthOfString(line + char) > available) flush();
        line += char;
      }
    }
    flush();
  });
  while (visual.length && visual[visual.length - 1].text === '') visual.pop();
  return visual.length ? visual : [{ text: '', height: 10.7, indent: 0 }];
}

function drawQuoteTable(doc, state, rows) {
  const fixed = [27, 44, 37, 66, 31, 65];
  const descriptionWidth = state.contentWidth - fixed.reduce((sum, value) => sum + value, 0);
  const widths = [fixed[0], descriptionWidth, ...fixed.slice(1)];
  const headerH = 17;
  function header() {
    drawCells(doc, state.y, widths, HEADERS.map((cell) => ({
      ...cell, font: REGULAR,
    })), headerH, true);
    state.y += headerH;
    doc.save().lineWidth(0.6).strokeColor(QUOTE_LINE)
      .moveTo(LEFT, state.y).lineTo(LEFT + state.contentWidth, state.y).stroke().restore();
  }
  function nextPage() {
    doc.addPage();
    state.y = 28;
    header();
  }
  if (state.y + headerH + 26 > pageLimit(doc)) {
    nextPage();
  } else {
    header();
  }
  const x = LEFT + widths[0] + 3;
  for (const row of rows) {
    const visual = quoteDescriptionLines(doc, row.description, descriptionWidth - 8);
    const cells = rowCells(row);
    cells[1] = { text: '' };
    const numberHeight = rowHeight(doc, widths, cells);
    const minimum = Math.max(numberHeight, visual[0].height + (visual[1] ? visual[1].height : 0) + 6);
    if (state.y + minimum > pageLimit(doc)) nextPage();
    drawCells(doc, state.y, widths, cells, numberHeight, true);
    let y = state.y + 3;
    visual.forEach((line, index) => {
      const next = visual[index + 1];
      if (y + line.height + (line.keepWithNext && next ? next.height : 0) + 3 > pageLimit(doc)) {
        nextPage();
        y = state.y + 4;
      }
      if (line.text) {
        doc.font(line.font).fontSize(9).fillColor(QUOTE_INK);
        if (line.bullet) doc.text('•', x + line.indent - 9, y, { lineBreak: false });
        doc.text(line.text, x + line.indent, y, { lineBreak: false });
      }
      y += line.height;
    });
    state.y = Math.max(state.y + numberHeight, y + 5);
  }
}

function rowCells(row) {
  const rate = row.vat_rate===0 ? '—' : Number(row.vat_rate) === 6 ? '6 %' : '21 %';
  return [
    { text: String(row.number), align: 'center' },
    { text: row.description || '', align: 'left' },
    { text: formatQtyPdf(row.quantity_milli || 0), align: 'right' },
    { text: row.unit || '', align: 'center' },
    { text: formatMoney(row.unit_price_cents || 0), align: 'right' },
    { text: rate, align: 'center' },
    { text: row.is_optional === 1 ? `(${formatMoney(row.total || 0)})` : formatMoney(row.total || 0), align: 'right' },
  ];
}

function rowHeight(doc, widths, cells) {
  let height = 14;
  cells.forEach((cell, index) => {
    doc.font(REGULAR).fontSize(8);
    const textHeight = doc.heightOfString(cell.text || ' ', {
      width: widths[index] - 6,
      lineGap: 1,
    });
    height = Math.max(height, textHeight + 6);
  });
  return height;
}

function drawCells(doc, y, widths, cells, height, quoteStyle) {
  let x = LEFT;
  cells.forEach((cell, index) => {
    const w = widths[index];
    if (cell.fill) doc.save().rect(x, y, w, height).fill(cell.fill).restore();
    if (!quoteStyle) {
      doc.save().lineWidth(0.4).strokeColor('#bdbdbd').rect(x, y, w, height).stroke().restore();
    }
    doc.font(cell.font || REGULAR).fontSize(8).fillColor(quoteStyle ? QUOTE_INK : '#111111');
    doc.text(cell.text || '', x + 3, y + 3, {
      width: w - 6,
      height: height - 4,
      align: cell.align || 'left',
      lineGap: 1,
    });
    x += w;
  });
}

function drawInvoiceTotals(doc, state, totals, credit = false) {
  const rows = Object.hasOwn(totals,'base0') ? [
    ['Base en autoliquidation', formatMoney(totals.base0), false],
    [credit?'Total crédité':'Total à payer', formatMoney(totals.tvac), true],
  ] : [
    ['Total HTVA', formatMoney(totals.htva), false],
    [`TVA 6 % sur ${formatMoney(totals.base6)}`, formatMoney(totals.vat6), false],
    [`TVA 21 % sur ${formatMoney(totals.base21)}`, formatMoney(totals.vat21), false],
    ['Total TVAC', formatMoney(totals.tvac), true],
  ];
  const rowH = 16;
  const boxH = rows.length * rowH + 4;
  if (state.y + boxH > pageLimit(doc)) state.y = continuation(doc, state.documentLabel);
  const boxW = 310;
  const x = LEFT + state.contentWidth - boxW;
  rows.forEach((row, index) => {
    const yy = state.y + index * rowH;
    if (row[2]) {
      doc.strokeColor('#222222').lineWidth(0.7)
        .moveTo(x, yy)
        .lineTo(x + boxW, yy)
        .stroke();
    }
    doc.font(row[2] ? BOLD : REGULAR)
      .fontSize(row[2] ? 10 : 9)
      .fillColor('#111111');
    doc.text(row[0], x, yy + 3, { width: boxW - 100, lineBreak: false });
    doc.text(row[1], x + boxW - 100, yy + 3, { width: 100, align: 'right', lineBreak: false });
  });
  state.y += boxH + 8;
}

function drawQuoteTotals(doc, state, totals, options) {
  const vatRows = [['Taux TVA', 'Base HTVA', 'Total TVA']];
  if (totals.base6 || !totals.base21) vatRows.push(['6 %', formatMoney(totals.base6), formatMoney(totals.vat6)]);
  if (totals.base21) vatRows.push(['21 %', formatMoney(totals.base21), formatMoney(totals.vat21)]);
  vatRows.push(['Total TVA', formatMoney(totals.htva), formatMoney(totals.vat6 + totals.vat21)]);

  const amounts = [];
  if (options.count) amounts.push(['Options HTVA (hors devis)', `(${formatMoney(options.htva)})`]);
  amounts.push(['Total HTVA du devis', formatMoney(totals.htva)]);
  if (totals.base6) amounts.push(['TVA 6 %', formatMoney(totals.vat6)]);
  if (totals.base21) amounts.push(['TVA 21 %', formatMoney(totals.vat21)]);
  amounts.push(['Total TVA', formatMoney(totals.vat6 + totals.vat21)]);
  amounts.push(['Total TVAC à payer', formatMoney(totals.tvac)]);

  const rowH = 17;
  const leftW = 184;
  const rightW = 226;
  const rightX = LEFT + state.contentWidth - rightW;
  const vatX = rightX - 10 - leftW;
  const height = rowH * Math.max(vatRows.length, amounts.length);
  if (state.y + height > pageLimit(doc)) state.y = continuation(doc, state.documentLabel);

  function band(x, y, width, color) {
    if (color) doc.save().rect(x, y, width, rowH).fill(color).restore();
  }
  function cell(text, x, y, width, { bold, inverse, right } = {}) {
    const available = width - 10;
    doc.font(bold ? BOLD : REGULAR).fontSize(8.5).fillColor(inverse ? '#ffffff' : QUOTE_INK);
    // Keep monetary amounts and labels on their own row with the wider face.
    const measured = doc.widthOfString(text);
    if (measured > available) doc.fontSize(8.5 * (available - 0.25) / measured);
    doc.text(text, x + 5, y + 4, { width: available, lineBreak: false, align: right ? 'right' : 'left' });
  }
  vatRows.forEach((row, i) => {
    const y = state.y + i * rowH;
    const end = i === vatRows.length - 1;
    band(vatX, y, leftW, end ? QUOTE_GREEN : i === 0 ? QUOTE_SHADE : null);
    const widths = [53, 65, 66];
    let x = vatX;
    row.forEach((value, col) => {
      cell(value, x, y, widths[col], { inverse: end, bold: end || i === 0, right: col !== 0 });
      x += widths[col];
    });
  });
  amounts.forEach(([label, amount], i) => {
    const y = state.y + i * rowH;
    const end = i === amounts.length - 1;
    band(rightX, y, rightW, end ? QUOTE_GREEN : label === 'Total TVA' || label.startsWith('Total HTVA') ? QUOTE_SHADE : null);
    cell(label, rightX, y, 158, { bold: end, inverse: end });
    cell(amount, rightX + 158, y, rightW - 158, { bold: end, inverse: end, right: true });
  });
  state.y += height + 17;
}

function drawQuoteClosing(doc, state, quote, totals) {
  const payment = String(quote.payment_conditions || '').trim();
  const notes = String(quote.remarks || '').trim();
  const intro = 'Conditions de paiement';
  doc.font(BOLD).fontSize(9);
  const labelW = doc.widthOfString(intro + ' : ');
  doc.font(REGULAR);
  const paymentH = payment ? doc.heightOfString(payment, { width: state.contentWidth - labelW }) + 5 : 0;
  const notesH = notes ? doc.heightOfString(notes, { width: state.contentWidth, lineGap: 1 }) + 28 : 0;
  const closingH = paymentH + notesH + 158;
  // Keep the terms and the signature together when they fit on a single page.
  if (state.y + closingH > pageLimit(doc) && closingH <= pageLimit(doc) - 48) {
    state.y = continuation(doc, state.documentLabel);
  }
  if (payment) {
    if (paymentH < pageLimit(doc) - 48) {
      if (state.y + paymentH > pageLimit(doc)) state.y = continuation(doc, state.documentLabel);
      state.y = labelValue(doc, LEFT, state.y, state.contentWidth, intro, payment, 9) + 5;
    } else {
      drawWrappedSection(doc, state, intro, payment);
    }
  }
  drawWrappedSection(doc, state, 'Acomptes',
    `• Acompte 30 % : ${formatMoney(totals.acompte)} TVAC\nReste à facturer : ${formatMoney(totals.tvac - totals.acompte)} TVAC`);
  drawWrappedSection(doc, state, 'Conditions particulières', notes);
  state.y += 15;
  drawSignature(doc, state);
}

function drawWrappedSection(doc, state, title, text) {
  const body = String(text || '').trim();
  if (!body) return;
  doc.font(REGULAR).fontSize(9);
  const bodyH = doc.heightOfString(body, { width: state.contentWidth, lineGap: 1 });
  if (state.y + 18 + bodyH > pageLimit(doc)) state.y = continuation(doc, state.documentLabel);
  doc.font(BOLD).fontSize(11).fillColor('#111111');
  doc.text(title, LEFT, state.y, { width: state.contentWidth });
  state.y = doc.y + 2;
  doc.font(REGULAR).fontSize(9).fillColor('#222222');
  doc.text(body, LEFT, state.y, { width: state.contentWidth, lineGap: 1 });
  state.y = doc.y + 10;
}

function drawSignature(doc, state) {
  const boxW = 265;
  const boxH = 86;
  if (state.y + boxH + 20 > pageLimit(doc)) state.y = continuation(doc, state.documentLabel);
  doc.font(BOLD).fontSize(10).fillColor(QUOTE_INK)
    .text('Pour le client', LEFT, state.y, { lineBreak: false });
  const boxY = state.y + 15;
  doc.lineWidth(0.6).strokeColor(QUOTE_LINE).rect(LEFT, boxY, boxW, boxH).stroke();
  doc.font(REGULAR).fontSize(9).fillColor(QUOTE_INK)
    .text('Mention « Lu et approuvé », date et signature', LEFT + 8, boxY + 8, { width: boxW - 16 });
  state.y += boxH + 23;
}

function drawFooter(doc, settings, page, count, quoteStyle) {
  const width = doc.page.width;
  const y = doc.page.height - 36;
  const city = [settings.postal_code, settings.city].filter(Boolean).join(' ');
  const place = [settings.street, city].filter(Boolean).join(', ');
  doc.save();
  if (quoteStyle) {
    doc.font(REGULAR).fontSize(7.5).fillColor('#4a5350');
    doc.text(`${settings.company_name} — ${place}`, LEFT, y - 6, {
      width: width - LEFT * 2, align: 'center', height: 10, ellipsis: true,
    });
    if (settings.vat_number) {
      doc.text(`TVA N° ${settings.vat_number}`, LEFT, y + 5, {
        width: width - LEFT * 2, align: 'center', lineBreak: false,
      });
    }
    doc.text(`Page ${page}/${count}`, width - LEFT - 70, y + 5, {
      width: 70, align: 'right', lineBreak: false,
    });
    doc.restore();
    return;
  }
  doc.strokeColor('#cccccc').lineWidth(0.6)
    .moveTo(LEFT, y - 8)
    .lineTo(width - LEFT, y - 8)
    .stroke();
  doc.font(REGULAR).fontSize(8).fillColor('#333333');
  doc.text(`${settings.company_name} — ${place}`, LEFT, y, {
    width: width - LEFT * 2 - 80,
    height: 12,
    ellipsis: true,
  });
  doc.text(`TVA N° ${settings.vat_number}`, LEFT, y + 11, {
    width: 280,
    height: 12,
    lineBreak: false,
  });
  doc.text(`Page ${page}/${count}`, width - LEFT - 70, y + 4, {
    width: 70,
    align: 'right',
    height: 12,
    lineBreak: false,
  });
  doc.restore();
}

module.exports = { renderPdf };
