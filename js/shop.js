// Product and category pages: photo gallery, filters, sorting and page numbers.
{
  const $ = id => document.getElementById(id);

  // Product photos
  const photo = $('photo'), big = $('big');
  if (photo) {
    const thumbs = [...document.querySelectorAll('.thumbs button')];
    thumbs.forEach(b => b.addEventListener('click', () => {
      photo.src = b.dataset.src;
      photo.alt = b.dataset.alt;
      thumbs.forEach(t => t.toggleAttribute('aria-current', t === b));
    }));
    $('zoom').addEventListener('click', () => {
      const img = big.querySelector('img');
      img.src = photo.src;
      img.alt = photo.alt;
      big.showModal();
    });
    big.addEventListener('click', e => { if (e.target.tagName !== 'IMG') big.close(); });
  }

  // Category list
  const grid = $('grid');
  if (grid) {
    const cards = [...grid.children], form = $('filters'), sort = $('sort'), pages = $('pages');
    const perPage = Number(document.querySelector('.shop').dataset.perPage) || 24;
    const key = 'shop:' + location.pathname;
    const price = c => Number(c.dataset.price);
    const checked = () => [...form.querySelectorAll('[name=brand]:checked')].map(i => i.value);
    let page = 1;

    // Filters are remembered for this visit, so Back from a product returns to the same list
    try {
      const s = JSON.parse(sessionStorage.getItem(key));
      if (s) {
        form.querySelectorAll('[name=brand]').forEach(i => { i.checked = s.brands.includes(i.value); });
        $('min').value = s.min; $('max').value = s.max; sort.value = s.sort; page = s.page;
        if ($('stock')) $('stock').checked = s.stock;
      }
    } catch (e) { /* storage blocked */ }

    // Links from brand pages open the list already filtered, e.g. /shop/keyboards/?brand=hp
    const linked = new URLSearchParams(location.search).get('brand');
    const box = linked && [...form.querySelectorAll('[name=brand]')].find(i => i.value === linked);
    if (box) {
      form.reset();
      sort.value = '';
      page = 1;
      box.checked = true;
      history.replaceState(null, '', location.pathname);
    }

    const draw = () => {
      const brands = checked(), min = Number($('min').value) || 0, max = Number($('max').value) || Infinity;
      const stock = !!($('stock') && $('stock').checked);
      const hits = cards.filter(c => (!brands.length || brands.includes(c.dataset.brand)) &&
        price(c) >= min && price(c) <= max && (!stock || c.dataset.stock === 'in_stock'));
      if (sort.value) hits.sort((a, b) => sort.value === 'low' ? price(a) - price(b) : price(b) - price(a));
      const total = Math.max(1, Math.ceil(hits.length / perPage));
      page = Math.min(page, total);
      const show = hits.slice((page - 1) * perPage, page * perPage);
      cards.forEach(c => { c.hidden = true; });
      show.forEach(c => { c.hidden = false; });
      grid.append(...hits);
      $('count').textContent = hits.length + (hits.length === 1 ? ' product' : ' products');
      const active = brands.length + (min > 0) + (max < Infinity) + stock;
      $('show-filters').textContent = active ? 'Filter (' + active + ')' : 'Filter';
      $('none').hidden = hits.length > 0;
      pages.replaceChildren(...(total > 1 ? Array.from({ length: total }, (_, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = i + 1;
        b.setAttribute('aria-label', 'Page ' + (i + 1));
        if (i + 1 === page) b.setAttribute('aria-current', 'page');
        b.addEventListener('click', () => { page = i + 1; draw(); document.querySelector('.tools').scrollIntoView(); });
        return b;
      }) : []));
      try {
        sessionStorage.setItem(key, JSON.stringify({ brands, min: $('min').value, max: $('max').value, stock, sort: sort.value, page }));
      } catch (e) { /* storage blocked */ }
    };
    const restart = () => { page = 1; draw(); };
    form.addEventListener('input', restart);
    form.addEventListener('submit', e => e.preventDefault());
    form.addEventListener('reset', () => setTimeout(restart));
    sort.addEventListener('change', () => {
      if (!sort.value) grid.append(...cards);
      restart();
    });
    $('show-filters').addEventListener('click', e => {
      e.currentTarget.setAttribute('aria-expanded', form.classList.toggle('open'));
    });
    draw();
  }
}
