(function () {
  'use strict';
  for (const form of document.querySelectorAll('[data-candidate]')) {
    const button = form.querySelector('button');
    const status = form.querySelector('[data-candidate-status]');
    if (!button || !status) continue;
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (button.disabled) return;
      const body = new URLSearchParams(new FormData(form));
      button.disabled = true;
      status.textContent = 'Enregistrement…';
      try {
        const response = await fetch(form.action, { method: 'POST', headers: { Accept: 'application/json' }, body });
        const result = await response.json();
        if (response.ok && result.ok) {
          status.textContent = 'Ajouté aux frais fixes.';
          button.textContent = 'Ajouté';
          for (const field of form.querySelectorAll('input, select')) field.disabled = true;
          return;
        }
        status.textContent = result.errors?.join(' ') || 'Ce frais n’a pas été enregistré.';
      } catch {
        status.textContent = 'Enregistrement non vérifié. Regarde tes frais fixes avant de réessayer.';
      }
      button.disabled = false;
    });
  }
})();
