'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (file) => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');

test('iPhone WebKit installé : surface initiale pleine largeur, sans couvrir les contrôles ni occuper de place', () => {
  const head = read('views/partials/head.ejs');
  const css = read('public/style.css');
  assert.match(head, /<body[^\n]+>\n<div class="standalone-top-tone" aria-hidden="true"><\/div>/);
  assert.match(head, /name="viewport" content="width=device-width, initial-scale=1"/);
  assert.doesNotMatch(head, /black-translucent/);
  assert.ok(head.includes('style.css?v='+require('../package.json').version));
  assert.match(css, /\.standalone-top-tone \{ display: none; \}/);
  const scope = css.match(/@media \(display-mode: standalone\) and \(max-width: 999px\)\s*\{\s*@supports \(-webkit-touch-callout: none\) and \(-webkit-background-clip: text\)\s*\{\s*\.standalone-top-tone\s*\{([^}]+)\}/);
  assert.ok(scope);
  const rules = scope[1];
  assert.match(rules, /position: fixed/);
  assert.match(rules, /inset: 0 0 auto/);
  assert.match(rules, /height: 12px/);
  assert.match(rules, /pointer-events: none/);
  assert.match(rules, /background-color: var\(--bg\)/);
  assert.match(rules, /-webkit-background-clip: text/);
  assert.doesNotMatch(rules, /opacity:|visibility:|filter:/);
  assert.match(css, /:is\(\.batibot-home, \.batibot-menu\.has-nav\) main \{ padding-top: calc\(12px \+ env\(safe-area-inset-top, 0px\)\)/);
});
