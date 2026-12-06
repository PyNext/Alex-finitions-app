(() => {
  'use strict';

  const dialog = document.querySelector('[data-record-delete-dialog]');
  const hasModal = dialog && typeof dialog.showModal === 'function';
  const mobile = window.matchMedia('(max-width: 699px)');
  const root = document.documentElement;
  const width = 88;
  const activation = 9;
  const threshold = 43;
  let active = null;
  let gesture = null;
  let suppressUntil = 0;
  let pending = null;
  let swipeOrigin = null;
  let buttonTap = null;
  let modalPress = null;

  function setOffset(row, px, dragging = false) {
    row.classList.toggle('record-slide-active', px > 0);
    row.classList.toggle('record-slide-dragging', dragging);
    const button = row.querySelector('[data-swipe-action]');
    if (button) button.hidden = px === 0;
    button?.toggleAttribute('inert', dragging);
    if (px) row.style.setProperty('--record-swipe-transform', 'translateX(' + (-px) + 'px)');
    else row.style.removeProperty('--record-swipe-transform');
  }

  function closeActive() {
    if (active) setOffset(active, 0);
    active = null;
  }

  function reset() {
    if (gesture) setOffset(gesture.row, 0);
    gesture = null;
    buttonTap = null;
    closeActive();
    root.classList.toggle('list-swipe-enabled', mobile.matches);
  }

  function requestDelete(button) {
    if (pending || dialog?.open) return;
    const row = button.closest('[data-swipe-delete]');
    if (!row || row !== active) return;
    const form = row.querySelector('form[data-list-delete]');
    if (!form) return;
    swipeOrigin = button;
    try { form.requestSubmit(form.querySelector('button[type="submit"]')); }
    finally { swipeOrigin = null; }
  }

  function start(event) {
    if (!mobile.matches || event.pointerType !== 'touch' || !event.isPrimary || (dialog && dialog.open)) return;
    const button = event.target.closest('[data-swipe-action]');
    if (button) {
      if (hasModal) buttonTap = { button, id: event.pointerId, x: event.clientX, y: event.clientY };
      return;
    }
    if (event.clientX < 22 || event.clientX > window.innerWidth - 14) return;
    if (event.target.closest('button, summary, .quote-actions-options, input, select, textarea')) return;
    const row = event.target.closest('[data-swipe-delete]');
    if (!row) return closeActive();
    if (row.querySelector('details[open]')) return;
    if (active && active !== row) closeActive();
    gesture = { row, id: event.pointerId, x: event.clientX, y: event.clientY,
      wasOpen: active === row, dragging: false, offset: active === row ? width : 0 };
  }

  function move(event) {
    if (!gesture || event.pointerId !== gesture.id) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (!gesture.dragging) {
      if (Math.abs(dy) >= activation && Math.abs(dy) > Math.abs(dx)) { gesture = null; return; }
      if (Math.abs(dx) < activation || Math.abs(dx) < Math.abs(dy) * 1.4) return;
      if (!gesture.wasOpen && dx > 0) { gesture = null; return; }
      gesture.dragging = true;
      if (typeof gesture.row.setPointerCapture === 'function') gesture.row.setPointerCapture(event.pointerId);
    }
    const offset = Math.min(width, Math.max(0, (gesture.wasOpen ? width : 0) - dx));
    gesture.offset = offset;
    if (event.cancelable) event.preventDefault();
    setOffset(gesture.row, offset, true);
  }

  function end(event) {
    if (buttonTap?.id === event.pointerId) {
      const touch = buttonTap;
      buttonTap = null;
      if (touch.button.contains(event.target) && Math.hypot(event.clientX - touch.x, event.clientY - touch.y) < activation) {
        requestDelete(touch.button);
      }
      return;
    }
    if (!gesture || event.pointerId !== gesture.id) return;
    const current = gesture;
    gesture = null;
    if (!current.dragging) return;
    suppressUntil = Date.now() + 260;
    if (current.offset >= threshold) {
      if (active && active !== current.row) setOffset(active, 0);
      active = current.row;
      setOffset(current.row, width);
    } else {
      active = null;
      setOffset(current.row, 0);
    }
  }

  function cancel(event) {
    if (buttonTap?.id === event.pointerId) buttonTap = null;
    if (!gesture || gesture.id !== event.pointerId) return;
    const current = gesture;
    gesture = null;
    setOffset(current.row, current.wasOpen ? width : 0);
  }

  document.addEventListener('pointerdown', start, { passive: true });
  document.addEventListener('pointermove', move, { passive: false });
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', cancel);
  document.addEventListener('click', (event) => {
    if (dialog?.open && dialog.contains(event.target)) {
      const button = event.target.closest('button');
      // Opening the dialog during a touch can retarget its trailing click to the modal.
      // A pointer click must begin on the same dialog button; keyboard clicks still work.
      if (button && (event.detail > 0 || event.pointerType) && modalPress !== button) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      modalPress = null;
      return;
    }
    const swipeButton = event.target.closest('[data-swipe-action]');
    if (swipeButton) {
      requestDelete(swipeButton);
      return;
    }
    if (Date.now() < suppressUntil && event.target.closest('[data-swipe-delete]')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (active && !(dialog && dialog.contains(event.target))) {
      if (event.target.closest('.record-main')?.closest('[data-swipe-delete]') === active) {
        event.preventDefault();
      }
      closeActive();
    }
  }, true);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !(dialog && dialog.open)) closeActive();
  });
  window.addEventListener('scroll', () => { if (!gesture?.dragging && !(dialog && dialog.open)) closeActive(); }, { passive: true });
  window.addEventListener('pageshow', reset);
  mobile.addEventListener('change', reset);

  if (hasModal) {
    dialog.addEventListener('pointerdown', (event) => { modalPress = event.target.closest('button'); });
    dialog.addEventListener('pointercancel', () => { modalPress = null; });
    document.addEventListener('submit', (event) => {
      const form = event.target;
      if (!form.matches('form[data-list-delete]')) return;
      // This dialog replaces the inline native confirmation, which remains a fallback.
      event.preventDefault();
      event.stopImmediatePropagation();
      if (pending) return;
      pending = { form, origin: swipeOrigin || event.submitter || document.activeElement };
      modalPress = null;
      dialog.returnValue = '';
      dialog.querySelector('#record-delete-message').textContent = form.dataset.listDelete;
      dialog.showModal();
    }, true);
    dialog.addEventListener('close', () => {
      const choice = pending;
      pending = null;
      if (!choice) return;
      if (dialog.returnValue === 'delete') HTMLFormElement.prototype.submit.call(choice.form);
      else choice.origin?.focus();
    });
  }

  reset();
})();
