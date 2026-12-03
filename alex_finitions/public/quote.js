(function () {
  const calc = window.AlexCalc;
  if (!calc) return;

  function text(id, value) {
    const node = document.getElementById(id);
    if (node) node.textContent = value;
  }

  function recalc() {
    let htva = 0;
    const base = { 6: 0, 21: 0 };
    document.querySelectorAll('.line[data-type="poste"]').forEach(function (line) {
      const qty = calc.parseDecimal(line.querySelector('[name=line_qty]').value, 3);
      const price = calc.parseDecimal(line.querySelector('[name=line_price]').value, 2);
      const vat = Number(line.querySelector('[name=line_vat]').value) === 6 ? 6 : 21;
      const total = qty == null || price == null || qty < 0 || price < 0 ? 0 : calc.lineTotal(qty, price);
      const label = line.querySelector('.line-total');
      if (label) label.textContent = calc.formatMoney(total);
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

  document.querySelectorAll('.line[data-type="poste"] input, .line[data-type="poste"] select').forEach(function (field) {
    field.addEventListener('input', recalc);
    field.addEventListener('change', recalc);
  });

  const client = document.getElementById('client_id');
  const jobsite = document.getElementById('jobsite');
  if (client && jobsite) {
    let previous = client.value;
    let last = client.selectedOptions[0] ? (client.selectedOptions[0].dataset.jobsite || '') : '';
    client.addEventListener('change', function () {
      if (client.value === 'nouveau') {
        const hasLines = document.querySelector('#quote-form .line');
        if (hasLines && !window.confirm('Les modifications non enregistrées seront perdues.')) {
          client.value = previous;
          return;
        }
        window.location.href = client.getAttribute('data-nouveau');
        return;
      }
      const next = client.selectedOptions[0] ? (client.selectedOptions[0].dataset.jobsite || '') : '';
      if (!jobsite.value.trim() || jobsite.value === last) jobsite.value = next;
      last = next;
      previous = client.value;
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
