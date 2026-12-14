'use strict';

for (const form of document.querySelectorAll('[data-project-purchase-lines]')) {
  const {toUnits,partCents}=window.batibotPurchaseQuantity;
  const format = new Intl.NumberFormat('fr-BE',{style:'currency',currency:'EUR'});
  const button = form.querySelector('button[type="submit"]');
  const output = form.querySelector('output');
  const error = form.querySelector('[data-purchase-quantity-error]');
  const rows = [...form.querySelectorAll('[data-purchase-article]')].map(row=>({
    check:row.querySelector('input[type="checkbox"]'), quantity:row.querySelector('[data-purchase-quantity]'),
    cents:Number(row.dataset.cents), restCents:Number(row.dataset.remainingCents),
    units:Number(row.dataset.units), restUnits:Number(row.dataset.remainingUnits),
  }));
  function refresh() {
    let invalid=false,sum=0;
    for(const row of rows) {
      if (row.check.disabled || !row.check.checked) {
        row.quantity?.removeAttribute('aria-invalid');
        continue;
      }
      const units=row.quantity ? toUnits(row.quantity.value) : null;
      const bad=Boolean(row.quantity && (!units || units>row.restUnits));
      if(row.quantity) row.quantity.setAttribute('aria-invalid',String(bad));
      invalid ||= bad;
      if(!bad) sum+=partCents(row.cents,row.units,units,row.restUnits,row.restCents);
    }
    error.hidden=!invalid;
    button.disabled=invalid || sum<=0;
    output.textContent=format.format(sum/100);
  }
  form.addEventListener('change',refresh);
  form.addEventListener('input',refresh);
  window.addEventListener('pageshow',refresh);
  refresh();
}
