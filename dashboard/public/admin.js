/* Local dashboard UI. Talks to server.js; every save writes JSON into ../site/data */
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  const img = (p) => (p ? (/^https?:/.test(p) ? p : `/preview/${p}`) : '');

  let DB = { site: {}, categories: [], products: [], carousel: [] };

  /* ---------- API ---------- */
  async function api(method, url, body) {
    const r = await window.adminFetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
    return data;
  }
  async function save(coll, msg = 'Saved') {
    try { await api('PUT', `/api/data/${coll}`, DB[coll]); toast(msg); refreshPending(); }
    catch (e) { toast(`Save failed: ${e.message}`, true); }
  }
  function toast(msg, err) {
    const t = $('#toast'); t.textContent = msg; t.className = `toast show${err ? ' err' : ''}`;
    clearTimeout(toast._t); toast._t = setTimeout(() => (t.className = 'toast'), 2600);
  }

  /* ---------- Schemas ---------- */
  const catOptions = () => DB.categories.map((c) => ({ value: c.id, label: c.name }));
  const SCHEMAS = {
    products: {
      label: 'product', prefix: 'p',
      fields: () => [
        { key: 'name', label: 'Product name', required: true, full: true },
        { key: 'sku', label: 'SKU / item code' },
        { key: 'category', label: 'Category', type: 'select', options: catOptions(), required: true },
        { key: 'image', label: 'Product image (square works best)', type: 'image', full: true },
        { key: 'description', label: 'Short description', type: 'textarea', full: true },
        { key: 'moq', label: 'Minimum order quantity (MOQ)', placeholder: 'e.g. 500 pcs' },
        { key: 'packSize', label: 'Packing', placeholder: 'e.g. 12 pcs/box, 60 boxes/carton' },
        { key: 'origin', label: 'Country of origin' },
        { key: 'specs', label: 'Specifications (one per line, "Label: value")', type: 'textarea', full: true, placeholder: 'Size: A5\nPaper: 70 GSM' },
        { key: 'featured', label: 'Show in "Featured products" on homepage', type: 'checkbox' },
        { key: 'active', label: 'Visible on website', type: 'checkbox', default: true },
      ],
    },
    categories: {
      label: 'category', prefix: '',
      fields: (item) => [
        { key: 'name', label: 'Category name', required: true, full: true },
        { key: 'id', label: 'URL key (auto, cannot change later)', readonly: !!item.id, placeholder: 'generated from name' },
        { key: 'description', label: 'Short description', full: true },
        { key: 'image', label: 'Category image (4:3)', type: 'image', full: true },
      ],
    },
    carousel: {
      label: 'slide', prefix: 's',
      fields: () => [
        { key: 'title', label: 'Headline', required: true, full: true },
        { key: 'subtitle', label: 'Sub-text', type: 'textarea', full: true },
        { key: 'image', label: 'Background image (about 1600 × 700 px)', type: 'image', full: true, required: true },
        { key: 'ctaText', label: 'Button text', placeholder: 'e.g. Browse products' },
        { key: 'ctaLink', label: 'Button link', placeholder: 'products.html?cat=writing  or  #contact' },
        { key: 'active', label: 'Show this slide', type: 'checkbox', default: true },
      ],
    },
  };

  /* ---------- Form building ---------- */
  function fieldHTML(f, value) {
    const v = value ?? f.default ?? '';
    const cls = `field${f.full ? ' full' : ''}`;
    const req = f.required ? ' required' : '';
    const label = `${esc(f.label)}${f.required ? ' *' : ''}`;
    switch (f.type) {
      case 'textarea':
        return `<label class="${cls}">${label}<textarea name="${f.key}" rows="3" placeholder="${esc(f.placeholder || '')}"${req}>${esc(v)}</textarea></label>`;
      case 'select':
        return `<label class="${cls}">${label}<select name="${f.key}"${req}><option value="">— Select —</option>${f.options.map((o) => `<option value="${esc(o.value)}"${o.value === v ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>`;
      case 'checkbox':
        return `<label class="${cls} check"><input type="checkbox" name="${f.key}"${v === true || v === '' && f.default ? ' checked' : ''}> ${label}</label>`;
      case 'image':
        return `<div class="${cls} image-field" role="group" aria-labelledby="img-label-${f.key}"><span id="img-label-${f.key}">${label}</span>
          <div class="image-row">
            <img class="preview" src="${esc(img(v))}" alt=""${v ? '' : ' hidden'}>
            <div class="image-inputs">
              <input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" data-upload="${f.key}" aria-label="${esc(f.label)} – upload a file">
              <input name="${f.key}" value="${esc(v)}" placeholder="or paste an image path / URL" aria-label="${esc(f.label)} – image path or URL"${req}>
              <small class="muted">Tip: keep images under ~300 KB (compress at squoosh.app) for a fast site.</small>
            </div>
          </div></div>`;
      default:
        return `<label class="${cls}">${label}<input name="${f.key}" value="${esc(v)}" placeholder="${esc(f.placeholder || '')}"${f.readonly ? ' readonly' : ''}${req}></label>`;
    }
  }

  function wireImageUploads(root) {
    $$('[data-upload]', root).forEach((input) => input.addEventListener('change', async () => {
      const file = input.files[0]; if (!file) return;
      if (file.size > 8 * 1024 * 1024) return toast('Image is larger than 8 MB – please compress it first', true);
      const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
      try {
        toast('Uploading…');
        const { path } = await api('POST', '/api/upload', { filename: file.name, dataUrl });
        const wrap = input.closest('.image-field');
        $(`[name="${input.dataset.upload}"]`, wrap).value = path;
        const pv = $('.preview', wrap); pv.src = img(path); pv.hidden = false;
        toast(file.size > 400 * 1024 ? 'Uploaded (consider compressing large images)' : 'Image uploaded');
      } catch (e) { toast(e.message, true); }
    }));
    $$('.image-field input[name]', root).forEach((i) => i.addEventListener('change', () => {
      const pv = $('.preview', i.closest('.image-field')); pv.src = img(i.value); pv.hidden = !i.value;
    }));
  }

  function readForm(form, fields) {
    const out = {};
    fields.forEach((f) => {
      const el = form.elements[f.key]; if (!el) return;
      out[f.key] = f.type === 'checkbox' ? el.checked : el.value.trim();
    });
    return out;
  }

  /* ---------- Editor modal ---------- */
  let editing = null; // { coll, index }
  let editorOpener = null; // focus returns here when the editor closes
  function openEditor(coll, index) {
    const s = SCHEMAS[coll];
    const item = index == null ? {} : DB[coll][index];
    editing = { coll, index };
    if (coll === 'products' && !DB.categories.length) return toast('Create a category first', true);
    $('#editor-title').textContent = `${index == null ? 'Add' : 'Edit'} ${s.label}`;
    $('#editor-fields').innerHTML = s.fields(item).map((f) => fieldHTML(f, item[f.key])).join('');
    wireImageUploads($('#editor-fields'));
    if ($('#editor').hidden) editorOpener = document.activeElement;
    $('#editor').hidden = false;
    setTimeout(() => $('#editor-fields input:not([type=file]):not([readonly])')?.focus(), 30);
  }
  const closeEditor = () => {
    if ($('#editor').hidden) return;
    $('#editor').hidden = true; editing = null;
    if (editorOpener && editorOpener.isConnected) editorOpener.focus();
  };
  $$('[data-close]').forEach((b) => b.addEventListener('click', closeEditor));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#editor').hidden) closeEditor(); });

  $('#editor-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const { coll, index } = editing; const s = SCHEMAS[coll];
    const fields = s.fields(index == null ? {} : DB[coll][index]);
    const data = readForm(e.target, fields);
    const list = DB[coll];
    if (index == null) {
      if (coll === 'categories') {
        data.id = slug(data.id || data.name);
        if (!data.id) return toast('Please enter a valid name', true);
        if (list.some((c) => c.id === data.id)) return toast('A category with this URL key already exists', true);
      } else {
        data.id = `${s.prefix}-${slug(data.name || data.title)}-${Date.now().toString(36).slice(-4)}`;
      }
      list.push(data);
    } else {
      list[index] = { ...list[index], ...data, id: list[index].id };
    }
    closeEditor();
    render();
    await save(coll, `${s.label[0].toUpperCase() + s.label.slice(1)} saved`);
  });

  /* ---------- Tables ---------- */
  const onOff = (coll, i, key, v, title) => `<button class="switch${v ? ' on' : ''}" title="${title}" data-toggle="${coll}|${i}|${key}"></button>`;
  const actions = (coll, i, extra = '') => `<td class="actions">${extra}<button class="btn sm" data-edit="${coll}|${i}">Edit</button><button class="btn sm danger" data-del="${coll}|${i}">Delete</button></td>`;

  function renderProducts() {
    const q = $('#product-search').value.trim().toLowerCase();
    const cf = $('#product-cat-filter').value;
    const catName = (id) => (DB.categories.find((c) => c.id === id) || {}).name || '<span class="warn">Missing category</span>';
    const rows = DB.products.map((p, i) => ({ p, i }))
      .filter(({ p }) => (!cf || p.category === cf) && (!q || [p.name, p.sku, p.description].join(' ').toLowerCase().includes(q)));
    $('#products-table').innerHTML = `<thead><tr><th></th><th>Product</th><th>Category</th><th>MOQ</th><th>Featured</th><th>Visible</th><th></th></tr></thead><tbody>${
      rows.length ? rows.map(({ p, i }) => `<tr class="${p.active === false ? 'dim' : ''}">
        <td><img class="thumb" src="${esc(img(p.image))}" alt=""></td>
        <td><strong>${esc(p.name)}</strong><br><small class="muted">${esc(p.sku || '—')}</small></td>
        <td>${p.category && DB.categories.find((c) => c.id === p.category) ? esc(catName(p.category)) : catName(p.category)}</td>
        <td>${esc(p.moq || '—')}</td>
        <td>${onOff('products', i, 'featured', p.featured, 'Featured on homepage')}</td>
        <td>${onOff('products', i, 'active', p.active !== false, 'Visible on website')}</td>
        ${actions('products', i, `<button class="btn sm" data-dup="${i}" title="Duplicate">Copy</button>`)}
      </tr>`).join('') : '<tr><td colspan="7" class="empty">No products found.</td></tr>'}</tbody>`;
  }

  function renderCategories() {
    $('#categories-table').innerHTML = `<thead><tr><th></th><th>Category</th><th>URL key</th><th>Products</th><th>Order</th><th></th></tr></thead><tbody>${
      DB.categories.length ? DB.categories.map((c, i) => `<tr>
        <td><img class="thumb" src="${esc(img(c.image))}" alt=""></td>
        <td><strong>${esc(c.name)}</strong><br><small class="muted">${esc(c.description)}</small></td>
        <td><code>${esc(c.id)}</code></td>
        <td>${DB.products.filter((p) => p.category === c.id).length}</td>
        <td class="order"><button class="btn sm" data-move="categories|${i}|-1"${i === 0 ? ' disabled' : ''}>↑</button><button class="btn sm" data-move="categories|${i}|1"${i === DB.categories.length - 1 ? ' disabled' : ''}>↓</button></td>
        ${actions('categories', i)}
      </tr>`).join('') : '<tr><td colspan="6" class="empty">No categories yet.</td></tr>'}</tbody>`;
  }

  function renderCarousel() {
    $('#carousel-table').innerHTML = `<thead><tr><th></th><th>Slide</th><th>Button</th><th>Visible</th><th>Order</th><th></th></tr></thead><tbody>${
      DB.carousel.length ? DB.carousel.map((s, i) => `<tr class="${s.active === false ? 'dim' : ''}">
        <td><img class="thumb wide" src="${esc(img(s.image))}" alt=""></td>
        <td><strong>${esc(s.title)}</strong><br><small class="muted">${esc(s.subtitle)}</small></td>
        <td>${s.ctaText ? `${esc(s.ctaText)}<br><small class="muted">${esc(s.ctaLink)}</small>` : '—'}</td>
        <td>${onOff('carousel', i, 'active', s.active !== false, 'Show slide')}</td>
        <td class="order"><button class="btn sm" data-move="carousel|${i}|-1"${i === 0 ? ' disabled' : ''}>↑</button><button class="btn sm" data-move="carousel|${i}|1"${i === DB.carousel.length - 1 ? ' disabled' : ''}>↓</button></td>
        ${actions('carousel', i)}
      </tr>`).join('') : '<tr><td colspan="6" class="empty">No slides yet.</td></tr>'}</tbody>`;
  }

  function renderCatFilter() {
    const sel = $('#product-cat-filter'); const cur = sel.value;
    sel.innerHTML = '<option value="">All categories</option>' + DB.categories.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
    sel.value = cur;
  }

  function render() { renderCatFilter(); renderProducts(); renderCategories(); renderCarousel(); }

  $('#product-search').addEventListener('input', renderProducts);
  $('#product-cat-filter').addEventListener('change', renderProducts);
  $$('[data-new]').forEach((b) => b.addEventListener('click', () => openEditor(b.dataset.new, null)));

  document.addEventListener('click', async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.edit) { const [c, i] = t.dataset.edit.split('|'); return openEditor(c, +i); }
    if (t.dataset.toggle) {
      const [c, i, k] = t.dataset.toggle.split('|'); const item = DB[c][+i];
      item[k] = k === 'active' ? item[k] === false : !item[k];
      render(); return save(c);
    }
    if (t.dataset.move) {
      const [c, i, d] = t.dataset.move.split('|'); const a = DB[c], from = +i, to = from + +d;
      [a[from], a[to]] = [a[to], a[from]]; render(); return save(c, 'Order updated');
    }
    if (t.dataset.dup) {
      const src = DB.products[+t.dataset.dup];
      DB.products.splice(+t.dataset.dup + 1, 0, { ...src, id: `p-${slug(src.name)}-${Date.now().toString(36).slice(-4)}`, name: `${src.name} (copy)`, active: false });
      render(); await save('products', 'Duplicated (hidden until you enable it)');
      return openEditor('products', +t.dataset.dup + 1);
    }
    if (t.dataset.del) {
      const [c, i] = t.dataset.del.split('|'); const item = DB[c][+i];
      if (c === 'categories') {
        const n = DB.products.filter((p) => p.category === item.id).length;
        if (n) return toast(`Move or delete the ${n} product(s) in this category first`, true);
      }
      if (!confirm(`Delete "${item.name || item.title}"? This cannot be undone from the dashboard.`)) return;
      DB[c].splice(+i, 1); render(); return save(c, 'Deleted');
    }
  });

  /* ---------- Settings ---------- */
  const SETTINGS = [
    { key: 'companyName', label: 'Company name', required: true },
    { key: 'tagline', label: 'Tagline', full: true },
    { key: 'aboutText', label: 'About us text', type: 'textarea', full: true },
    { key: 'email', label: 'Sales email' },
    { key: 'phone', label: 'Phone (displayed)' },
    { key: 'whatsapp', label: 'WhatsApp number (digits with country code, e.g. 919876543210)' },
    { key: 'gstin', label: 'GSTIN (optional)' },
    { key: 'address', label: 'Address', type: 'textarea', full: true },
    { key: 'highlights', label: 'Why choose us – one per line as "Title | description"', type: 'textarea', full: true },
    { key: 'footerNote', label: 'Footer note', full: true },
  ];
  function renderSettings() {
    const s = { ...DB.site, highlights: (DB.site.highlights || []).map((h) => `${h.title} | ${h.text}`).join('\n') };
    $('#settings-form').innerHTML = SETTINGS.map((f) => fieldHTML(f, s[f.key])).join('') +
      '<div class="field full"><button class="btn primary" type="submit">Save company details</button></div>';
    $('#settings-form textarea[name=highlights]').rows = 5;
  }
  $('#settings-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const d = readForm(e.target, SETTINGS);
    d.whatsapp = d.whatsapp.replace(/\D/g, '');
    d.highlights = d.highlights.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const [title, ...rest] = l.split('|'); return { title: title.trim(), text: rest.join('|').trim() };
    });
    DB.site = { ...DB.site, ...d };
    save('site', 'Company details saved');
  });

  /* ---------- Publish ---------- */
  async function refreshPending() {
    try {
      const s = await api('GET', '/api/git/status');
      const pill = $('#pending');
      const n = s.repo ? s.changes.length : 0;
      pill.hidden = !n; pill.textContent = n;
      return s;
    } catch { return null; }
  }
  async function loadGitStatus() {
    const box = $('#git-status'); box.textContent = 'Checking repository…';
    const s = await refreshPending();
    if (!s) { box.innerHTML = '<span class="warn">Could not read git status.</span>'; return; }
    if (!s.repo) {
      box.innerHTML = `<p class="warn"><strong>The site folder is not connected to GitHub yet.</strong></p>
        <p>Folder: <code>${esc(s.site)}</code></p><p>Follow <em>README → One-time GitHub setup</em>, then click <em>Refresh status</em>.</p>`;
      $('#publish-btn').disabled = true; return;
    }
    $('#publish-btn').disabled = false;
    const labels = { M: 'modified', A: 'added', D: 'deleted', '??': 'new', R: 'renamed' };
    box.innerHTML = `
      <div class="git-grid">
        <div><small class="muted">Repository</small><div>${s.remote ? esc(s.remote) : '<span class="warn">No remote "origin" set</span>'}</div></div>
        <div><small class="muted">Branch</small><div>${esc(s.branch)}</div></div>
        <div><small class="muted">Unpublished file changes</small><div><strong>${s.changes.length}</strong></div></div>
        <div><small class="muted">Commits waiting to push</small><div>${s.unpushed ?? '—'}</div></div>
      </div>
      ${s.changes.length ? `<ul class="changes">${s.changes.map((l) => { const code = l.slice(0, 2).trim(); return `<li><span class="code">${esc(labels[code] || code)}</span> ${esc(l.slice(3))}</li>`; }).join('')}</ul>` : '<p class="ok">✓ Everything is published.</p>'}`;
  }
  $('#refresh-git').addEventListener('click', loadGitStatus);
  $('#publish-btn').addEventListener('click', async () => {
    const btn = $('#publish-btn'), log = $('#publish-log');
    btn.disabled = true; btn.textContent = 'Publishing…'; log.hidden = false; log.textContent = 'Running git…';
    try {
      const r = await api('POST', '/api/git/publish', { message: $('#commit-msg').value });
      log.textContent = r.log.map((l) => `$ ${l.cmd}\n${(l.stdout + l.stderr).trim()}`).join('\n\n');
      toast(r.ok ? 'Published! GitHub Pages usually updates within 1–2 minutes.' : 'Publish did not complete – see log', !r.ok);
      if (r.ok) $('#commit-msg').value = '';
    } catch (e) { log.textContent = e.message; toast(e.message, true); }
    btn.disabled = false; btn.textContent = '🚀 Commit & push';
    loadGitStatus();
  });
  $('#cleanup-btn').addEventListener('click', async () => {
    if (!confirm('Delete uploaded images that are not used by any product, category or slide?')) return;
    try { const r = await api('POST', '/api/cleanup-images'); toast(r.removed.length ? `Removed ${r.removed.length} unused image(s)` : 'No unused images found'); loadGitStatus(); }
    catch (e) { toast(e.message, true); }
  });

  /* ---------- Tabs & boot ---------- */
  function showTab(tab, push = true) {
    const b = $(`#tabs [data-tab="${CSS.escape(tab)}"]`); if (!b) return;
    $$('#tabs button').forEach((x) => { x.classList.toggle('active', x === b); x.toggleAttribute('aria-current', x === b); });
    $$('[data-panel]').forEach((p) => (p.hidden = p.dataset.panel !== tab));
    document.body.classList.remove('nav-open'); $('#nav-toggle')?.setAttribute('aria-expanded', 'false');
    if (push && location.hash !== `#${tab}`) history.replaceState(null, '', `#${tab}`);
    if (tab === 'publish') loadGitStatus();
    if (tab === 'settings') renderSettings();
    // Feature sections (sections/*.js) load their data when their tab opens.
    document.dispatchEvent(new CustomEvent('admin:tab', { detail: tab }));
    window.scrollTo(0, 0);
  }
  window.AdminTabs = { show: showTab, current: () => $('#tabs button.active')?.dataset.tab };
  $('#tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) showTab(b.dataset.tab); });
  $('#nav-toggle')?.addEventListener('click', () => { const open = document.body.classList.toggle('nav-open'); $('#nav-toggle').setAttribute('aria-expanded', String(open)); });
  // Open the tab named in the URL (#enquiries) once deferred section scripts have registered listeners.
  window.addEventListener('load', () => showTab((location.hash || '#overview').slice(1) || 'overview', false));

  api('GET', '/api/data').then((d) => { DB = d; window.AdminData = DB; render(); renderSettings(); refreshPending(); document.dispatchEvent(new CustomEvent('admin:data', { detail: DB })); })
    .catch((e) => toast(`Could not load data: ${e.message}`, true));
})();
