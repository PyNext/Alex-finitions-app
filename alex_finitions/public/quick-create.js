'use strict';

(() => {
  const trigger = document.getElementById('tab-create');
  const dialog = document.getElementById('quick-create');
  if (!trigger || !dialog || typeof dialog.showModal !== 'function') return;
  const mobile = window.matchMedia('(max-width: 699px)');
  const close = dialog.querySelector('.quick-create-close');

  // Under an older web view, the anchor still opens a new quote.
  trigger.setAttribute('role', 'button');
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-controls', dialog.id);
  trigger.setAttribute('aria-expanded', 'false');
  trigger.addEventListener('click', (event) => {
    if (!mobile.matches || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (!dialog.open) dialog.showModal();
    event.preventDefault();
    trigger.setAttribute('aria-expanded', 'true');
    document.documentElement.classList.add('quick-create-open');
    close.focus({ preventScroll: true });
  });
  trigger.addEventListener('keydown', (event) => {
    if (event.key === ' ') {
      event.preventDefault();
      trigger.click();
    }
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => {
    trigger.setAttribute('aria-expanded', 'false');
    document.documentElement.classList.remove('quick-create-open');
    if (mobile.matches) trigger.focus({ preventScroll: true });
  });
  mobile.addEventListener?.('change', () => {
    if (!mobile.matches && dialog.open) dialog.close();
  });
})();
