'use strict';

const summary = document.querySelector('[data-chantier-summary]');
if (summary) {
  const update = async () => {
    if (document.hidden) return;
    try {
      const response = await fetch(summary.dataset.chantierSummary, { cache: 'no-store', redirect: 'error' });
      if (!response.ok) return;
      const values = await response.json();
      for (const cell of summary.querySelectorAll('[data-sum]')) {
        const value = values[cell.dataset.sum];
        if (typeof value === 'string' && cell.textContent !== value) cell.textContent = value;
      }
    } catch { /* Leave the last visible totals if the connection drops. */ }
  };
  setInterval(update, 15_000);
  document.addEventListener('visibilitychange', update);
}

const dayPicker = document.querySelector('[data-chantier-day-picker]');
if (dayPicker) {
  dayPicker.addEventListener('change', () => {
    if (dayPicker.value && dayPicker.validity.valid) dayPicker.form.requestSubmit();
  });
}
