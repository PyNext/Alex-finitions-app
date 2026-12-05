'use strict';

const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');
const script = readFileSync(join(__dirname, '../public/mobile-refresh.js'), 'utf8');

function fixture() {
  const listeners = {};
  const indicator = {};
  const flags = { mobile: { matches: true, addEventListener() {} }, dialog: false, blocked: false, field: false, nested: false };
  let reloads = 0;
  const target = { closest: () => flags.blocked, scrollHeight: 500, clientHeight: 120 };
  const doc = {
    querySelector: (q) => q === 'dialog[open]' ? flags.dialog : indicator,
    documentElement: { classList: { toggle() {} } },
    activeElement: { matches: () => flags.field },
    addEventListener: (name, fn) => { listeners[name] = fn; },
  };
  const win = {
    scrollY: 0, visualViewport: { scale: 1 },
    matchMedia: () => flags.mobile, addEventListener() {},
    getComputedStyle: () => ({ overflowY: flags.nested ? 'auto' : 'visible' }),
    location: { reload() { reloads += 1; } },
  };
  vm.runInNewContext(script, { document: doc, window: win });
  const point = (y, x = 50) => ({ identifier: 1, clientX: x, clientY: y });
  function fire(name, touch, options = {}) {
    let prevented = false;
    listeners[name]({
      target, touches: name === 'touchend' ? [] : [touch], changedTouches: [touch],
      cancelable: true, preventDefault() { prevented = true; }, ...options,
    });
    return prevented;
  }
  const start = () => fire('touchstart', point(100));
  const move = (y, x, options) => fire('touchmove', point(y, x), options);
  const end = (y) => fire('touchend', point(y));
  return { flags, window: win, indicator, start, move, end, fire, reloads: () => reloads };
}

test('un geste long depuis le haut actualise une fois, seulement au relâchement', () => {
  const f = fixture();
  f.start();
  assert.equal(f.move(126), true);
  assert.equal(f.indicator.textContent, 'Tire pour actualiser');
  f.move(195);
  assert.equal(f.indicator.textContent, 'Relâche pour actualiser');
  assert.equal(f.reloads(), 0);
  f.end(195);
  assert.equal(f.reloads(), 1);
  f.start(); f.move(205); f.end(205);
  assert.equal(f.reloads(), 1);
});

test('pas d’actualisation en défilant, en zoomant, sur un contrôle ou sans valider le geste', () => {
  for (const exclude of [
    f => { f.window.scrollY = 100; },
    f => { f.window.visualViewport.scale = 1.5; },
    f => { f.flags.field = true; },
    f => { f.flags.blocked = true; },
    f => { f.flags.dialog = true; },
    f => { f.flags.nested = true; },
    f => { f.flags.mobile.matches = false; },
  ]) {
    const f = fixture();
    exclude(f);
    f.start();
    assert.equal(f.move(210), false);
    f.end(210);
    assert.equal(f.reloads(), 0);
  }
  const f = fixture();
  f.start(); f.move(140); f.end(140);
  f.start(); f.move(125, 150); f.move(210); f.end(210);
  f.start(); f.move(200); f.fire('touchcancel'); f.end(200);
  f.start(); f.move(200); f.move(130); f.end(130);
  f.start(); f.move(200); f.move(210, 50, { touches: [{ identifier: 1 }, { identifier: 2 }] }); f.end(210);
  assert.equal(f.reloads(), 0);
});
