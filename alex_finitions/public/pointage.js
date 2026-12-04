'use strict';

(() => {
  const opening = document.getElementById('pointage-carte');
  const dialog = document.getElementById('chantier-map-dialog');
  const view = document.getElementById('chantier-map-view');
  const address = document.getElementById('jobsite');
  const state = document.getElementById('pointage-confirmation');
  const gps = document.querySelector('#quote-form [name=jobsite_point]');
  if (!opening || !dialog || !view || !address || !state || !gps) return;
  const client = document.getElementById('client_id');
  const different = document.getElementById('jobsite-different');
  const confirm = document.getElementById('chantier-map-apply');
  const center = document.getElementById('chantier-map-center');
  const search = document.getElementById('chantier-map-query');
  const searchPoint = document.querySelector('[name=map_search_point]');
  const hint = document.getElementById('chantier-map-hint');
  const fromMap = (location) => ({ lat: location.lat, lon: location.lng });
  const addressKey = (s) => String(s || '').trim().normalize('NFC').replace(/[,\s]+/g, ' ').toLowerCase();
  const valid = (p) => Boolean(p && Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180);
  function pointFrom(value) {
    try { const p = JSON.parse(value); return valid(p) ? p : null; } catch { return null; }
  }
  let map;
  let marker;
  let chosen = null;
  let revision = 0;
  let touched = false;

  function select(point, confirmed) {
    if (!valid(point)) return;
    if (!marker) {
      marker = L.marker([point.lat, point.lon], {
        draggable: true, title: 'Repère du chantier',
        icon: L.divIcon({ className: 'chantier-map-marker', iconSize: [27, 35], iconAnchor: [13, 35] }),
      }).addTo(map);
      marker.on('dragend', () => select(fromMap(marker.getLatLng()), true));
    } else {
      marker.setLatLng([point.lat, point.lon]);
    }
    chosen = confirmed ? { lat: point.lat, lon: point.lon } : null;
    confirm.disabled = !chosen;
    hint.textContent = chosen ? 'Repère placé. Confirme pour l’utiliser sur le devis.' : 'Déplace le repère ou touche la carte pour choisir un emplacement.';
  }
  function chooseAt(point) {
    touched = true;
    if (map.getZoom() < 15) {
      hint.textContent = 'Zoome davantage pour placer le repère précisément.';
      return;
    }
    select(point, true);
  }
  function initialize() {
    map = L.map(view, { attributionControl: true, maxZoom: 19, minZoom: 5, scrollWheelZoom: false });
    map.attributionControl.setPrefix(false);
    const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, referrerPolicy: 'strict-origin-when-cross-origin',
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>',
    }).addTo(map);
    let loaded = false;
    tiles.on('tileload', () => { loaded = true; });
    tiles.on('tileerror', () => {
      if (!loaded && !chosen) hint.textContent = 'Fond de carte indisponible. Réessaie plus tard ou utilise les suggestions d’adresse.';
    });
    map.on('click', (event) => chooseAt(fromMap(event.latlng)));
  }
  function zoomTo(point, alreadyConfirmed) {
    map.setView([point.lat, point.lon], point.approximate ? 14 : 18, { animate: false });
    select(point, alreadyConfirmed);
  }

  opening.addEventListener('click', async () => {
    const currentAddress = address.value.trim();
    if (!currentAddress) {
      state.textContent = 'Sélectionne un client avec une adresse ou indique une adresse de chantier.';
      return;
    }
    if (typeof L === 'undefined' || typeof dialog.showModal !== 'function') {
      state.textContent = 'La carte n’est pas disponible dans ce navigateur. Utilise les suggestions d’adresse.';
      return;
    }
    const token = ++revision;
    touched = false;
    chosen = null;
    confirm.disabled = true;
    search.value = currentAddress;
    searchPoint.value = '';
    hint.textContent = 'Recherche l’adresse ou zoome pour placer le repère.';
    dialog.showModal();
    if (!map) initialize();
    if (marker) { marker.remove(); marker = null; }
    map.invalidateSize();
    const saved = pointFrom(gps.value);
    if (saved && addressKey(saved.address) === addressKey(currentAddress)) {
      zoomTo(saved, true);
      return;
    }
    map.setView([50.65, 4.65], 8, { animate: false });
    if (different?.checked || !/^\d+$/.test(client?.value || '')) return;
    try {
      const response = await fetch(opening.dataset.clientsUrl + '/' + client.value + '/emplacement-devis', { cache: 'no-store' });
      if (!response.ok) return;
      const { point } = await response.json();
      if (token === revision && dialog.open && !touched && valid(point) && addressKey(point.address) === addressKey(currentAddress)) {
        zoomTo(point, true);
      }
    } catch { /* The map stays usable when a saved point cannot be loaded. */ }
  });
  document.getElementById('chantier-map-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    revision += 1;
    opening.focus({ preventScroll: true });
  });
  document.getElementById('chantier-map-search-form').addEventListener('submit', (event) => {
    event.preventDefault();
    touched = true;
    search.focus();
    search.dispatchEvent(new Event('input'));
  });
  search.addEventListener('batibot-address-chosen', () => {
    touched = true;
    const point = pointFrom(searchPoint.value);
    if (point) {
      zoomTo(point, false);
      search.blur();
    } else hint.textContent = 'Place le repère en zoomant sur la carte.';
  });
  center.addEventListener('click', () => chooseAt(fromMap(map.getCenter())));
  confirm.addEventListener('click', () => {
    if (!chosen) return;
    gps.value = JSON.stringify({ address: address.value.trim(), ...chosen });
    state.textContent = 'Emplacement confirmé sur la carte.';
    dialog.close();
  });
  address.addEventListener('input', () => { state.textContent = ''; });
  address.addEventListener('batibot-address-chosen', () => {
    state.textContent = gps.value ? 'Emplacement disponible pour cette adresse.' : 'Sélectionne une adresse précise avec son numéro.';
  });
  client?.addEventListener('change', () => { state.textContent = ''; });
})();
