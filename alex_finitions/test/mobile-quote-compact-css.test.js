'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const css = fs.readFileSync(path.join(__dirname, '../public/style.css'), 'utf8');

test('encodage mobile : poste plus compact, chiffres lisibles et menu rond à l’angle supérieur', () => {
  const block = css.split('/* Mobile quote entry:')[1]?.split('@media (max-width: 999px)')[0];
  assert.ok(block);
  assert.match(block, /@media screen and \(max-width: 699px\)/);
  assert.match(block, /data-workspace="quote".*data-type="poste".*line-bar > strong \{ display: none; \}/);
  assert.match(block, /poste-quarters :is\(input, select\)\s*\{[^}]*height: 36px;[^}]*font-size: 16px;/);
  assert.match(css, /\.corner-action\s*\{[^}]*position: absolute;[^}]*top: -13px;[^}]*right: -11px;/);
  assert.match(css, /\.corner-action > summary::before\s*\{[^}]*border-radius: 50%/);
  assert.match(block, /line-sum\s*\{[^}]*grid-row: 3;/);
  assert.doesNotMatch(block, /textarea/);
});
