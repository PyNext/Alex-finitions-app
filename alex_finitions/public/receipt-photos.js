'use strict';

const confirmGross = () => window.confirm(
  'La totalité de ce montant concerne ce chantier et est facturée à 21 % de TVA ? Vérifie la facture avant de confirmer.'
);
const calculatedNet = (grossCents) => (Math.round(grossCents * 100 / 121) / 100).toFixed(2).replace('.', ',');

const tvac = document.querySelector('[data-expense-tvac]');
if (tvac) {
  const field = tvac.querySelector('[data-expense-gross]');
  const status = tvac.querySelector('[data-expense-gross-status]');
  const report = (message) => { status.textContent = message; status.hidden = !message; };
  function calculate() {
    const raw = field.value.replace(/[\s€]/g, '');
    const amount = /^\d+(?:[.,]\d{1,2})?$/.test(raw) ? Number(raw.replace(',', '.')) : NaN;
    if (!Number.isFinite(amount) || amount > 10000000) return report('Indique le montant TVAC, par exemple 816,99.');
    if (!confirmGross()) return;
    const value = calculatedNet(Math.round(amount * 100));
    tvac.closest('form').elements.net.value = value;
    report('Total HTVA rempli : ' + value + ' €. Vérifie le montant avant d’enregistrer.');
  }
  tvac.querySelector('[data-expense-apply-gross]').addEventListener('click', calculate);
  field.addEventListener('input', () => report(''));
  field.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); calculate(); }
  });
}

const receipts = document.querySelector('[data-receipt-photos]');
if (receipts) {
  const list = receipts.querySelector('[data-receipt-selected]');
  receipts.addEventListener('change', (event) => {
    const input = event.target;
    if (!input.matches('[data-receipt-pick] input[type="file"]') || !input.files.length) return;
    // Keep the selected file inputs in the form and provide a fresh picker,
    // so taking a second photo on iPhone does not replace the first one.
    const picker = input.cloneNode();
    picker.value = '';
    input.after(picker);
    input.hidden = true;
    const row = document.createElement('li');
    const names = document.createElement('span');
    names.textContent = Array.from(input.files, file => file.name).join(', ');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'secondary';
    remove.textContent = 'Retirer';
    remove.addEventListener('click', () => {
      input.remove();
      row.remove();
      list.hidden = !list.children.length;
      receipts.dispatchEvent(new Event('change'));
    });
    row.append(names, remove);
    list.append(row);
    list.hidden = false;
  });
}

