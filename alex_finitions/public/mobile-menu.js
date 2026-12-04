(function () {
  const search = document.getElementById('mobile-menu-search');
  const menu = document.getElementById('mobile-menu-groups');
  const empty = document.getElementById('mobile-menu-empty');
  if (!search || !menu || !empty) return;
  const normalize = (value) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
  const groups = [...menu.querySelectorAll('.mobile-menu-group')].map((group) => ({
    group,
    links: [...group.querySelectorAll('[data-menu-link]')].map((link) => ({
      link, label: normalize(link.textContent), groupLabel: normalize(group.querySelector('h2').textContent),
    })),
  }));
  function filter() {
    const terms = normalize(search.value).split(/\s+/).filter(Boolean);
    let count = 0;
    for (const { group, links } of groups) {
      let visible = false;
      for (const { link, label, groupLabel } of links) {
        const match = terms.every((term) => (groupLabel + ' ' + label).includes(term));
        link.hidden = !match;
        visible = visible || match;
        count += Number(match);
      }
      group.hidden = !visible;
    }
    empty.hidden = count > 0;
  }
  search.addEventListener('input', filter);
  filter();
})();
