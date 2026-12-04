'use strict';

(() => {
  const button = document.getElementById('pointage-localiser');
  const address = document.getElementById('jobsite');
  const state = document.getElementById('pointage-confirmation');
  const gps = document.querySelector('[name=jobsite_point]');
  if (!button || !address || !state || !gps) return;
  const number = (id) => {
    const value = document.getElementById(id).value.trim();
    return /^-?\d+(?:[.,]\d+)?$/.test(value) ? Number(value.replace(',', '.')) : NaN;
  };
  button.addEventListener('click', () => {
    const lat = number('pointage-lat');
    const lon = number('pointage-lon');
    if (!address.value.trim() || !Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180) {
      state.textContent = 'Indique l’adresse et des coordonnées GPS valides.';
      return;
    }
    gps.value = JSON.stringify({ address: address.value.trim(), lat, lon });
    state.textContent = 'Emplacement disponible pour cette adresse.';
  });
  address.addEventListener('input', () => { state.textContent = ''; });
  address.addEventListener('batibot-address-chosen', () => {
    state.textContent = gps.value ? 'Emplacement disponible pour cette adresse.' : 'Sélectionne une adresse précise avec son numéro.';
  });
  document.getElementById('client_id')?.addEventListener('change', () => { state.textContent = ''; });
})();
