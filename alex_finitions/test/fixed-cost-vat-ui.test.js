'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const script = fs.readFileSync(path.join(__dirname, '../public/fixed-cost-vat.js'), 'utf8');

test('UI frais fixes : aucun taux présélectionné ; taux requis pour HTVA/TVAC, masqué pour Sans TVA', () => {
  let onChange;
  const basis = { value: '', addEventListener(event, callback) { assert.equal(event, 'change'); onChange = callback; } };
  const rate = { value: '' };
  const row = { hidden: false };
  const nodes = { 'select[name="vat_basis"]': basis, 'input[name="vat_rate"]': rate, '[data-fixed-vat-rate]': row };
  vm.runInNewContext(script, { document: { querySelectorAll: () => [{ querySelector: (selector) => nodes[selector] }] } });
  assert.equal(rate.value, '');
  assert.equal(rate.required, false);
  assert.equal(row.hidden, false);
  for (const value of ['htva', 'tvac']) {
    basis.value = value;
    onChange();
    assert.equal(rate.required, true);
    assert.equal(rate.disabled, false);
  }
  basis.value = 'sans_tva';
  onChange();
  assert.equal(rate.required, false);
  assert.equal(rate.disabled, true);
  assert.equal(row.hidden, true);
});
