/* sections/quotations.js – Quotations (#quotations-root): list, editor, print preview, PDF download and settings.
 * Quotations are stored in Google Sheets (Apps Script recomputes every amount; totals shown here are a live preview).
 * window.AdminQuotations = { createFromEnquiry(enquiry), open(quotationId), create() }. */
(function () {
  'use strict';
  const { h, api, toast, docs, onTab, money, previewUrl, uploadImage } = window.AdminUI;
  const root = document.getElementById('quotations-root');
  if (!root) return;
  /** replaceChildren that skips null/false (conditional children). */
  const fill = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
  const STATUSES = ['Draft', 'Sent', 'Accepted', 'Rejected', 'Expired'];
  const EMAIL = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;
  const today = (plus = 0) => new Date(Date.now() + 5.5 * 3600000 + plus * 86400000).toISOString().slice(0, 10);
  const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  const dmy = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? iso.split('-').reverse().join('/') : iso || '—');
  const clone = (v) => JSON.parse(JSON.stringify(v));
  let boot = null, settings = null, products = [], prices = {}, sheets = false;
  let view = 'list', list = { q: '', status: '', rows: [], total: 0, next: null }, q = null, dirty = false, errs = {}, uid = 0, missingNote = '';

  /* ---------- Money (same integer-paise rules as apps-script/Quotations.gs) ---------- */
  const num = (v) => (typeof v === 'number' ? v : /^\s*\d+(\.\d+)?\s*$/.test(String(v)) ? Number(v) : NaN);
  function totals(x) {
    const lines = x.items.map((it) => { const qty = num(it.quantity), p = num(it.unitPrice); return Number.isInteger(qty) && p >= 0 ? qty * Math.round(p * 100) : 0; });
    const subtotal = lines.reduce((a, b) => a + b, 0);
    const charges = x.charges.reduce((a, c) => a + (num(c.amount) >= 0 ? Math.round(num(c.amount) * 100) : 0), 0);
    const base = subtotal + charges;
    const taxes = x.taxes.map((t) => { const bp = num(t.ratePercent) >= 0 ? Math.round(num(t.ratePercent) * 100) : 0; return Math.floor(base / 10000) * bp + Math.floor(((base % 10000) * bp + 5000) / 10000); });
    const tax = taxes.reduce((a, b) => a + b, 0);
    return { lines, subtotal, charges, taxes, tax, grand: base + tax };
  }
  const rs = (paise) => money(paise / 100);
  const expired = (row) => row.status === 'Sent' && row.validityDate && row.validityDate < today();

  /* ---------- Boot ---------- */
  function ensureBoot() {
    boot = boot || Promise.all([docs.load('quotation-settings'), docs.load('pricing'), window.AdminData ? Promise.resolve(window.AdminData) : api('GET', '/api/data'), api('GET', '/api/admin/integrations')])
      .then(([s, p, data, integ]) => {
        settings = s.published; sheets = !!integ.sheetsConfigured;
        products = (data.products || []).slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
        prices = {};
        for (const [id, it] of Object.entries((p.published && p.published.items) || {})) if (it.enabled !== false) prices[id] = it.pricePerCtn;
      }).catch((e) => { boot = null; throw e; });
    return boot;
  }
  const blank = () => ({ enquiryId: '', customer: { name: '', company: '', address: '', phone: '', email: '', gstin: '' }, company: { company: '', ...clone(settings.company) },
    quotationDate: today(), validityDate: today(settings.validityDays), currency: 'INR', status: 'Draft', items: [{ productId: '', productName: '', quantity: 1, unitPrice: '' }],
    charges: [], taxes: [], notes: '', terms: settings.terms || '' });
  /** Server quotation → editor value. */
  const fromServer = (s) => ({ quotationId: s.quotationId, revision: s.revision, status: s.status, enquiryId: s.enquiryId || '', customer: { name: '', company: '', address: '', phone: '', email: '', gstin: '', ...s.customer },
    company: { name: '', company: '', address: '', phone: '', email: '', gstin: '', ...s.company }, quotationDate: s.quotationDate, validityDate: s.validityDate, currency: 'INR',
    items: s.items.map((i) => ({ productId: i.productId, productName: i.productName, quantity: i.quantity, unitPrice: i.unitPrice })),
    charges: (s.charges || []).map((c) => ({ label: c.label, amount: c.amount })), taxes: (s.taxes || []).map((t) => ({ label: t.label, ratePercent: t.ratePercent })),
    notes: s.notes || '', terms: s.terms || '', server: { subtotal: s.subtotal, tax: s.tax, grandTotal: s.grandTotal, updatedBy: s.updatedBy, lastUpdated: s.lastUpdated } });

  /* ---------- Small form helpers ---------- */
  function input(label, value, onInput, { type = 'text', key, help, full, rows, required, attrs = {} } = {}) {
    const id = `qt-${++uid}`, err = h('span', { class: 'field-error', id: `${id}-err`, hidden: true });
    const ctl = rows ? h('textarea', { id, rows: String(rows), ...attrs }, value ?? '') : h('input', { id, type, value: value ?? '', ...attrs });
    ctl.setAttribute('aria-describedby', [help ? `${id}-help` : '', `${id}-err`].filter(Boolean).join(' '));
    ctl.addEventListener('input', () => { onInput(ctl.value); clearErr(ctl, err); });
    if (key) errs[key] = { ctl, err };
    return h('div', { class: `field${full ? ' full' : ''}` }, h('label', { for: id }, label, required ? h('span', { 'aria-hidden': 'true', class: 'qt-req' }, ' *') : null), ctl,
      help ? h('small', { class: 'help', id: `${id}-help` }, help) : null, err);
  }
  function showErr(ctl, err, msg) { err.textContent = msg; err.hidden = false; ctl.setAttribute('aria-invalid', 'true'); }
  function clearErr(ctl, err) { err.textContent = ''; err.hidden = true; ctl.removeAttribute('aria-invalid'); }
  const chip = (status) => h('span', { class: `chip-status qt-${String(status).toLowerCase()}` }, status);
  const change = () => { dirty = true; updateTotals(); };

  /* ---------- List ---------- */
  async function loadList(more = false) {
    if (!sheets) { renderList(); return; }
    const status = document.getElementById('qt-list-status');
    if (status) status.textContent = 'Loading quotations…';
    try {
      const params = new URLSearchParams({ q: list.q, status: list.status, offset: String(more ? list.next : 0), limit: '25' });
      const r = await api('GET', `/api/admin/quotations?${params}`);
      list.rows = more ? list.rows.concat(r.quotations) : r.quotations; list.total = r.total; list.next = r.nextOffset;
      renderList();
    } catch (e) { if (status) status.textContent = e.message; else toast(e.message, true); }
  }
  function renderList() {
    view = 'list';
    let t;
    const search = h('input', { type: 'search', value: list.q, placeholder: 'Search number, customer, phone or email', 'aria-label': 'Search quotations' });
    search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { list.q = search.value; loadList(); }, 350); });
    const status = h('select', { 'aria-label': 'Filter by status' }, h('option', { value: '' }, 'All statuses'), STATUSES.map((s) => h('option', { value: s, selected: list.status === s }, s)));
    status.addEventListener('change', () => { list.status = status.value; loadList(); });
    const rows = list.rows.map((r) => h('tr', {},
      h('td', {}, h('strong', {}, r.quotationId), r.enquiryId ? h('small', { class: 'muted qt-block' }, `Enquiry ${r.enquiryId}`) : null),
      h('td', {}, r.customerName || '—', r.customerCompany ? h('small', { class: 'muted qt-block' }, r.customerCompany) : null),
      h('td', {}, dmy(r.quotationDate)), h('td', {}, dmy(r.validityDate)), h('td', { class: 'qt-num' }, money(r.grandTotal)),
      h('td', {}, chip(r.status), expired(r) ? h('small', { class: 'qt-expired qt-block' }, 'Validity date has passed – consider marking it Expired') : null),
      h('td', {}, h('button', { type: 'button', class: 'btn sm', onclick: () => open(r.quotationId) }, 'Open'))));
    const counts = STATUSES.map((s) => [s, list.rows.filter((r) => r.status === s).length]);
    fill(root, 
      h('header', { class: 'panel-head' }, h('div', {}, h('h1', {}, 'Quotations'), h('p', { class: 'muted' }, 'Prepare quotations for your customers, download them as PDF and track their status.')),
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', onclick: renderSettings }, 'Quotation settings'), h('button', { type: 'button', class: 'btn primary', onclick: () => edit(blank()) }, '+ New quotation'))),
      sheets ? null : h('p', { class: 'banner', role: 'status' }, 'Google Sheets is not connected (see Integrations), so quotations cannot be saved or listed yet. You can still create one and use “Print / Save as PDF”.'),
      sheets ? h('div', { class: 'stats' }, h('div', { class: 'stat' }, h('strong', {}, String(list.total)), h('small', {}, 'Quotations found')),
        counts.filter(([, n]) => n).map(([s, n]) => h('div', { class: 'stat' }, h('strong', {}, String(n)), h('small', {}, `${s} (this page)`)))) : null,
      h('div', { class: 'toolbar' }, search, status),
      h('p', { id: 'qt-list-status', class: 'help', role: 'status' }, sheets ? (list.rows.length ? '' : 'No quotations yet. Click “+ New quotation”, or open an enquiry and choose “Create quotation”.') : ''),
      list.rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'list' }, h('thead', {}, h('tr', {}, ['Number', 'Customer', 'Date', 'Valid until', 'Total', 'Status', ''].map((x) => h('th', {}, x)))), h('tbody', {}, rows))) : null,
      list.next != null ? h('button', { type: 'button', class: 'btn qt-more', onclick: () => loadList(true) }, 'Load more') : null);
  }

  /* ---------- Editor ---------- */
  function edit(value) { q = value; dirty = false; view = 'editor'; missingNote = ''; renderEditor(); }
  async function open(id) {
    try { await ensureBoot(); const r = await api('GET', `/api/admin/quotations/${encodeURIComponent(id)}`); edit(fromServer(r)); window.scrollTo(0, 0); }
    catch (e) { toast(e.message, true); }
  }
  function back() { if (dirty && !confirm('Leave without saving your changes to this quotation?')) return; q = null; dirty = false; renderList(); loadList(); }

  function itemsTable() {
    const body = h('tbody');
    q.items.forEach((it, i) => {
      const n = i + 1, err = h('span', { class: 'field-error', hidden: true, id: `qt-line-${n}-err` });
      const pick = h('select', { 'aria-label': `Line ${n} product` }, h('option', { value: '' }, 'Other / custom item'), products.map((p) => h('option', { value: p.id, selected: p.id === it.productId }, p.name)));
      const name = h('input', { type: 'text', value: it.productName, maxlength: '200', 'aria-label': `Line ${n} product name`, 'aria-describedby': err.id });
      const qty = h('input', { type: 'text', inputmode: 'numeric', value: String(it.quantity ?? ''), class: 'qt-qty', 'aria-label': `Line ${n} quantity in cartons (CTN)`, 'aria-describedby': err.id });
      const price = h('input', { type: 'text', inputmode: 'decimal', value: String(it.unitPrice ?? ''), class: 'qt-price', 'aria-label': `Line ${n} unit price per CTN in rupees`, 'aria-describedby': err.id });
      const total = h('td', { class: 'qt-num', 'data-line': String(i) });
      pick.addEventListener('change', () => {
        const p = products.find((x) => x.id === pick.value);
        it.productId = pick.value;
        if (p) { it.productName = p.name; name.value = p.name; if (prices[p.id] != null) { it.unitPrice = prices[p.id]; price.value = String(prices[p.id]); } }
        change();
      });
      name.addEventListener('input', () => { it.productName = name.value; change(); });
      qty.addEventListener('input', () => { it.quantity = /^\d+$/.test(qty.value.trim()) ? Number(qty.value) : qty.value; change(); });
      price.addEventListener('input', () => { it.unitPrice = price.value.replace(/[₹,\s]/g, ''); change(); });
      errs[`line${i}`] = { ctl: name, err, inputs: [name, qty, price] };
      body.append(h('tr', {}, h('td', {}, String(n)), h('td', { class: 'qt-product' }, pick, name, err), h('td', { 'data-label': 'Qty (CTN)' }, qty), h('td', { 'data-label': 'Unit price (₹ / CTN)' }, price), total,
        h('td', {}, h('button', { type: 'button', class: 'btn sm danger', 'aria-label': `Remove line ${n}`, disabled: q.items.length === 1, onclick: () => { q.items.splice(i, 1); dirty = true; renderEditor(); } }, 'Remove'))));
    });
    return h('div', { class: 'table-wrap' }, h('table', { class: 'list qt-items' }, h('thead', {}, h('tr', {}, ['#', 'Product', 'Qty (CTN)', 'Unit price (₹ / CTN)', 'Amount', ''].map((x) => h('th', {}, x)))), body));
  }
  function pairRows(arr, a, b, labelA, labelB, kind) {
    return arr.map((x, i) => {
      const id = `qt-${kind}-${i}`;
      const first = h('input', { type: 'text', value: x[a], maxlength: kind === 'tax' ? '60' : '80', 'aria-label': `${labelA} ${i + 1}`, id });
      const second = h('input', { type: 'text', inputmode: 'decimal', value: String(x[b] ?? ''), class: 'qt-price', 'aria-label': `${labelB} ${i + 1}` });
      const err = h('span', { class: 'field-error', hidden: true, id: `${id}-err` });
      first.setAttribute('aria-describedby', err.id); second.setAttribute('aria-describedby', err.id);
      first.addEventListener('input', () => { x[a] = first.value; change(); });
      second.addEventListener('input', () => { x[b] = second.value.replace(/[₹,%\s]/g, ''); change(); });
      errs[`${kind}${i}`] = { ctl: first, err, inputs: [first, second] };
      return h('div', { class: 'qt-pair' }, first, second, h('button', { type: 'button', class: 'btn sm danger', onclick: () => { arr.splice(i, 1); dirty = true; renderEditor(); } }, 'Remove'), err);
    });
  }
  function updateTotals() {
    const t = totals(q);
    root.querySelectorAll('[data-line]').forEach((td) => { td.textContent = rs(t.lines[Number(td.dataset.line)] || 0); });
    const box = document.getElementById('qt-totals'); if (!box) return;
    box.replaceChildren(h('table', { class: 'qt-totals-table' }, h('tbody', {},
      h('tr', {}, h('td', {}, 'Subtotal'), h('td', { class: 'qt-num' }, rs(t.subtotal))),
      q.charges.map((c, i) => h('tr', {}, h('td', {}, c.label || `Charge ${i + 1}`), h('td', { class: 'qt-num' }, rs(Math.round((num(c.amount) || 0) * 100))))),
      q.taxes.map((x, i) => h('tr', {}, h('td', {}, `${x.label || 'Tax'} (${x.ratePercent || 0}%)`), h('td', { class: 'qt-num' }, rs(t.taxes[i])))),
      h('tr', { class: 'qt-grand' }, h('td', {}, 'Grand total'), h('td', { class: 'qt-num' }, rs(t.grand))))),
    h('p', { class: 'help' }, 'Totals are recalculated by the server when you save.'));
  }

  /** Client-side checks (the server checks again). Marks fields and returns true when valid. */
  function check() {
    for (const e of Object.values(errs)) { (e.inputs || [e.ctl]).forEach((c) => c.removeAttribute('aria-invalid')); e.err.hidden = true; }
    const bad = [];
    const fail = (key, msg, ctl) => { const e = errs[key]; if (!e) return; showErr(ctl || e.ctl, e.err, msg); bad.push(ctl || e.ctl); };
    if (!q.customer.name.trim()) fail('custName', 'Enter the customer name.');
    if (q.customer.email.trim() && !EMAIL.test(q.customer.email.trim())) fail('custEmail', 'This email address is not valid.');
    if (!q.company.name.trim()) fail('compName', 'Enter your company name.');
    if (q.company.email.trim() && !EMAIL.test(q.company.email.trim())) fail('compEmail', 'This email address is not valid.');
    if (!q.quotationDate) fail('qDate', 'Choose the quotation date.');
    if (!q.validityDate || q.validityDate < q.quotationDate) fail('vDate', '“Valid until” cannot be before the quotation date.');
    q.items.forEach((it, i) => {
      const [name, qty, price] = errs[`line${i}`].inputs;
      if (!String(it.productName).trim()) fail(`line${i}`, 'Enter a product name.', name);
      else if (!Number.isInteger(num(it.quantity)) || num(it.quantity) < 1 || num(it.quantity) > 1000000) fail(`line${i}`, 'Quantity must be a whole number of cartons (1 to 10,00,000).', qty);
      else if (!(num(it.unitPrice) >= 0) || num(it.unitPrice) > 10000000 || !/^\d+(\.\d{1,2})?$/.test(String(it.unitPrice))) fail(`line${i}`, 'Unit price must be a number with at most 2 decimals (0 to 1,00,00,000).', price);
    });
    // Same cap as the server (integer paise must stay exact).
    if (!bad.length && q.items.length && totals(q).subtotal > 1e13) fail(`line${q.items.length - 1}`, 'The products subtotal is too large (maximum ₹1,00,00,00,00,000). Lower the quantities or prices, or split it into several quotations.', errs[`line${q.items.length - 1}`].inputs[1]);
    q.charges.forEach((c, i) => { const [l, a] = errs[`charge${i}`].inputs; if (!String(c.label).trim()) fail(`charge${i}`, 'Name this charge (e.g. Delivery).', l); else if (!/^\d+(\.\d{1,2})?$/.test(String(c.amount)) || num(c.amount) > 10000000) fail(`charge${i}`, 'Enter the charge amount in rupees (at most 2 decimals).', a); });
    q.taxes.forEach((x, i) => { const [l, r] = errs[`tax${i}`].inputs; if (!String(x.label).trim()) fail(`tax${i}`, 'Name this tax (e.g. GST).', l); else if (!/^\d+(\.\d{1,2})?$/.test(String(x.ratePercent)) || num(x.ratePercent) > 100) fail(`tax${i}`, 'Rate must be between 0 and 100 %.', r); });
    if (bad.length) { bad[0].focus(); toast(`Please fix ${bad.length} highlighted problem${bad.length > 1 ? 's' : ''}.`, true); }
    return !bad.length;
  }
  const payload = () => ({ ...clone(q), server: undefined, quotationId: undefined,
    items: q.items.map((it) => ({ productId: it.productId || '', productName: String(it.productName).trim(), quantity: num(it.quantity), unit: 'CTN', unitPrice: num(it.unitPrice) })),
    charges: q.charges.map((c) => ({ label: c.label, amount: num(c.amount) })), taxes: q.taxes.map((t) => ({ label: t.label, ratePercent: num(t.ratePercent) })) });

  async function save(btn) {
    if (!check()) return false;
    if (!sheets) { toast('Google Sheets is not connected, so this quotation cannot be saved. Use “Print / Save as PDF” instead.', true); return false; }
    btn && (btn.disabled = true);
    try {
      const r = q.quotationId ? await api('PUT', `/api/admin/quotations/${encodeURIComponent(q.quotationId)}`, { quotation: payload() })
        : await api('POST', '/api/admin/quotations', { quotation: payload() });
      edit(fromServer(r));
      toast(`Quotation ${r.quotationId} saved. Total ${money(r.grandTotal)}.${r.enquiryUpdated ? ' The enquiry is now marked “Quotation Sent”.' : ''}`);
      return true;
    } catch (e) { toast(e.message, true); setStatus(e.message, 'err'); return false; } finally { btn && (btn.disabled = false); }
  }
  function setStatus(text, kind = '') { const el = document.getElementById('qt-status'); if (el) { el.textContent = text; el.className = `publish-status ${kind}`; } }
  async function setQuoteStatus(status) {
    if (dirty) return toast('Save your changes first, then change the status.', true);
    const extra = status === 'Sent' && q.enquiryId ? ' The linked enquiry will be marked “Quotation Sent”.' : '';
    if (!confirm(`Mark quotation ${q.quotationId} as “${status}”?${extra}`)) return;
    try {
      const r = await api('POST', `/api/admin/quotations/${encodeURIComponent(q.quotationId)}/status`, { status, revision: q.revision });
      q.status = r.status; q.revision = r.revision; renderEditor();
      toast(`Marked as ${r.status}.${r.enquiryUpdated ? ' The enquiry is now “Quotation Sent”.' : ''}`);
    } catch (e) { toast(e.message, true); }
  }
  async function downloadPdf(btn) {
    if (dirty) return toast('Save your changes first so the PDF matches.', true);
    btn.disabled = true; const label = btn.textContent; btn.textContent = 'Creating PDF…';
    try {
      const r = await window.adminFetch(`/api/admin/quotations/${encodeURIComponent(q.quotationId)}/pdf`, { method: 'POST' });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'The PDF could not be created.');
      const url = URL.createObjectURL(await r.blob());
      const a = h('a', { href: url, download: `Quotation-${q.quotationId}.pdf` }); document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      toast(r.headers.get('x-saved-to-drive') === '1' ? 'PDF downloaded and a private copy saved in Google Drive.' : 'PDF downloaded.');
    } catch (e) { toast(`${e.message} You can use “Print / Save as PDF” instead.`, true); } finally { btn.disabled = false; btn.textContent = label; }
  }

  /* ---------- Printable preview ---------- */
  function documentEl() {
    const t = totals(q), c = q.company, cu = q.customer;
    const lines = (o) => [o.company && o.company !== o.name ? o.company : '', o.address, o.phone ? `Phone: ${o.phone}` : '', o.email ? `Email: ${o.email}` : '', o.gstin ? `GSTIN: ${o.gstin}` : ''].filter(Boolean).map((l) => h('div', {}, l));
    return h('article', { class: 'quote-doc', id: 'quote-print', 'aria-label': 'Quotation preview' },
      h('header', { class: 'qd-head' },
        h('div', {}, settings.logo ? h('img', { class: 'qd-logo', src: previewUrl(settings.logo), alt: `${c.name} logo` }) : null, h('h2', {}, c.name), lines(c)),
        h('div', { class: 'qd-meta' }, h('h2', {}, 'QUOTATION'), h('div', {}, 'No. ', h('strong', {}, q.quotationId || 'Draft (not saved)')),
          h('div', {}, `Date: ${dmy(q.quotationDate)}`), h('div', {}, `Valid until: ${dmy(q.validityDate)}`), q.enquiryId ? h('div', { class: 'muted' }, `Enquiry ref: ${q.enquiryId}`) : null)),
      h('section', { class: 'qd-party' }, h('div', { class: 'qd-label' }, 'Quotation for'), h('strong', {}, cu.name || '—'), lines(cu)),
      h('table', { class: 'qd-items' }, h('thead', {}, h('tr', {}, ['#', 'Product', 'Quantity', 'Unit price (₹ / CTN)', 'Amount (₹)'].map((x, i) => h('th', { class: i > 1 ? 'qt-num' : '' }, x)))),
        h('tbody', {}, q.items.map((it, i) => h('tr', {}, h('td', {}, String(i + 1)), h('td', {}, it.productName), h('td', { class: 'qt-num' }, `${it.quantity} CTN`),
          h('td', { class: 'qt-num' }, money(num(it.unitPrice) || 0)), h('td', { class: 'qt-num' }, rs(t.lines[i])))))),
      h('table', { class: 'qd-totals' }, h('tbody', {}, h('tr', {}, h('td', {}, 'Subtotal'), h('td', { class: 'qt-num' }, rs(t.subtotal))),
        q.charges.map((x) => h('tr', {}, h('td', {}, x.label), h('td', { class: 'qt-num' }, money(num(x.amount) || 0)))),
        q.taxes.map((x, i) => h('tr', {}, h('td', {}, `${x.label} (${x.ratePercent}%)`), h('td', { class: 'qt-num' }, rs(t.taxes[i])))),
        h('tr', { class: 'qt-grand' }, h('td', {}, 'Grand total (INR)'), h('td', { class: 'qt-num' }, rs(t.grand))))),
      q.notes ? h('section', {}, h('h3', {}, 'Notes'), h('p', { class: 'qd-pre' }, q.notes)) : null,
      q.terms ? h('section', {}, h('h3', {}, 'Terms and conditions'), h('p', { class: 'qd-pre' }, q.terms)) : null,
      h('p', { class: 'muted qd-foot' }, 'All amounts in Indian Rupees (INR).'));
  }
  function showPreview() {
    const box = document.getElementById('qt-preview');
    box.replaceChildren(h('h2', {}, 'Preview'), h('p', { class: 'help' }, 'This is how the printed quotation looks. Use “Print / Save as PDF” and choose “Save as PDF” as the printer to keep a copy.'), documentEl());
    box.hidden = false; box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function print() {
    if (!check()) return;
    showPreview();
    document.body.classList.add('qt-printing');
    const done = () => { document.body.classList.remove('qt-printing'); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    setTimeout(() => { window.print(); setTimeout(done, 1000); }, 50);
  }

  function renderEditor() {
    errs = {};
    const set = (obj, k) => (v) => { obj[k] = v; change(); };
    const saved = !!q.quotationId;
    const statusBtns = saved ? STATUSES.filter((s) => s !== q.status && s !== 'Draft').map((s) => h('button', { type: 'button', class: 'btn sm', onclick: () => setQuoteStatus(s) }, `Mark as ${s}`)) : [];
    const presets = (settings.taxes || []).map((t) => h('button', { type: 'button', class: 'btn sm', onclick: () => { q.taxes.push({ label: t.label, ratePercent: t.ratePercent }); dirty = true; renderEditor(); } }, `+ ${t.label} ${t.ratePercent}%`));
    fill(root, 
      h('header', { class: 'panel-head' }, h('div', {}, h('button', { type: 'button', class: 'btn sm qt-back', onclick: back }, '← All quotations'),
        h('h1', {}, saved ? `Quotation ${q.quotationId}` : 'New quotation'),
        h('p', { class: 'muted' }, saved ? h('span', {}, chip(q.status), ` Revision ${q.revision}${q.server?.updatedBy ? ` · last saved by ${q.server.updatedBy}` : ''}`) : 'Fill in the details, then save. Fields marked * are required.'),
        saved && expired(q) ? h('p', { class: 'banner' }, 'The validity date has passed. If the customer did not accept, mark this quotation as Expired.') : null,
        missingNote ? h('p', { class: 'banner' }, missingNote) : null)),
      h('div', { class: 'split qt-split' },
        h('div', { class: 'card' }, h('h2', {}, 'Customer'), h('div', { class: 'form-grid' },
          input('Customer name', q.customer.name, set(q.customer, 'name'), { key: 'custName', required: true, attrs: { maxlength: '160', autocomplete: 'off' } }),
          input('Company', q.customer.company, set(q.customer, 'company'), { attrs: { maxlength: '160' } }),
          input('Address', q.customer.address, set(q.customer, 'address'), { rows: 2, full: true, attrs: { maxlength: '500' } }),
          input('Phone', q.customer.phone, set(q.customer, 'phone'), { type: 'tel', attrs: { maxlength: '40' } }),
          input('Email', q.customer.email, set(q.customer, 'email'), { type: 'email', key: 'custEmail', attrs: { maxlength: '200' } }),
          input('GSTIN', q.customer.gstin, set(q.customer, 'gstin'), { help: 'Optional.', attrs: { maxlength: '20' } }),
          input('Enquiry reference', q.enquiryId, set(q, 'enquiryId'), { help: 'Filled in automatically when created from an enquiry.', attrs: { maxlength: '120', readonly: saved && q.enquiryId ? true : null } }))),
        h('div', { class: 'card' }, h('h2', {}, 'Your company and dates'), h('p', { class: 'help' }, 'Filled in from Quotation settings. Changes here apply to this quotation only.'), h('div', { class: 'form-grid' },
          input('Company name', q.company.name, set(q.company, 'name'), { key: 'compName', required: true, attrs: { maxlength: '160' } }),
          input('Phone', q.company.phone, set(q.company, 'phone'), { type: 'tel', attrs: { maxlength: '40' } }),
          input('Address', q.company.address, set(q.company, 'address'), { rows: 2, full: true, attrs: { maxlength: '500' } }),
          input('Email', q.company.email, set(q.company, 'email'), { type: 'email', key: 'compEmail', attrs: { maxlength: '200' } }),
          input('GSTIN', q.company.gstin, set(q.company, 'gstin'), { attrs: { maxlength: '20' } }),
          input('Quotation date', q.quotationDate, set(q, 'quotationDate'), { type: 'date', key: 'qDate', required: true }),
          input('Valid until', q.validityDate, set(q, 'validityDate'), { type: 'date', key: 'vDate', required: true, help: `Default: ${settings.validityDays} days after the quotation date.` })))),
      h('div', { class: 'card' }, h('h2', {}, 'Products'), h('p', { class: 'help' }, 'Choose a product to fill in its name and your private price (if set in Product Pricing). Quantities are in cartons (CTN).'),
        itemsTable(), h('button', { type: 'button', class: 'btn qt-add', disabled: q.items.length >= 100, onclick: () => { q.items.push({ productId: '', productName: '', quantity: 1, unitPrice: '' }); dirty = true; renderEditor(); root.querySelector('.qt-items tbody tr:last-child select')?.focus(); } }, '+ Add line')),
      h('div', { class: 'split qt-split' },
        h('div', { class: 'card' }, h('h2', {}, 'Additional charges'), h('p', { class: 'help' }, 'For example delivery, packing or loading (in rupees).'),
          pairRows(q.charges, 'label', 'amount', 'Charge name', 'Charge amount in rupees', 'charge'),
          h('button', { type: 'button', class: 'btn sm', disabled: q.charges.length >= 20, onclick: () => { q.charges.push({ label: '', amount: '' }); dirty = true; renderEditor(); } }, '+ Add charge'),
          h('h2', { class: 'qt-subhead' }, 'Taxes'), h('p', { class: 'help' }, 'No tax is added automatically. Add the taxes that apply; each is calculated on subtotal + charges.'),
          pairRows(q.taxes, 'label', 'ratePercent', 'Tax name', 'Tax rate in percent', 'tax'),
          h('div', { class: 'row' }, presets, h('button', { type: 'button', class: 'btn sm', disabled: q.taxes.length >= 10, onclick: () => { q.taxes.push({ label: '', ratePercent: '' }); dirty = true; renderEditor(); } }, '+ Custom tax'))),
        h('div', { class: 'card' }, h('h2', {}, 'Totals'), h('div', { id: 'qt-totals', 'aria-live': 'polite' }))),
      h('div', { class: 'card' }, h('h2', {}, 'Notes and terms'), h('div', { class: 'form-grid' },
        input('Notes for the customer', q.notes, set(q, 'notes'), { rows: 3, full: true, help: 'Optional, up to 2000 characters.', attrs: { maxlength: '2000' } }),
        input('Terms and conditions', q.terms, set(q, 'terms'), { rows: 4, full: true, help: 'Default text comes from Quotation settings.', attrs: { maxlength: '2000' } }))),
      h('div', { class: 'publish-bar qt-actions' },
        h('button', { type: 'button', class: 'btn primary', onclick: (e) => save(e.currentTarget) }, saved ? 'Save changes' : 'Save quotation'),
        h('button', { type: 'button', class: 'btn', onclick: () => { if (check()) showPreview(); } }, 'Preview'),
        h('button', { type: 'button', class: 'btn', disabled: !saved || !sheets, title: saved ? null : 'Save the quotation first', onclick: (e) => downloadPdf(e.currentTarget) }, 'Download PDF'),
        h('button', { type: 'button', class: 'btn', onclick: print }, 'Print / Save as PDF'),
        statusBtns),
      h('p', { id: 'qt-status', class: 'publish-status', role: 'status' }, saved ? '' : sheets ? 'Not saved yet.' : 'Google Sheets is not connected: this quotation cannot be saved, but you can print it or save it as PDF.'),
      h('section', { id: 'qt-preview', class: 'card qt-preview', hidden: true }));
    updateTotals();
  }

  /* ---------- Settings ---------- */
  function renderSettings() {
    view = 'settings';
    const s = clone(settings);
    const set = (obj, k) => (v) => { obj[k] = v; };
    const logoBox = h('div', { class: 'qt-logo-box' });
    const drawLogo = () => fill(logoBox, s.logo ? h('img', { src: previewUrl(s.logo), alt: 'Current logo' }) : h('span', { class: 'muted' }, 'No logo'),
      h('label', { class: 'btn sm qt-file' }, s.logo ? 'Change logo' : 'Upload logo', h('input', { type: 'file', accept: 'image/png,image/jpeg', class: 'qt-file-input', onchange: async (e) => {
        const f = e.target.files[0]; if (!f) return;
        try { s.logo = await uploadImage(f); drawLogo(); toast('Logo uploaded. Click “Save settings” to keep it.'); } catch (err) { toast(err.message, true); }
      } })),
      s.logo ? h('button', { type: 'button', class: 'btn sm danger', onclick: () => { if (confirm('Remove the logo from quotations?')) { s.logo = ''; drawLogo(); } } }, 'Remove') : null);
    drawLogo();
    const taxBox = h('div');
    const drawTaxes = () => taxBox.replaceChildren(...s.taxes.map((t, i) => {
      const label = h('input', { type: 'text', value: t.label, maxlength: '60', 'aria-label': `Tax preset ${i + 1} name` });
      const rate = h('input', { type: 'text', inputmode: 'decimal', value: String(t.ratePercent), class: 'qt-price', 'aria-label': `Tax preset ${i + 1} rate in percent` });
      label.addEventListener('input', () => { t.label = label.value; });
      rate.addEventListener('input', () => { t.ratePercent = num(rate.value.replace(/[%\s]/g, '')); });
      return h('div', { class: 'qt-pair' }, label, rate, h('button', { type: 'button', class: 'btn sm danger', onclick: () => { s.taxes.splice(i, 1); drawTaxes(); } }, 'Remove'));
    }), h('button', { type: 'button', class: 'btn sm', disabled: s.taxes.length >= 10, onclick: () => { s.taxes.push({ label: 'GST', ratePercent: 18 }); drawTaxes(); } }, '+ Add tax preset'));
    drawTaxes();
    const status = h('p', { class: 'publish-status', role: 'status' });
    fill(root, 
      h('header', { class: 'panel-head' }, h('div', {}, h('button', { type: 'button', class: 'btn sm qt-back', onclick: () => { renderList(); loadList(); } }, '← All quotations'),
        h('h1', {}, 'Quotation settings'), h('p', { class: 'muted' }, 'Defaults for new quotations. Kept private on this computer (and in Google Sheets when connected).'))),
      h('div', { class: 'card' }, h('h2', {}, 'Your company'), h('div', { class: 'form-grid' },
        input('Company name', s.company.name, set(s.company, 'name'), { required: true, attrs: { maxlength: '160' } }),
        input('Phone', s.company.phone, set(s.company, 'phone'), { type: 'tel', attrs: { maxlength: '40' } }),
        input('Address', s.company.address, set(s.company, 'address'), { rows: 2, full: true, attrs: { maxlength: '500' } }),
        input('Email', s.company.email, set(s.company, 'email'), { type: 'email', attrs: { maxlength: '200' } }),
        input('GSTIN', s.company.gstin, set(s.company, 'gstin'), { help: '15 characters, e.g. 27ABCDE1234F1Z5. Leave empty if not registered.', attrs: { maxlength: '15' } }),
        h('div', { class: 'field' }, h('span', {}, 'Logo'), logoBox, h('small', { class: 'help' }, 'PNG or JPG under 400 KB is included in PDFs.')))),
      h('div', { class: 'card' }, h('h2', {}, 'Defaults'), h('div', { class: 'form-grid' },
        input('Valid for (days)', String(s.validityDays), (v) => { s.validityDays = /^\d+$/.test(v) ? Number(v) : v; }, { type: 'text', help: 'How long a new quotation is valid. 1 to 365 days.', attrs: { inputmode: 'numeric' } }),
        input('Quotation number prefix', s.prefix, (v) => { s.prefix = v.toUpperCase(); }, { help: 'Numbers look like Q-2026-0001. Use 1 to 6 capital letters.', attrs: { maxlength: '6' } }),
        input('Default terms and conditions', s.terms, set(s, 'terms'), { rows: 4, full: true, help: 'Copied into every new quotation. Up to 2000 characters.', attrs: { maxlength: '2000' } }))),
      h('div', { class: 'card' }, h('h2', {}, 'Tax presets'), h('p', { class: 'help' }, 'Quick buttons for the quotation editor. Presets are never added automatically – you choose them per quotation. Currency: Indian Rupees (INR).'), taxBox),
      h('div', { class: 'publish-bar' }, h('button', { type: 'button', class: 'btn primary', onclick: async (e) => {
        const b = e.currentTarget; b.disabled = true;
        try {
          const r = await docs.publish('quotation-settings', s); settings = r.published;
          status.textContent = r.sync.message; status.className = `publish-status ${r.sync.ok || r.sync.skipped ? 'ok' : 'warn'}`; toast('Quotation settings saved');
        } catch (err) { status.textContent = err.message; status.className = 'publish-status err'; toast(err.message, true); } finally { b.disabled = false; }
      } }, 'Save settings')), status);
  }

  /* ---------- From an enquiry ---------- */
  function localDraft(enquiry) {
    const f = enquiry.fields || {}, d = blank();
    Object.assign(d.customer, { name: f.name || '', company: f.company || '', phone: f.phone || '', email: f.email || '', address: [f.address, f.city, f.state, f.pincode].filter(Boolean).join(', ') });
    d.enquiryId = enquiry.enquiryId || '';
    d.items = (enquiry.items || []).slice(0, 100).map((i) => ({ productId: i.productId || '', productName: i.productName || '', quantity: Math.max(1, Math.round(Number(i.quantity)) || 1), unitPrice: prices[i.productId] ?? 0 }));
    if (!d.items.length) d.items = blank().items;
    return d;
  }
  async function createFromEnquiry(enquiry) {
    try {
      await ensureBoot();
      let draft, missing = [];
      try { const r = await api('POST', `/api/admin/quotations/from-enquiry/${encodeURIComponent(enquiry.enquiryId)}`); draft = r.quotation; missing = r.missingPrices || []; }
      catch { draft = localDraft(enquiry); missing = draft.items.filter((i) => !(i.productId in prices)).map((i) => i.productName); }
      draft.company = { company: '', ...draft.company };
      missingNote = missing.length ? `No saved price for: ${missing.join(', ')}. Enter the unit price for these lines.` : '';
      q = draft; dirty = true; view = 'editor';
      window.AdminTabs.show('quotations');
    } catch (e) { toast(e.message, true); }
  }

  onTab('quotations', async () => {
    try { await ensureBoot(); } catch (e) { fill(root, h('p', { class: 'banner', role: 'alert' }, `Could not load quotations: ${e.message}`)); return; }
    if (view === 'editor' && q) renderEditor();
    else if (view === 'settings') renderSettings();
    else { renderList(); loadList(); }
  });
  window.AdminQuotations = {
    createFromEnquiry,
    open: async (id) => { await open(id); window.AdminTabs.show('quotations'); },
    create: async () => { await ensureBoot(); missingNote = ''; q = blank(); view = 'editor'; window.AdminTabs.show('quotations'); },
  };
})();
