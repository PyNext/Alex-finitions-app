(() => {
  'use strict';

  const indicator = document.querySelector('[data-mobile-refresh]');
  const mobile = window.matchMedia('(max-width: 999px)');
  const root = document.documentElement;
  const threshold = 86;
  const blocked = 'input, select, textarea, button, summary, [contenteditable], dialog, .tabbar, .launch-splash';
  let gesture;
  let refreshing = false;

  function atTop() {
    return window.scrollY <= 1 && (window.visualViewport?.scale ?? 1) <= 1.01;
  }

  function cancel() {
    gesture = null;
    indicator.hidden = true;
  }

  function reset() {
    refreshing = false;
    root.classList.toggle('mobile-refresh-enabled', mobile.matches);
    cancel();
  }

  function blockedTarget(target) {
    if (target.closest(blocked) || document.querySelector('dialog[open]')) return true;
    for (let node = target; node && node !== document.body; node = node.parentElement) {
      if (node.scrollHeight > node.clientHeight + 1
          && /^(auto|scroll)$/.test(window.getComputedStyle(node).overflowY)) return true;
    }
    return false;
  }

  function start(event) {
    cancel();
    if (!mobile.matches || refreshing || event.touches.length !== 1 || !atTop()
        || !event.target.closest || blockedTarget(event.target)) return;
    if (document.activeElement?.matches('input, select, textarea, [contenteditable]')) return;
    const touch = event.touches[0];
    gesture = { id: touch.identifier, x: touch.clientX, y: touch.clientY, distance: 0 };
  }

  function move(event) {
    if (!gesture) return;
    const touch = event.touches[0];
    if (event.touches.length !== 1 || touch.identifier !== gesture.id
        || !atTop() || !event.cancelable || document.querySelector('dialog[open]')) return cancel();
    const dy = touch.clientY - gesture.y;
    const dx = Math.abs(touch.clientX - gesture.x);
    if (!gesture.pulling) {
      if (dy < -4 || dx > Math.max(4, dy)) return cancel();
      if (dy <= 0 || dy < dx * 1.3) return;
      gesture.pulling = true;
    }
    event.preventDefault();
    gesture.distance = Math.max(0, dy);
    indicator.hidden = gesture.distance < 15;
    indicator.textContent = gesture.distance >= threshold ? 'Relâche pour actualiser' : 'Tire pour actualiser';
  }

  function end(event) {
    const touch = event.changedTouches[0];
    const shouldRefresh = gesture?.pulling && touch?.identifier === gesture.id && event.touches.length === 0
      && touch.clientY - gesture.y >= threshold && gesture.distance >= threshold
      && mobile.matches && atTop() && !document.querySelector('dialog[open]');
    cancel();
    if (!shouldRefresh || refreshing) return;
    refreshing = true;
    indicator.textContent = 'Actualisation…';
    indicator.hidden = false;
    window.location.reload();
  }

  reset();
  mobile.addEventListener('change', reset);
  window.addEventListener('pageshow', reset);
  document.addEventListener('touchstart', start, { passive: true });
  document.addEventListener('touchmove', move, { passive: false });
  document.addEventListener('touchend', end, { passive: true });
  document.addEventListener('touchcancel', cancel, { passive: true });
})();
