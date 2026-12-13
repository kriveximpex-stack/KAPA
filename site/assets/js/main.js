/* Front-end for the static site. Content comes from /data/*.json, which the local dashboard edits. */
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const getJSON = (name) => fetch(`data/${name}.json`, { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error(name); return r.json(); });

  let SITE = {}, CATS = [], PRODUCTS = [];
  const ENQ_KEY = 'enquiryList';
  const loadEnq = () => { try { return JSON.parse(localStorage.getItem(ENQ_KEY)) || []; } catch { return []; } };
  const saveEnq = (l) => { localStorage.setItem(ENQ_KEY, JSON.stringify(l)); renderEnquiry(); };

  // Extension points for feature scripts (pricing.js, reels.js, site-settings.js).
  const emit = (name, detail) => document.dispatchEvent(new CustomEvent(`stationery:${name}`, { detail }));
  window.Stationery = {
    esc, toast: (m) => toast(m),
    get site() { return SITE; }, get categories() { return CATS; }, get products() { return PRODUCTS; },
    loadEnquiry: () => loadEnq(), saveEnquiry: (l) => saveEnq(l), getJSON,
    ready: false,
  };

  // Dialog helpers: background scroll lock while the drawer/product pop-up is open, and a visibility test that also
  // works for position:fixed elements (offsetParent is null for those).
  let productOpener = null;
  const lockScroll = (on) => document.documentElement.classList.toggle('scroll-locked', on);
  const isShown = (el) => !!el && document.contains(el) && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';

  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2200);
  }

  /* ---------- Site-wide bindings ---------- */
  function bindSite() {
    const s = { ...SITE, gstinLabel: SITE.gstin ? `GSTIN: ${SITE.gstin}` : '' };
    $$('[data-bind]').forEach((el) => { const v = s[el.dataset.bind]; if (v !== undefined) el.textContent = v; });
    $$('[data-bind-href="mailto"]').forEach((a) => (a.href = `mailto:${s.email || ''}`));
    $$('[data-bind-href="tel"]').forEach((a) => (a.href = `tel:${String(s.phone || '').replace(/\s/g, '')}`));
    const wa = $('#wa-direct');
    if (wa) wa.href = `https://wa.me/${s.whatsapp}?text=${encodeURIComponent(`Hello ${s.companyName}, I'd like to know more about your products.`)}`;
    $('#year').textContent = new Date().getFullYear();
    if (document.body.dataset.page === 'home' && s.companyName) document.title = `${s.companyName} | ${s.tagline || 'Wholesale Stationery'}`;
    else if (s.companyName) document.title = `Products | ${s.companyName}`;
  }

  /* ---------- Carousel ---------- */
  function renderCarousel(slides) {
    const wrap = $('#slides'); if (!wrap) return;
    slides = slides.filter((s) => s.active !== false);
    if (!slides.length) { $('#carousel').style.display = 'none'; return; }
    wrap.innerHTML = slides.map((s, i) => `
      <div class="slide${i === 0 ? ' active' : ''}" style="background-image:url('${esc(s.image)}')">
        <div class="slide-overlay"></div>
        <div class="container slide-content">
          <h1>${esc(s.title)}</h1>
          ${s.subtitle ? `<p>${esc(s.subtitle)}</p>` : ''}
          ${s.ctaText ? `<a class="btn" href="${esc(s.ctaLink || '#')}">${esc(s.ctaText)}</a>` : ''}
        </div>
      </div>`).join('');
    const dots = $('#dots');
    dots.innerHTML = slides.map((_, i) => `<button aria-label="Slide ${i + 1}" class="${i === 0 ? 'active' : ''}"></button>`).join('');
    let cur = 0, timer;
    const go = (n) => {
      const all = $$('.slide', wrap), ds = $$('button', dots);
      cur = (n + all.length) % all.length;
      all.forEach((el, i) => el.classList.toggle('active', i === cur));
      ds.forEach((el, i) => el.classList.toggle('active', i === cur));
    };
    // No automatic sliding for visitors who ask their device to reduce motion (arrows and dots still work).
    const auto = () => { clearInterval(timer); if (slides.length > 1 && !matchMedia('(prefers-reduced-motion: reduce)').matches) timer = setInterval(() => go(cur + 1), 6000); };
    $$('button', dots).forEach((b, i) => b.addEventListener('click', () => { go(i); auto(); }));
    $('.hero-arrow.prev').onclick = () => { go(cur - 1); auto(); };
    $('.hero-arrow.next').onclick = () => { go(cur + 1); auto(); };
    if (slides.length < 2) $$('.hero-arrow, #dots').forEach((el) => (el.style.display = 'none'));
    auto();
  }

  /* ---------- Products ---------- */
  const catName = (id) => (CATS.find((c) => c.id === id) || {}).name || '';
  const productCard = (p) => `
    <article class="card product" data-id="${esc(p.id)}">
      <div class="thumb"><img src="${esc(p.image)}" alt="${esc(p.name)}" loading="lazy"></div>
      <div class="card-body">
        <span class="tag">${esc(catName(p.category))}</span>
        <h3>${esc(p.name)}</h3>
        <p class="meta">${p.sku ? `SKU ${esc(p.sku)}` : ''}${p.moq ? ` · MOQ ${esc(p.moq)}` : ''}</p>
        <div class="price-slot" data-price-slot="${esc(p.id)}"></div>
        <div class="card-actions">
          <button class="btn btn-sm btn-outline" data-view="${esc(p.id)}">Details</button>
          <button class="btn btn-sm" data-add="${esc(p.id)}">+ Enquiry</button>
        </div>
      </div>
    </article>`;

  function openProduct(id) {
    const p = PRODUCTS.find((x) => x.id === id); if (!p) return;
    const specs = String(p.specs || '').split('\n').filter(Boolean)
      .map((l) => { const [k, ...v] = l.split(':'); return v.length ? `<tr><th>${esc(k)}</th><td>${esc(v.join(':'))}</td></tr>` : `<tr><td colspan="2">${esc(l)}</td></tr>`; }).join('');
    $('#product-modal-body').innerHTML = `
      <button class="icon-btn modal-close" aria-label="Close">✕</button>
      <div class="pm-grid">
        <img src="${esc(p.image)}" alt="${esc(p.name)}">
        <div>
          <span class="tag">${esc(catName(p.category))}</span>
          <h2 id="product-modal-title">${esc(p.name)}</h2>
          <p>${esc(p.description)}</p>
          <table class="specs">
            ${p.sku ? `<tr><th>SKU</th><td>${esc(p.sku)}</td></tr>` : ''}
            ${p.moq ? `<tr><th>MOQ</th><td>${esc(p.moq)}</td></tr>` : ''}
            ${p.packSize ? `<tr><th>Packing</th><td>${esc(p.packSize)}</td></tr>` : ''}
            ${p.origin ? `<tr><th>Origin</th><td>${esc(p.origin)}</td></tr>` : ''}
            ${specs}
          </table>
          <div class="price-slot price-slot-lg" data-price-slot="${esc(p.id)}"></div>
          <button class="btn" data-add="${esc(p.id)}">+ Add to enquiry list</button>
        </div>
      </div>`;
    const modal = $('#product-modal');
    if (!modal.classList.contains('open')) productOpener = document.activeElement;
    modal.classList.add('open'); modal.setAttribute('aria-hidden', 'false');
    lockScroll(true);
    emit('rendered', { root: $('#product-modal-body'), kind: 'modal' });
    $('.modal-close', modal).focus();
  }
  function closeProduct() {
    const modal = $('#product-modal'); if (!modal.classList.contains('open')) return;
    modal.classList.remove('open'); modal.setAttribute('aria-hidden', 'true');
    if (!$('#enquiry-drawer')?.classList.contains('open')) lockScroll(false);
    if (productOpener && isShown(productOpener)) productOpener.focus({ preventScroll: true });
  }

  function renderHome() {
    const cg = $('#category-grid');
    if (cg) cg.innerHTML = CATS.map((c) => `
      <a class="card cat" href="products.html?cat=${encodeURIComponent(c.id)}">
        <div class="thumb"><img src="${esc(c.image)}" alt="${esc(c.name)}" loading="lazy"></div>
        <div class="card-body"><h3>${esc(c.name)}</h3><p class="muted">${esc(c.description)}</p></div>
      </a>`).join('');
    const fg = $('#featured-grid');
    if (fg) {
      const f = PRODUCTS.filter((p) => p.featured);
      fg.innerHTML = (f.length ? f : PRODUCTS).slice(0, 8).map(productCard).join('');
      emit('rendered', { root: fg, kind: 'grid' });
    }
    const hl = $('#highlights');
    if (hl) hl.innerHTML = (SITE.highlights || []).map((h) => `<div class="hl"><h3>${esc(h.title)}</h3><p>${esc(h.text)}</p></div>`).join('');
  }

  function renderCatalogue() {
    const params = new URLSearchParams(location.search);
    let cat = params.get('cat') || 'all';
    let q = params.get('q') || '';
    const search = $('#search'); search.value = q;
    const chips = $('#chips');
    const draw = () => {
      chips.innerHTML = [{ id: 'all', name: 'All' }, ...CATS].map((c) => `<button class="chip${c.id === cat ? ' active' : ''}" data-cat="${esc(c.id)}">${esc(c.name)}</button>`).join('');
      const term = q.trim().toLowerCase();
      const list = PRODUCTS.filter((p) => (cat === 'all' || p.category === cat) &&
        (!term || [p.name, p.sku, p.description, p.specs].join(' ').toLowerCase().includes(term)));
      $('#product-grid').innerHTML = list.length ? list.map(productCard).join('') : '<p class="empty">No products match your search.</p>';
      emit('rendered', { root: $('#product-grid'), kind: 'grid' });
      $('#result-count').textContent = `${list.length} product${list.length === 1 ? '' : 's'}`;
      const u = new URL(location); cat === 'all' ? u.searchParams.delete('cat') : u.searchParams.set('cat', cat);
      q ? u.searchParams.set('q', q) : u.searchParams.delete('q'); history.replaceState(null, '', u);
    };
    chips.addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (b) { cat = b.dataset.cat; draw(); } });
    search.addEventListener('input', () => { q = search.value; draw(); });
    draw();
  }

  /* ---------- Enquiry list ---------- */
  // Quantities are whole cartons (CTN), 1 – 1,000,000. Older saved lists stored free text ('5 cartons') → migrate to 5 (or 1).
  const QTY_MAX = 1000000;
  const toQty = (v) => { const m = String(v ?? '').replace(/,/g, '').match(/\d+/); const n = m ? Number(m[0]) : 1; return Math.min(QTY_MAX, Math.max(1, n || 1)); };
  function renderEnquiry() {
    let list = loadEnq();
    if (list.some((it) => it.qty !== toQty(it.qty))) { list = list.map((it) => ({ ...it, qty: toQty(it.qty) })); localStorage.setItem(ENQ_KEY, JSON.stringify(list)); }
    $('#enquiry-count').textContent = list.length;
    const box = $('#enquiry-items');
    box.innerHTML = list.length ? list.map((it, i) => `
      <div class="enq-row">
        <div class="enq-info"><strong>${esc(it.name)}</strong><small>${esc(it.sku || '')}${it.moq ? ` · MOQ ${esc(it.moq)}` : ''}</small></div>
        <div class="qty-stepper" role="group" aria-label="Quantity of ${esc(it.name)}">
          <button type="button" class="qty-btn" data-step="-1" data-i="${i}" aria-label="Decrease quantity of ${esc(it.name)}">−</button>
          <input type="text" inputmode="numeric" pattern="[0-9]*" maxlength="7" autocomplete="off" value="${esc(it.qty)}" data-qty="${i}" aria-label="Quantity of ${esc(it.name)} in cartons (CTN)">
          <span class="qty-unit" aria-hidden="true">CTN</span>
          <button type="button" class="qty-btn" data-step="1" data-i="${i}" aria-label="Increase quantity of ${esc(it.name)}">+</button>
        </div>
        <button type="button" class="icon-btn enq-remove" data-remove="${i}" aria-label="Remove ${esc(it.name)} from enquiry">✕</button>
      </div>`).join('') : '<p class="empty">Your list is empty. Add products from the catalogue.</p>';
    emit('enquiry', { list });
  }

  function addEnq(id) {
    const p = PRODUCTS.find((x) => x.id === id); if (!p) return;
    const list = loadEnq();
    if (list.some((x) => x.id === id)) return toast('Already in your enquiry list');
    list.push({ id: p.id, name: p.name, sku: p.sku, moq: p.moq, qty: 1 });
    saveEnq(list); toast('Added to enquiry list');
  }

  function enquiryText() {
    const list = loadEnq();
    const F = window.StationeryEnquiryForm;
    if (!list.length) { toast('Add at least one product first'); return null; }
    if (F && F.container) {
      const { errors } = F.validate(F.container, F.config, { only: ['name'] });
      if (errors.length) { toast('Please enter your name'); F.container.querySelector('[data-field-id="name"]:is(input,textarea)')?.focus(); return null; }
    }
    const lines = [`Hello ${SITE.companyName}, I would like a quotation for:`, ''];
    list.forEach((it, i) => lines.push(`${i + 1}. ${it.name}${it.sku ? ` (${it.sku})` : ''} – Qty: ${toQty(it.qty)} CTN`));
    lines.push('');
    (F && F.container ? F.entries(F.container, F.config) : []).forEach((e) => lines.push(`${e.label}: ${e.value}`));
    return lines.join('\n');
  }

  let closeDrawer = () => {};
  function wireEnquiry() {
    const drawer = $('#enquiry-drawer'), items = $('#enquiry-items'), live = $('#enquiry-qty-live');
    let opener = null;
    const focusables = () => $$('a[href], button:not([disabled]), input:not([disabled]):not([tabindex="-1"]), select, textarea, [tabindex="0"]', drawer).filter((x) => x.offsetParent !== null);
    const open = () => { opener = document.activeElement; drawer.classList.add('open'); drawer.setAttribute('aria-hidden', 'false'); document.body.classList.remove('nav-open'); lockScroll(true); setTimeout(() => $('[data-close-enquiry]', drawer)?.focus(), 30); };
    const close = () => { if (!drawer.classList.contains('open')) return; drawer.classList.remove('open'); drawer.setAttribute('aria-hidden', 'true'); lockScroll(false); (isShown(opener) ? opener : $('.menu-btn'))?.focus(); };
    closeDrawer = close;
    $$('[data-open-enquiry]').forEach((b) => b.addEventListener('click', open));
    $$('[data-close-enquiry]').forEach((b) => b.addEventListener('click', close));
    drawer.addEventListener('click', (e) => { if (e.target === drawer) close(); });
    drawer.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { close(); return; }
      if (e.key !== 'Tab') return;
      const f = focusables(); if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    });
    // Updates one quantity without re-rendering the list (keeps keyboard focus where it is).
    const setQty = (i, n, input) => {
      const l = loadEnq(); if (!l[i]) return;
      l[i].qty = toQty(n); localStorage.setItem(ENQ_KEY, JSON.stringify(l));
      if (input) input.value = l[i].qty;
      live.textContent = `${l[i].name}: ${l[i].qty} CTN`;
      emit('enquiry', { list: l });
    };
    // Typed key by key, "2.5" would otherwise become 25 (the dot is stripped, then "5" is appended).
    // A typed decimal separator is refused, and digits typed after it are ignored until the box is edited or left.
    items.addEventListener('beforeinput', (e) => {
      const el = e.target; if (el.dataset?.qty === undefined) return;
      if (e.inputType.startsWith('delete')) { delete el.dataset.decimal; return; }
      if (e.inputType !== 'insertText' || !e.data) return;
      // Single keystrokes only ('.' is the decimal point; ',' is a thousands separator and stripped by the input handler).
      if (e.data === '.') { e.preventDefault(); el.dataset.decimal = '1'; live.textContent = 'Only whole cartons (CTN) can be ordered.'; toast('Only whole cartons (CTN) can be ordered'); return; }
      if (el.dataset.decimal && /^\d+$/.test(e.data) && el.selectionStart === el.value.length) e.preventDefault();
    });
    items.addEventListener('input', (e) => {
      const i = e.target.dataset.qty; if (i === undefined) return;
      // Whole cartons only: a decimal part is dropped ("2.5" → 2, not 25); minus signs and letters are ignored.
      const digits = e.target.value.replace(/\.\d*$/, '').replace(/\D/g, '').slice(0, 7);
      if (digits !== e.target.value) e.target.value = digits;
      if (digits && Number(digits) >= 1) setQty(i, Math.min(QTY_MAX, Number(digits)));
    });
    // Leaving the box with no number in it keeps the last saved quantity instead of silently resetting it to 1.
    items.addEventListener('focusout', (e) => { const i = e.target.dataset.qty; if (i !== undefined) delete e.target.dataset.decimal; if (i !== undefined) setQty(i, /\d/.test(e.target.value) ? e.target.value : loadEnq()[i]?.qty, e.target); });
    items.addEventListener('click', (e) => {
      const step = e.target.closest('[data-step]');
      if (step) { const input = $(`[data-qty="${step.dataset.i}"]`, items); setQty(step.dataset.i, toQty(input.value) + Number(step.dataset.step), input); return; }
      const i = e.target.closest('[data-remove]')?.dataset.remove; if (i === undefined) return;
      const l = loadEnq(); const [gone] = l.splice(i, 1); saveEnq(l);
      live.textContent = `${gone ? gone.name : 'Product'} removed from your enquiry.`;
      ($$('[data-remove]', items)[Math.min(Number(i), l.length - 1)] || $('[data-close-enquiry]', drawer)).focus();
    });
    $('#send-wa').addEventListener('click', () => { const t = enquiryText(); if (t) window.open(`https://wa.me/${SITE.whatsapp}?text=${encodeURIComponent(t)}`, '_blank'); });
    $('#send-mail').addEventListener('click', () => { const t = enquiryText(); if (t) location.href = `mailto:${SITE.email}?subject=${encodeURIComponent('Quotation request')}&body=${encodeURIComponent(t)}`; });
    renderEnquiry();
    window.StationeryEnquiry?.connect({ getItems: loadEnq });
  }

  /* ---------- Global clicks ---------- */
  document.addEventListener('click', (e) => {
    const add = e.target.closest('[data-add]'); if (add) { e.preventDefault(); return addEnq(add.dataset.add); }
    const view = e.target.closest('[data-view]'); if (view) return openProduct(view.dataset.view);
    const card = e.target.closest('.card.product'); if (card && !e.target.closest('button')) return openProduct(card.dataset.id);
    const modal = $('#product-modal');
    if (e.target === modal || e.target.closest('.modal-close')) closeProduct();
    if (e.target.closest('.links a')) document.body.classList.remove('nav-open');
  });
  document.addEventListener('keydown', (e) => {
    const modal = $('#product-modal');
    if (e.key === 'Escape') { if (modal.classList.contains('open')) closeProduct(); else closeDrawer(); return; }
    if (e.key !== 'Tab' || !modal.classList.contains('open')) return;
    // Keep keyboard focus inside the product pop-up while it is open.
    const f = $$('a[href], button:not([disabled]), input:not([disabled]), select, textarea', modal).filter(isShown); if (!f.length) return;
    if (!modal.contains(document.activeElement)) { e.preventDefault(); f[0].focus(); }
    else if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
    else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
  });

  /* ---------- Boot ---------- */
  Promise.all([getJSON('site'), getJSON('categories'), getJSON('products'), getJSON('carousel')])
    .then(([site, cats, products, slides]) => {
      SITE = site; CATS = cats; PRODUCTS = products.filter((p) => p.active !== false);
      bindSite(); wireEnquiry();
      if (document.body.dataset.page === 'home') { renderCarousel(slides); renderHome(); }
      if (document.body.dataset.page === 'products') renderCatalogue();
      window.Stationery.ready = true;
      emit('ready', { site: SITE, categories: CATS, products: PRODUCTS });
    })
    .catch((err) => {
      console.error(err);
      document.querySelector('main').insertAdjacentHTML('afterbegin',
        '<div class="container"><p class="empty">Could not load content. If you opened this file directly, run it through a web server (e.g. the dashboard preview).</p></div>');
    });
})();
