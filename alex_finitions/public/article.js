(function () {
  const form = document.getElementById('article-form');
  if (!form || !window.AlexCalc) return;
  const calc = window.AlexCalc;
  const purchase = document.getElementById('purchase');
  const margin = document.getElementById('margin');
  const sale = document.getElementById('sale');
  const driver = document.getElementById('price-driver');

  function sync(next) {
    driver.value = next;
    const purchaseCents = calc.parseDecimal(purchase.value, 2);
    const marginBps = calc.parseDecimal(margin.value, 2);
    const saleCents = calc.parseDecimal(sale.value, 2);
    if (purchaseCents == null || marginBps == null || saleCents == null) return;
    if (next === 'sale') {
      if (purchaseCents > 0) {
        margin.value = calc.formatFixed(calc.marginFromSale(purchaseCents, Math.max(0, saleCents)), 2, true);
      }
      return;
    }
    sale.value = calc.formatFixed(Math.max(0, calc.saleFromMargin(purchaseCents, marginBps)), 2, false);
  }

  purchase.addEventListener('input', function () { sync('margin'); });
  margin.addEventListener('input', function () { sync('margin'); });
  sale.addEventListener('input', function () { sync('sale'); });
  form.addEventListener('submit', function () { sync(driver.value || 'margin'); });
})();
