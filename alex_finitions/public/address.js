(function () {
  const field = document.getElementById('jobsite');
  if (!field) return;

  const list = document.createElement('ul');
  list.className = 'suggestions';
  list.hidden = true;
  field.insertAdjacentElement('afterend', list);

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

  function show(labels) {
    list.replaceChildren();
    labels.forEach(function (label) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.addEventListener('mousedown', function (event) { event.preventDefault(); });
      button.addEventListener('click', function () {
        field.value = label;
        hide();
      });
      item.append(button);
      list.append(item);
    });
    list.hidden = labels.length === 0;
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
      const labels = [];
      (data.features || []).forEach(function (feature) {
        const label = formatPlace(feature.properties || {});
        if (label && labels.indexOf(label) === -1) labels.push(label);
      });
      show(labels.slice(0, 5));
    } catch {
      if (token === seq) hide();
    }
  }

  field.addEventListener('input', function () {
    window.clearTimeout(timer);
    const query = field.value.trim();
    if (query.length < 4) {
      seq += 1;
      hide();
      return;
    }
    timer = window.setTimeout(function () { search(query); }, 300);
  });

  field.addEventListener('blur', function () {
    window.setTimeout(hide, 150);
  });
})();
