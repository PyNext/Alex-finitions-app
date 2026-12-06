(() => {
  'use strict';
  for (const group of document.querySelectorAll('[data-fixed-vat]')) {
    const basis = group.querySelector('select[name="vat_basis"]');
    const rate = group.querySelector('input[name="vat_rate"]');
    const row = group.querySelector('[data-fixed-vat-rate]');
    if (!basis || !rate || !row) continue;
    function sync() {
      const taxed = basis.value === 'htva' || basis.value === 'tvac';
      row.hidden = basis.value === 'sans_tva';
      rate.disabled = row.hidden;
      rate.required = taxed;
    }
    basis.addEventListener('change', sync);
    sync();
  }
})();
