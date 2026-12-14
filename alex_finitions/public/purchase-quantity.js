'use strict';

(function () {
  const scale = 1_000_000;
  function toUnits(value) {
    if (typeof value !== 'string') return null;
    const match = /^(\d{1,9})(?:[.,](\d{1,6})0*)?$/.exec(value.trim());
    if (!match) return null;
    const units = Number(match[1]) * scale + Number((match[2] || '').padEnd(6, '0'));
    return units > 0 ? units : null;
  }
  function display(units) {
    return String(units / scale).replace('.', ',');
  }
  function partCents(cents, total, selected, remainingUnits, remainingCents) {
    if (!total || selected === remainingUnits) return remainingCents;
    const rounded = Number((BigInt(cents) * BigInt(selected) * 2n + BigInt(total)) / (2n * BigInt(total)));
    return Math.min(remainingCents, rounded);
  }
  const api = { toUnits, display, partCents };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.batibotPurchaseQuantity = api;
})();
