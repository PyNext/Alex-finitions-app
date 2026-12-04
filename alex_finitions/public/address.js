(function () {
  document.querySelectorAll('#jobsite, [data-address-suggestions]').forEach(attachSuggestions);

  function attachSuggestions(field) {
    const pointName = field.dataset.addressPoint || (field.id === 'jobsite' ? 'jobsite_point' : '');
    const gps = pointName ? field.form?.elements.namedItem(pointName) : null;
    const list = document.createElement('ul');
    list.className = 'suggestions';
    list.hidden = true;
    (field.closest('label') || field).insertAdjacentElement('afterend', list);

    let timer = null;
    let seq = 0;

    function formatPlace(props) {
      const road = [props.street || props.name || '', props.housenumber || '']
        .map(function (part) { return String(part || '').trim(); })
        .filter(Boolean)
        .join(' ');
      const locality = props.city || props.town || props.village || props.locality || '';
      const city = [props.postcode, locality].map(function (part) {
        return String(part || '').trim();
      }).filter(Boolean).join(' ');
      if (road && city) return road + ', ' + city;
      return road || city;
    }

    function hide() {
      list.hidden = true;
      list.replaceChildren();
    }

    function show(matches) {
      list.replaceChildren();
      matches.forEach(function (match) {
        const label = match.address;
        const item = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.addEventListener('mousedown', function (event) { event.preventDefault(); });
        button.addEventListener('click', function () {
          field.value = label;
          if (gps) gps.value = Number.isFinite(match.lat) && Number.isFinite(match.lon) ? JSON.stringify(match) : '';
          window.clearTimeout(timer);
          seq += 1;
          hide();
          field.focus({ preventScroll: true });
          field.dispatchEvent(new Event('batibot-address-chosen'));
        });
        item.append(button);
        list.append(item);
      });
      list.hidden = matches.length === 0;
    }

    async function search(query) {
      const token = ++seq;
      try {
        const url = 'https://photon.komoot.io/api/?q=' + encodeURIComponent(query)
          + '&lang=fr&limit=5&lat=50.5&lon=4.4&bbox=2.5,49.5,6.4,51.5';
        const response = await fetch(url);
        if (!response.ok) throw new Error('photon');
        const data = await response.json();
        if (token !== seq) return;
        const matches = [];
        (data.features || []).forEach(function (feature) {
          const props = feature.properties || {};
          const label = formatPlace(props);
          if (!label || matches.some(function (match) { return match.address === label; })) return;
          // Don't activate pointage on the centre of a street or city.
          const exact = Boolean(props.housenumber);
          const allowApproximate = field.dataset.addressApproximate === 'true';
          const coordinates = (exact || allowApproximate) && feature.geometry?.type === 'Point' ? feature.geometry.coordinates : [];
          matches.push({ address: label, lon: coordinates?.[0], lat: coordinates?.[1], ...(allowApproximate ? { approximate: !exact } : {}) });
        });
        show(matches.slice(0, 5));
      } catch {
        if (token === seq) hide();
      }
    }

    field.addEventListener('input', function () {
      if (gps) gps.value = '';
      seq += 1;
      window.clearTimeout(timer);
      const query = field.value.trim();
      hide();
      if (query.length < 4) return;
      timer = window.setTimeout(function () { search(query); }, 300);
    });

    function closeOnBlur() {
      window.setTimeout(function () {
        const current = document.activeElement;
        if (current !== field && !list.contains(current)) {
          window.clearTimeout(timer);
          seq += 1;
          hide();
        }
      }, 150);
    }

    function escapeSuggestions(event) {
      if (event.key !== 'Escape') return;
      window.clearTimeout(timer);
      seq += 1;
      hide();
      field.focus({ preventScroll: true });
    }
    field.addEventListener('blur', closeOnBlur);
    list.addEventListener('focusout', closeOnBlur);
    field.addEventListener('keydown', escapeSuggestions);
    list.addEventListener('keydown', escapeSuggestions);
  }
})();
