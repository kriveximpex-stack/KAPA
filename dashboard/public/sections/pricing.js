/* sections/pricing.js – Product Pricing editor (#pricing-root). PRIVATE draft/publish document 'pricing'.
 * Only prices that are switched on AND public are written to the website (server-side projection); the live preview
 * below uses the same rules via StationeryPricing.render() inside /preview/products.html. */
(function () {
  'use strict';
  const { h, api, toast, publishBar, loadDoc, onTab } = window.AdminUI;
  const root = document.getElementById('pricing-root');
  if (!root) return;
  /** replaceChildren that skips null/false (conditional children). */
  const fill = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
  const MAX = 10000000;
  let state = null, products = [], raw = {}, errors = {}, stale = [], bar = null, frame = null, filter = { q: '', show: 'all' }, uid = 0, timer;

  const clone = (v) => JSON.parse(JSON.stringify(v));
  const parsePrice = (s) => {
    const t = String(s).replace(/[₹,\s]/g, '');
    if (!t) return { empty: true };
    if (!/^\d{1,8}(\.\d{1,2})?$/.test(t) || Number(t) <= 0 || Number(t) > MAX) return { error: 'Enter a price above 0 and up to 1,00,00,000, with at most 2 decimals (e.g. 1250 or 1250.50).' };
    return { value: Number(t) };
  };
  const parseMoq = (s) => {
    const t = String(s).replace(/[,\s]/g, '');
    if (!t) return { value: 1 };
    if (!/^\d{1,7}$/.test(t) || Number(t) < 1 || Number(t) > 1000000) return { error: 'MOQ must be a whole number of cartons, 1 or more.' };
    return { value: Number(t) };
  };
  const switchBtn = (label, on, onchange, extra = {}) => {
    const b = h('button', { type: 'button', class: `switch${on ? ' on' : ''}`, role: 'switch', 'aria-checked': String(!!on), 'aria-label': label, ...extra });
    b.addEventListener('click', () => { const v = b.getAttribute('aria-checked') !== 'true'; b.setAttribute('aria-checked', String(v)); b.classList.toggle('on', v); onchange(v); });
    return b;
  };

  /* ---------- Projection (mirrors dashboard/features/pricing.js projectPricing) ---------- */
  function projection(v) {
    if (!v.enabled || !v.publicVisible) return { enabled: false };
    const active = new Set(products.filter((p) => p.active !== false).map((p) => p.id));
    const items = {};
    for (const [id, it] of Object.entries(v.items)) if (it.enabled && it.publicVisible && active.has(id)) items[id] = { pricePerCtn: it.pricePerCtn, moqCtn: it.moqCtn };
    return { enabled: true, currency: 'INR', showEstimate: v.showEstimate, items };
  }
  function summary() {
    const el = document.getElementById('pricing-summary'); if (!el || !state) return;
    const p = projection(state), count = Object.keys(state.items).length;
    el.textContent = !state.enabled ? 'Pricing is OFF: the website shows no prices and product buttons say “Request quote”.'
      : !state.publicVisible ? `Prices are PRIVATE: ${count} saved price(s) are used only for your quotations. The website shows no prices.`
        : `The website will show ${Object.keys(p.items).length} price(s). Other products show “Price on request”.${state.showEstimate ? ' Customers see an estimated order value.' : ''}`;
  }

  /* ---------- Preview ---------- */
  function schedulePreview() { clearTimeout(timer); timer = setTimeout(renderPreview, 250); summary(); }
  function renderPreview(tries = 0) {
    const win = frame && frame.contentWindow;
    if (!state || !win) return;
    if (!win.StationeryPricing) { if (tries < 20) setTimeout(() => renderPreview(tries + 1), 150); return; }
    win.StationeryPricing.render(projection(state));
  }

  /* ---------- Editing ---------- */
  function setFieldError(input, errEl, msg) {
    errEl.textContent = msg || ''; errEl.hidden = !msg;
    if (msg) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
  }
  function onPriceInput(p, input, errEl, row) {
    raw[p.id] = { ...(raw[p.id] || {}), price: input.value };
    const r = parsePrice(input.value);
    setFieldError(input, errEl, r.error);
    errors[p.id] = { ...(errors[p.id] || {}), price: r.error || '' };
    if (r.empty) { delete state.items[p.id]; row.classList.add('no-price'); }
    else if (!r.error) {
      const it = state.items[p.id] || { moqCtn: parseMoq(raw[p.id].moq ?? '').value || 1, enabled: true, publicVisible: true };
      state.items[p.id] = { ...it, pricePerCtn: r.value };
      row.classList.remove('no-price');
    }
    syncToggles(p.id, row);
    schedulePreview();
  }
  function onMoqInput(p, input, errEl) {
    raw[p.id] = { ...(raw[p.id] || {}), moq: input.value };
    const r = parseMoq(input.value);
    setFieldError(input, errEl, r.error);
    errors[p.id] = { ...(errors[p.id] || {}), moq: r.error || '' };
    if (!r.error && state.items[p.id]) state.items[p.id].moqCtn = r.value;
    schedulePreview();
  }
  function syncToggles(id, row) {
    const it = state.items[id];
    row.querySelectorAll('.switch').forEach((b) => {
      const key = b.dataset.key, on = !!(it && it[key]);
      b.disabled = !it; b.setAttribute('aria-checked', String(on)); b.classList.toggle('on', on);
    });
  }
  function productRow(p) {
    const it = state.items[p.id];
    const id = `pr-${++uid}`;
    const row = h('tr', { class: it ? '' : 'no-price', dataset: { id: p.id } });
    const priceErr = h('span', { class: 'field-error', id: `${id}-perr`, hidden: true });
    const moqErr = h('span', { class: 'field-error', id: `${id}-merr`, hidden: true });
    const price = h('input', { type: 'text', inputmode: 'decimal', id: `${id}-p`, autocomplete: 'off', value: raw[p.id]?.price ?? (it ? String(it.pricePerCtn) : ''), placeholder: 'No price', 'aria-describedby': `${id}-perr`, 'aria-label': `Price per CTN for ${p.name}` });
    const moq = h('input', { type: 'text', inputmode: 'numeric', id: `${id}-m`, autocomplete: 'off', value: raw[p.id]?.moq ?? (it ? String(it.moqCtn) : '1'), 'aria-describedby': `${id}-merr`, 'aria-label': `MOQ (CTN) – minimum order in cartons for ${p.name}` });
    price.addEventListener('input', () => onPriceInput(p, price, priceErr, row));
    moq.addEventListener('input', () => onMoqInput(p, moq, moqErr));
    if (errors[p.id]?.price) setFieldError(price, priceErr, errors[p.id].price);
    if (errors[p.id]?.moq) setFieldError(moq, moqErr, errors[p.id].moq);
    const toggle = (key, label) => switchBtn(`${label}: ${p.name}`, it && it[key], (v) => { if (state.items[p.id]) { state.items[p.id][key] = v; schedulePreview(); } }, { dataset: { key }, disabled: !it });
    row.append(
      h('td', {}, h('strong', {}, p.name), h('small', { class: 'muted pricing-sku' }, [p.sku ? `SKU ${p.sku}` : '', p.active === false ? ' · hidden product' : ''].join(''))),
      h('td', {}, h('div', { class: 'pricing-money' }, h('span', { 'aria-hidden': 'true' }, '₹'), price), priceErr),
      h('td', {}, moq, moqErr),
      h('td', { class: 'pricing-toggle' }, toggle('enabled', 'Price on')),
      h('td', { class: 'pricing-toggle' }, toggle('publicVisible', 'Show on website')));
    return row;
  }
  const visible = () => products.filter((p) => {
    const term = filter.q.trim().toLowerCase();
    if (term && ![p.name, p.sku, p.id].join(' ').toLowerCase().includes(term)) return false;
    if (filter.show === 'priced') return !!state.items[p.id];
    if (filter.show === 'unpriced') return !state.items[p.id];
    return true;
  });
  function renderTable() {
    const body = document.getElementById('pricing-body'); if (!body) return;
    const list = visible();
    body.replaceChildren(...(list.length ? list.map(productRow) : [h('tr', {}, h('td', { colspan: '5', class: 'muted' }, 'No products match your search.'))]));
    const count = document.getElementById('pricing-count');
    if (count) count.textContent = `${list.length} of ${products.length} products shown · ${Object.keys(state.items).length} with a price`;
  }
  function bulk(key, value) {
    const list = visible().filter((p) => state.items[p.id]);
    if (!list.length) return toast('None of the listed products has a price yet.', true);
    list.forEach((p) => { state.items[p.id][key] = value; });
    renderTable(); schedulePreview(); toast(`Updated ${list.length} product(s). Remember to publish.`);
  }
  function bulkMoq(input) {
    const r = parseMoq(input.value);
    if (r.error || !input.value.trim()) return toast(r.error || 'Enter the MOQ to apply.', true);
    const list = visible().filter((p) => state.items[p.id]);
    if (!list.length) return toast('None of the listed products has a price yet.', true);
    if (!confirm(`Set the minimum order to ${r.value} CTN for ${list.length} listed product(s)?`)) return;
    list.forEach((p) => { state.items[p.id].moqCtn = r.value; raw[p.id] = { ...(raw[p.id] || {}), moq: String(r.value) }; errors[p.id] = { ...(errors[p.id] || {}), moq: '' }; });
    renderTable(); schedulePreview();
  }

  /** Value to save. Throws (shown by the publish bar) while any field is invalid. */
  function collect() {
    const bad = Object.entries(errors).find(([, e]) => e.price || e.moq);
    if (bad) {
      const p = products.find((x) => x.id === bad[0]);
      filter = { q: '', show: 'all' }; render();
      document.querySelector(`#pricing-body tr[data-id="${CSS.escape(bad[0])}"] [aria-invalid="true"]`)?.focus();
      throw new Error(`Please fix the highlighted value for “${p ? p.name : bad[0]}” first.`);
    }
    return clone(state);
  }
  function apply(value) { state = clone(value); raw = {}; errors = {}; stale = []; render(); }

  function render() {
    const switchRow = (key, label, help) => {
      const hid = `pricing-${key}-help`;
      return h('div', { class: 'pricing-switch-row' }, switchBtn(label, state[key], (v) => { state[key] = v; schedulePreview(); }, { 'aria-describedby': hid }),
        h('div', {}, h('strong', {}, label), h('p', { class: 'help', id: hid }, help)));
    };
    const search = h('input', { type: 'search', value: filter.q, 'aria-label': 'Search products', placeholder: 'Search by name or SKU' });
    search.addEventListener('input', () => { filter.q = search.value; renderTable(); });
    const show = h('select', { 'aria-label': 'Which products to show' }, [['all', 'All products'], ['priced', 'With a price'], ['unpriced', 'Without a price']].map(([v, t]) => h('option', { value: v, selected: filter.show === v }, t)));
    show.addEventListener('change', () => { filter.show = show.value; renderTable(); });
    const moqAll = h('input', { type: 'text', inputmode: 'numeric', 'aria-label': 'MOQ (CTN) to apply to listed products', placeholder: 'MOQ', class: 'pricing-bulk-moq' });
    frame = h('iframe', { class: 'preview-frame', title: 'Website preview with your draft prices', src: '/preview/products.html', loading: 'lazy' });
    frame.addEventListener('load', () => renderPreview());
    fill(root, 
      h('header', { class: 'panel-head' }, h('div', {}, h('h1', {}, 'Product Pricing'),
        h('p', { class: 'muted' }, 'Optional prices per carton (CTN). Prices stay private on this computer unless you choose to show them on the website.'))),
      h('div', { class: 'card' }, h('h2', {}, 'Website price settings'),
        switchRow('enabled', 'Enable pricing', 'When off, the website shows no prices and product buttons say “Request quote”. Your prices are kept.'),
        switchRow('publicVisible', 'Show prices publicly', 'Show prices on the website. When off, prices are used only for your quotations.'),
        switchRow('showEstimate', 'Show estimate', 'Show customers an estimated order value in their enquiry list (excludes taxes and delivery).'),
        h('p', { id: 'pricing-summary', class: 'pricing-summary', role: 'status' })),
      stale.length ? h('p', { class: 'banner', role: 'status' }, `${stale.length} price(s) belong to products that no longer exist (${stale.join(', ')}). They will be removed when you save or publish.`) : null,
      h('div', { class: 'card' }, h('h2', {}, 'Prices'),
        h('p', { class: 'help' }, 'Type a price per carton to add one; clear it to remove the price. “Price on” uses the price; “Show on website” lets customers see it (only when both settings above are on).'),
        h('div', { class: 'toolbar pricing-toolbar' }, search, show),
        h('div', { class: 'row pricing-bulk' },
          h('button', { type: 'button', class: 'btn sm', onclick: () => bulk('publicVisible', true) }, 'Show listed prices on website'),
          h('button', { type: 'button', class: 'btn sm', onclick: () => bulk('publicVisible', false) }, 'Hide listed prices from website'),
          h('span', { class: 'pricing-bulk-moq-wrap' }, h('span', { class: 'pricing-bulk-moq-label', 'aria-hidden': 'true' }, 'MOQ (CTN)'), moqAll, h('button', { type: 'button', class: 'btn sm', onclick: () => bulkMoq(moqAll) }, 'Set MOQ for listed'))),
        h('p', { id: 'pricing-count', class: 'help', 'aria-live': 'polite' }),
        h('div', { class: 'table-wrap' }, h('table', { class: 'list pricing-table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Product'), h('th', {}, 'Price per CTN'), h('th', {}, 'MOQ (CTN)'), h('th', {}, 'Price on'), h('th', {}, 'Show on website'))),
          h('tbody', { id: 'pricing-body' })))),
      h('div', { id: 'pricing-bar' }),
      h('div', { class: 'card' }, h('h2', {}, 'Live preview'),
        h('p', { class: 'help' }, 'Your unpublished prices on the products page. Nothing changes on the real website until you publish.'), frame));
    bar = publishBar(document.getElementById('pricing-bar'), { name: 'pricing', collect, apply, preview: () => renderPreview(), labels: { publish: 'Publish prices' } });
    renderTable(); summary();
  }

  async function load() {
    fill(root, h('p', { class: 'muted' }, 'Loading prices…'));
    try {
      const [{ doc, value }, data] = await Promise.all([loadDoc('pricing'), window.AdminData ? Promise.resolve(window.AdminData) : api('GET', '/api/data')]);
      products = (data.products || []).slice().sort((a, b) => (a.active === false) - (b.active === false) || String(a.name).localeCompare(String(b.name)));
      const ids = new Set(products.map((p) => p.id));
      state = clone(value); raw = {}; errors = {};
      stale = Object.keys(state.items || {}).filter((id) => !ids.has(id));
      stale.forEach((id) => delete state.items[id]);
      render();
      bar.refresh(doc);
    } catch (e) { fill(root, h('p', { class: 'banner', role: 'alert' }, `Could not load prices: ${e.message}`)); }
  }
  onTab('pricing', load);
})();
