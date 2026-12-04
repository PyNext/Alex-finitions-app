(function () {
  const calc = window.AlexCalc;
  if (!calc) return;

  const form = document.getElementById('quote-form');
  const UNITS = ['forfait', 'u', 'm²', 'm³', 'm', 'h', 'jour', 'kg', 'litre', 'sac', 'rouleau', 'palette'];

  function text(id, value) {
    const node = document.getElementById(id);
    if (node) node.textContent = value;
  }

  function currentVat() {
    const select = document.getElementById('default_vat_rate');
    return select && select.value === '6' ? '6' : '21';
  }

  function recalc() {
    let htva = 0;
    const base = { 6: 0, 21: 0 };
    document.querySelectorAll('.line[data-type="poste"]').forEach(function (line) {
      const qty = calc.parseDecimal(line.querySelector('[name=line_qty]').value, 3);
      const price = calc.parseDecimal(line.querySelector('[name=line_price]').value, 2);
      const vat = Number(line.querySelector('[name=line_vat]').value) === 6 ? 6 : 21;
      const desc = line.querySelector('[name=line_description]').value.trim();
      const rawPrice = line.querySelector('[name=line_price]').value.trim();
      const total = !desc && !rawPrice
        ? 0
        : (qty == null || price == null || qty < 0 || price < 0 ? 0 : calc.lineTotal(qty, price));
      const label = line.querySelector('.line-total');
      if (label) label.textContent = calc.formatMoney(total);
      if (!desc && !rawPrice) return;
      htva += total;
      base[vat] += total;
    });
    const vat6 = calc.divRound(base[6] * 6, 100);
    const vat21 = calc.divRound(base[21] * 21, 100);
    const tvac = htva + vat6 + vat21;
    text('sum-base6', calc.formatMoney(base[6]));
    text('sum-base21', calc.formatMoney(base[21]));
    text('sum-htva', calc.formatMoney(htva));
    text('sum-vat6', calc.formatMoney(vat6));
    text('sum-vat21', calc.formatMoney(vat21));
    text('sum-tvac', calc.formatMoney(tvac));
    text('sum-acompte', calc.formatMoney(calc.divRound(tvac * 30, 100)));
  }

  function option(value, label, selected) {
    const node = document.createElement('option');
    node.value = value;
    node.textContent = label;
    if (selected) node.selected = true;
    return node;
  }

  function appendEmptyPoste() {
    if (!form) return;
    const host = form.querySelector('.quote-lines');
    const lines = [...host.querySelectorAll('.line')];
    const last = lines[lines.length - 1];
    if (last) {
      const down = [...last.querySelectorAll('button')].find((button) => String(button.value).startsWith('down:'));
      if (down) down.disabled = false;
    }
    const emptyNote = host.querySelector('p.empty');
    if (emptyNote) emptyNote.remove();
    const index = lines.length;
    const number = host.querySelectorAll('.line[data-type="poste"]').length + 1;
    const vat = currentVat();
    const article = document.createElement('article');
    article.className = 'card line';
    article.id = 'line-' + index;
    article.dataset.type = 'poste';

    const bar = document.createElement('div');
    bar.className = 'line-bar';
    const title = document.createElement('strong');
    title.textContent = 'N° ' + number + ' · Poste';
    const spacer = document.createElement('span');
    spacer.className = 'spacer';
    bar.append(title, spacer);
    [['up', 'Monter', index === 0], ['down', 'Descendre', true], ['delete', 'Retirer', false]].forEach(function (spec) {
      const button = document.createElement('button');
      button.type = 'submit';
      button.name = 'action';
      button.value = spec[0] + ':' + index;
      button.className = spec[0] === 'delete' ? 'danger' : 'secondary';
      button.textContent = spec[1];
      if (spec[2]) button.disabled = true;
      bar.append(button);
    });

    const type = document.createElement('input');
    type.type = 'hidden';
    type.name = 'line_type';
    type.value = 'poste';

    const quarters = document.createElement('div');
    quarters.className = 'poste-quarters';
    function field(labelText, control) {
      const label = document.createElement('label');
      label.append(document.createTextNode(labelText), control);
      return label;
    }
    const qty = document.createElement('input');
    qty.name = 'line_qty';
    qty.inputMode = 'decimal';
    qty.value = '1';
    const unit = document.createElement('select');
    unit.name = 'line_unit';
    UNITS.forEach(function (name) { unit.append(option(name, name, name === 'forfait')); });
    const vatSelect = document.createElement('select');
    vatSelect.name = 'line_vat';
    vatSelect.append(option('6', '6 %', vat === '6'), option('21', '21 %', vat !== '6'));
    const price = document.createElement('input');
    price.name = 'line_price';
    price.className = 'price';
    price.inputMode = 'decimal';
    price.value = '';
    quarters.append(
      field('Qté', qty),
      field('Unité', unit),
      field('TVA', vatSelect),
      field('Prix U.', price),
    );

    const descriptionLabel = document.createElement('label');
    descriptionLabel.append(document.createTextNode('Description'));
    const description = document.createElement('textarea');
    description.name = 'line_description';
    description.rows = 2;
    descriptionLabel.append(description);

    const sum = document.createElement('p');
    sum.className = 'line-sum';
    sum.append(document.createTextNode('Total HTVA '));
    const total = document.createElement('strong');
    total.className = 'line-total';
    total.textContent = calc.formatMoney(0);
    sum.append(total);

    article.append(bar, type, quarters, descriptionLabel, sum);
    host.append(article);
  }

  if (form) {
    const isNew = /\/devis$/.test(form.getAttribute('action') || '');
    form.addEventListener('input', function (event) {
      const line = event.target.closest('.line');
      if (line && line.dataset.type === 'poste') recalc();
      if (!line || line !== form.querySelector('.quote-lines .line:last-child')) return;
      if (!event.target.matches('textarea, input')) return;
      appendEmptyPoste();
    });
    form.addEventListener('change', function (event) {
      if (event.target.closest('.line[data-type="poste"]')) recalc();
    });
    form.addEventListener('focusin', function (event) {
      const input = event.target;
      if (!input.matches('[name=line_qty], [name=line_price]')) return;
      const normalized = input.value.trim().replace(/\s/g, '').replace(',', '.');
      if (normalized === '' || Number(normalized) === 0) input.value = '';
      else input.select();
    });

    const client = document.getElementById('client_id');
    const jobsite = document.getElementById('jobsite');
    const vatSelect = document.getElementById('default_vat_rate');
    if (client && jobsite) {
      let previous = client.value;
      let last = client.selectedOptions[0] ? (client.selectedOptions[0].dataset.jobsite || '') : '';
      client.addEventListener('change', function () {
        if (client.value === 'nouveau') {
          const dirty = [...form.querySelectorAll('.line')].some(function (line) {
            const desc = line.querySelector('[name=line_description]');
            const price = line.querySelector('[name=line_price]');
            return (desc && desc.value.trim()) || (price && price.value.trim());
          });
          if (dirty && !window.confirm('Les modifications non enregistrées seront perdues.')) {
            client.value = previous;
            return;
          }
          window.location.href = client.getAttribute('data-nouveau');
          return;
        }
        const chosen = client.selectedOptions[0];
        const next = chosen ? (chosen.dataset.jobsite || '') : '';
        if (!jobsite.value.trim() || jobsite.value === last) jobsite.value = next;
        last = next;
        if (isNew && vatSelect && chosen && (chosen.dataset.vat === '6' || chosen.dataset.vat === '21')) {
          vatSelect.value = chosen.dataset.vat;
          form.querySelectorAll('.line[data-type="poste"]').forEach(function (line) {
            const desc = line.querySelector('[name=line_description]').value.trim();
            const price = line.querySelector('[name=line_price]').value.trim();
            if (!desc && !price) line.querySelector('[name=line_vat]').value = chosen.dataset.vat;
          });
        }
        previous = client.value;
      });
    }
  }

  const invoiceDate = document.getElementById('invoice-date');
  const dueDate = document.getElementById('invoice-due-date');
  if (invoiceDate && dueDate) {
    let previousDate = invoiceDate.value;
    function defaultDue(dateValue) {
      const dt = new Date(dateValue + 'T00:00:00Z');
      if (Number.isNaN(dt.getTime())) return '';
      dt.setUTCDate(dt.getUTCDate() + 15);
      return dt.toISOString().slice(0, 10);
    }
    invoiceDate.addEventListener('change', function () {
      if (!dueDate.value || dueDate.value === defaultDue(previousDate)) {
        dueDate.value = defaultDue(invoiceDate.value);
      }
      previousDate = invoiceDate.value;
    });
  }

  const date = document.getElementById('quote-date');
  const days = document.getElementById('validity-days');
  const until = document.getElementById('valid-until');
  function refreshUntil() {
    if (!date || !days || !until || !/^\d{4}-\d{2}-\d{2}$/.test(date.value)) return;
    const count = Number(days.value);
    if (!Number.isInteger(count)) return;
    const parts = date.value.split('-').map(Number);
    const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    dt.setUTCDate(dt.getUTCDate() + count);
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    until.textContent = dd + '/' + mm + '/' + dt.getUTCFullYear();
  }
  if (date) date.addEventListener('change', refreshUntil);
  if (days) days.addEventListener('input', refreshUntil);
})();
