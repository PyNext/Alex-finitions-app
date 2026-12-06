'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const script = fs.readFileSync(path.join(__dirname, '../public/profile-crop.js'), 'utf8');

function fixture() {
  const handlers = new Map();
  const element = () => ({
    hidden: true, disabled: false,
    addEventListener(name, fn) { handlers.set(this, { ...handlers.get(this), [name]: fn }); },
  });
  const canvas = element();
  let rect;
  let exported = 0;
  let response = { status: 204 };
  const photos = [];
  const uploads = [];
  const redirects = [];
  const revoked = [];
  Object.assign(canvas, {
    width: 512, setPointerCapture() {}, getBoundingClientRect: () => ({ width: 256 }),
    getContext: () => ({ fillRect() {}, drawImage(_, ...drawing) { rect = drawing; } }),
    toBlob(resolve, mime) { exported++; resolve(new Blob(['retouche'], { type: mime })); },
  });
  const zoom = Object.assign(element(), { value: '1' });
  const fields = {
    'input[type="file"]': element(), '[data-crop-controls]': element(),
    '[data-crop-preview]': canvas, '[data-crop-zoom]': zoom,
    '[data-crop-reset]': element(), '[data-crop-error]': element(), 'button[type="submit"]': element(),
  };
  const form = Object.assign(element(), {
    querySelector: (q) => fields[q],
    action: '/api/hassio_ingress/batibot_profil1234/reglages/photo-profil',
    dataset: { successHref: '/api/hassio_ingress/batibot_profil1234/?profil=ok' },
  });
  vm.runInNewContext(script, {
    document: { querySelector: () => form },
    window: { location: { assign: (url) => redirects.push(url) } },
    Image: class { set src(value) { photos.push(this); this.source = value; } },
    URL: { createObjectURL: () => 'blob:' + photos.length, revokeObjectURL: (src) => revoked.push(src) },
    fetch: async (target, options) => { uploads.push({ target, options }); return response; },
    FormData,
  });
  const fire = (el, name, event = {}) => handlers.get(el)[name]({ preventDefault() {}, ...event });
  const choose = (type = 'image/jpeg') => {
    fields['input[type="file"]'].files = [new Blob(['original'], { type })];
    fire(fields['input[type="file"]'], 'change');
  };
  const load = (i, w, h) => {
    Object.assign(photos[i], { naturalWidth: w, naturalHeight: h });
    photos[i].onload();
  };
  return { canvas, zoom, form, fields, choose, load, fire, uploads, redirects, revoked,
    rect: () => rect, exported: () => exported, respond: (value) => { response = value; } };
}

test('photo de profil : cadrage sans bords blancs, déplacement, zoom et recentrage', () => {
  const f = fixture();
  f.choose();
  f.load(0, 400, 800);
  assert.deepEqual(f.rect(), [0, -256, 512, 1024]);
  const event = { pointerId: 1, button: 0 };
  f.fire(f.canvas, 'pointerdown', { ...event, clientX: 45, clientY: 10 });
  f.fire(f.canvas, 'pointermove', { ...event, clientX: 500, clientY: 900 });
  assert.deepEqual(f.rect(), [0, 0, 512, 1024], 'limits the move to the canvas coverage');
  f.fire(f.canvas, 'pointercancel', event);
  f.zoom.value = '2';
  f.fire(f.zoom, 'input');
  assert.deepEqual(f.rect(), [-256, -512, 1024, 2048]);
  f.fire(f.fields['[data-crop-reset]'], 'click');
  assert.deepEqual(f.rect(), [-256, -768, 1024, 2048]);
  f.fire(f.canvas, 'keydown', { key: 'ArrowLeft' });
  assert.deepEqual(f.rect(), [-266, -768, 1024, 2048]);
});

test('photo de profil : ne transmet que le recadrage avec le préfixe Ingress', async () => {
  const f = fixture();
  f.choose('image/png');
  f.choose();
  f.load(0, 100, 100);
  await f.fire(f.form, 'submit');
  assert.equal(f.uploads.length, 0);
  f.load(1, 800, 400);
  assert.deepEqual(f.revoked, ['blob:0', 'blob:1']);
  f.respond({ status: 400, headers: new Headers({ 'Content-Type': 'application/json' }), json: async () => ({ error: 'Photo refusée.' }) });
  await f.fire(f.form, 'submit');
  assert.equal(f.fields['[data-crop-error]'].textContent, 'Photo refusée.');
  assert.equal(f.fields['button[type="submit"]'].disabled, false);
  assert.equal(f.redirects.length, 0);
  f.respond({ status: 204 });
  await Promise.all([f.fire(f.form, 'submit'), f.fire(f.form, 'submit')]);
  assert.equal(f.exported(), 2);
  assert.equal(f.uploads.length, 2);
  const { target, options } = f.uploads[1];
  assert.equal(target, f.form.action);
  assert.equal(options.headers.Accept, 'application/json');
  assert.deepEqual([...options.body.keys()], ['profile_photo']);
  assert.equal(await options.body.get('profile_photo').text(), 'retouche');
  assert.deepEqual(f.redirects, [f.form.dataset.successHref]);
});
