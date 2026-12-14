'use strict';

for (const form of document.querySelectorAll('[data-project-purchase-lines]')) {
  const format = new Intl.NumberFormat('fr-BE', { style: 'currency', currency: 'EUR' });
  const button = form.querySelector('button[type="submit"]');
  const output = form.querySelector('output');
  const checks = [...form.querySelectorAll('input[type="checkbox"][name="line"]')];
  const refresh = () => {
    const checked = checks.filter(check => check.checked);
    button.disabled = !checked.length;
    output.textContent = format.format(checked.reduce((sum, check) => sum + Number(check.dataset.cents), 0) / 100);
  };
  form.addEventListener('change', refresh);
  window.addEventListener('pageshow', refresh);
  refresh();
}
