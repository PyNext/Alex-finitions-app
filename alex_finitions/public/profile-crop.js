(function () {
  'use strict';

  const form = document.querySelector('[data-profile-crop]');
  if (!form) return;
  const picker = form.querySelector('input[type="file"]');
  const controls = form.querySelector('[data-crop-controls]');
  const frame = form.querySelector('[data-crop-preview]');
  const zoom = form.querySelector('[data-crop-zoom]');
  const reset = form.querySelector('[data-crop-reset]');
  const alert = form.querySelector('[data-crop-error]');
  const submit = form.querySelector('button[type="submit"]');
  const ctx = frame.getContext('2d');
  if (!ctx || !frame.toBlob || typeof fetch !== 'function') return;
  const size = frame.width;
  let image;
  let drag;
  let selection = 0;
  let uploading = false;
  let x = 0;
  let y = 0;
  submit.disabled = true;

  function error(message = '') {
    alert.textContent = message;
    alert.hidden = !message;
  }

  function paint() {
    if (!image) return;
    const scale = size / Math.min(image.naturalWidth, image.naturalHeight) * Number(zoom.value);
    const w = image.naturalWidth * scale;
    const h = image.naturalHeight * scale;
    const limitX = Math.max(0, (w - size) / 2);
    const limitY = Math.max(0, (h - size) / 2);
    x = Math.max(-limitX, Math.min(limitX, x));
    y = Math.max(-limitY, Math.min(limitY, y));
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(image, (size - w) / 2 + x, (size - h) / 2 + y, w, h);
  }

  picker.addEventListener('change', () => {
    const current = ++selection;
    image = null;
    drag = undefined;
    submit.disabled = true;
    controls.hidden = true;
    error();
    const file = picker.files[0];
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) return error('Choisis une photo de 20 Mo maximum.');
    if (file.type && !['image/png', 'image/jpeg'].includes(file.type)) return error('Choisis une image PNG ou JPEG.');
    const source = URL.createObjectURL(file);
    const candidate = new Image();
    candidate.onload = () => {
      URL.revokeObjectURL(source);
      if (current !== selection) return;
      if (!candidate.naturalWidth || !candidate.naturalHeight || candidate.naturalWidth * candidate.naturalHeight > 50_000_000) {
        return error('Cette image est trop grande. Choisis une version plus petite.');
      }
      image = candidate;
      x = 0;
      y = 0;
      zoom.value = '1';
      controls.hidden = false;
      submit.disabled = false;
      paint();
    };
    candidate.onerror = () => {
      URL.revokeObjectURL(source);
      if (current === selection) error('Impossible d’ouvrir cette photo. Essaie un PNG ou un JPEG.');
    };
    candidate.src = source;
  });

  zoom.addEventListener('input', paint);
  reset.addEventListener('click', () => {
    x = 0;
    y = 0;
    paint();
  });

  frame.addEventListener('pointerdown', (event) => {
    if (!image || uploading || drag || event.button !== 0) return;
    frame.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
  });
  frame.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return;
    const factor = size / frame.getBoundingClientRect().width;
    x += (event.clientX - drag.x) * factor;
    y += (event.clientY - drag.y) * factor;
    drag.x = event.clientX;
    drag.y = event.clientY;
    paint();
  });
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    frame.addEventListener(name, (event) => { if (drag?.id === event.pointerId) drag = undefined; });
  }
  frame.addEventListener('keydown', (event) => {
    if (!image || uploading) return;
    const step = event.shiftKey ? 40 : 10;
    switch (event.key) {
      case 'ArrowLeft': x -= step; break;
      case 'ArrowRight': x += step; break;
      case 'ArrowUp': y -= step; break;
      case 'ArrowDown': y += step; break;
      default: return;
    }
    event.preventDefault();
    paint();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!image || uploading) return;
    uploading = true;
    drag = undefined;
    picker.disabled = zoom.disabled = reset.disabled = submit.disabled = true;
    error();
    let saved = false;
    try {
      const file = await new Promise((resolve) => frame.toBlob(resolve, 'image/jpeg', 0.9));
      if (!file || file.type !== 'image/jpeg') throw new Error('Impossible de préparer la photo.');
      const data = new FormData();
      data.append('profile_photo', file, 'profil.jpg');
      const response = await fetch(form.action, { method: 'POST', headers: { Accept: 'application/json' }, body: data });
      if (response.status !== 204) {
        if (response.headers.get('content-type')?.includes('application/json')) {
          const info = await response.json();
          if (info.error) throw new Error(info.error);
        }
        throw new Error('La photo n’a pas pu être enregistrée. Réessaie.');
      }
      saved = true;
      window.location.assign(form.dataset.successHref);
    } catch (problem) {
      error(problem instanceof TypeError ? 'Enregistrement impossible. Vérifie ta connexion et réessaie.' : problem.message);
    } finally {
      if (!saved) {
        uploading = false;
        picker.disabled = zoom.disabled = reset.disabled = submit.disabled = false;
      }
    }
  });
}());