if (receipts) {
  const form = receipts.closest('form');
  const read = receipts.querySelector('[data-receipt-read]');
  const apply = receipts.querySelector('[data-receipt-apply]');
  const status = receipts.querySelector('[data-receipt-status]');
  const convertGross = receipts.querySelector('[data-receipt-convert]');
  const manualGross = receipts.querySelector('[data-receipt-manual-gross]');
  manualGross.addEventListener('click', () => { if (tvac) tvac.open = true; });
  const panel = receipts.querySelector('[data-receipt-suggestions]');
  const values = receipts.querySelector('[data-receipt-values]');
  const labels = { supplier: 'Fournisseur', day: 'Date de facture', invoice: 'N° de facture', reference: 'Référence', payment: 'Paiement', net: 'Montant HTVA' };
  let suggestions = {};
  let grossForConversion = null;
  let reading = false;
  let revision = 0;
  read.hidden = false;

  function report(message) {
    status.textContent = message;
    status.hidden = !message;
  }

  function reset() {
    revision++;
    panel.hidden = true;
    grossForConversion = null;
    suggestions = {};
    if (!reading) report('');
  }

  receipts.addEventListener('change', reset);
  form.elements.kind.addEventListener('change', reset);

  read.addEventListener('click', async () => {
    if (reading) return;
    if (form.elements.kind.value !== 'facture') return report('Sélectionne « Facture d’achat » pour lire un justificatif.');
    const photos = Array.from(receipts.querySelectorAll('input[name=receipt_photos]'))
      .flatMap(input => Array.from(input.files));
    const saved = Array.from(receipts.querySelectorAll('input[name=remove_photo]:not(:checked)'));
    const items = [...photos.map(file => ({ file })), ...saved.map(input => ({ id: input.value }))];
    reset();
    if (!items.length) return report('Prends une photo ou choisis-en une avant de lancer la lecture.');
    if (items.length > 5) return report('Garde 5 photos maximum pour une dépense.');
    const start = revision;
    read.disabled = true;
    reading = true;
    let unread = 0;
    let lastError = '';
    let vatMismatch = false;
    const grossAmounts = new Set();
    const matches = Object.fromEntries(Object.keys(labels).map(key => [key, new Set()]));
    try {
      for (const [index, item] of items.entries()) {
        if (start !== revision) break;
        report('Lecture locale : photo ' + (index + 1) + ' / ' + items.length + '…');
        const body = new FormData();
        if (item.file) body.append('receipt_photos', item.file);
        else {
          body.append('photo_id', item.id);
          body.append('expense_id', receipts.dataset.expenseId);
        }
        try {
          const response = await fetch(receipts.dataset.readUrl, { method: 'POST', body });
          const result = await response.json();
          if (!response.ok) {
            unread++;
            lastError = result.error || '';
            continue;
          }
          vatMismatch ||= Boolean(result.vatMismatch);
          if (typeof result.gross === 'string') grossAmounts.add(result.gross);
          for (const key of Object.keys(labels)) {
            const value = result.fields?.[key];
            if (typeof value === 'string' && value) matches[key].add(value);
          }
        } catch {
          unread++;
          lastError = 'Connexion à Batibot interrompue.';
        }
      }
      if (start !== revision) return report('Les photos ont changé. Relance la lecture pour les nouveaux justificatifs.');
      values.replaceChildren();
      for (const [key, set] of Object.entries(matches)) {
        if (set.size !== 1) continue;
        const value = set.values().next().value;
        suggestions[key] = value;
        const line = document.createElement('li');
        line.textContent = labels[key] + ' : ' + (key === 'day' ? value.split('-').reverse().join('/') : value);
        values.append(line);
      }
      if (grossAmounts.size === 1) {
        const line = document.createElement('li');
        line.textContent = 'Total TVAC lu : ' + grossAmounts.values().next().value + ' € (non recopié en HTVA)';
        values.append(line);
      }
      const grossText = grossAmounts.size === 1 ? grossAmounts.values().next().value : '';
      grossForConversion = !vatMismatch && !matches.net.size && /^\d+,\d{2}$/.test(grossText)
        ? Number(grossText.replace(',', '')) : null;
      convertGross.hidden = grossForConversion === null;
      manualGross.hidden = Boolean(matches.net.size || grossAmounts.size);
      apply.hidden = Object.keys(suggestions).length === 0;
      if (!values.children.length) {
        return report(lastError || 'Aucune info suffisamment claire. Vérifie les photos ou remplis les champs à la main.');
      }
      panel.hidden = false;
      const notices = [];
      if (unread) notices.push('Certaines photos n’ont pas pu être lues.');
      if (Object.values(matches).some(set => set.size > 1)) notices.push('Les infos qui se contredisent ont été laissées de côté.');
      if (vatMismatch) notices.push('La TVA repérée ne correspond pas au calcul à 21 % de Batibot. Vérifie la facture.');
      report(notices.join(' '));
    } finally {
      read.disabled = false;
      reading = false;
    }
  });

  convertGross.addEventListener('click', () => {
    if (grossForConversion === null || !confirmGross()) return;
    suggestions.net = calculatedNet(grossForConversion);
    const line = document.createElement('li');
    line.textContent = 'HTVA calculé à 21 % : ' + suggestions.net + ' € (à vérifier)';
    values.append(line);
    convertGross.hidden = true;
    apply.hidden = false;
  });

  apply.addEventListener('click', () => {
    for (const [key, value] of Object.entries(suggestions)) form.elements[key].value = value;
    panel.hidden = true;
    const previousNotice = status.textContent;
    report('Champs préremplis. Vérifie-les avant d’enregistrer la dépense. ' + previousNotice);
    suggestions = {};
  });
}
