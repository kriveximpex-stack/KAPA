/* sections/enquiries.js – Enquiries section (#enquiries-root): search, filters, sort, inline status, details + edit, CSV export,
 * and "Manage statuses" (private store document 'admin-settings'). Data comes from Google Sheets through /api/admin/enquiries.
 * Hooks: window.AdminAttachments?.open(id) (attachments section), window.AdminQuotations?.createFromEnquiry(enquiry) (quotations). */
(function () {
  'use strict';
  const { h, api, toast, onTab, docs } = window.AdminUI;
  const root = document.getElementById('enquiries-root');
  if (!root) return;
  window.AdminEnquiriesEnhanced = true; // tells phase2.js not to render its old table

  const SORTS = [['date:desc', 'Newest first'], ['date:asc', 'Oldest first'], ['name:asc', 'Name A–Z'], ['name:desc', 'Name Z–A'], ['company:asc', 'Company A–Z'], ['status:asc', 'Status']];
  const CORE_EXTRA = { company: ['Company name', 'text'], email: ['Email', 'email'], phone: ['Phone number', 'phone'] };
  let built = false, els = {}, list = [], statuses = [], counts = {}, nextOffset = null, total = 0, loading = false, searchTimer, lastFocus = null, lastFocusRow = null, current = null;
  const filter = { q: '', status: '', from: '', to: '', sort: 'date:desc' };

  const when = (iso, dateOnly) => { const d = new Date(iso); return iso && !Number.isNaN(d.getTime()) ? (dateOnly ? d.toLocaleDateString() : d.toLocaleString()) : '—'; };
  const shortId = (id) => (id.length > 14 ? `${id.slice(0, 12)}…` : id);
  const show = (v) => (v === true ? 'Yes' : v === false ? 'No' : v == null || v === '' ? '—' : String(v));
  const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const size = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
  const fileUrl = (a, download) => `/api/admin/attachments/${encodeURIComponent(a.attachmentId)}/content${download ? '?download=1' : ''}`;
  const chip = (status) => h('span', { class: `chip-status enq-st enq-st-${slug(status)}` }, status || '—');

  function query(extra = {}) {
    const p = new URLSearchParams();
    const [sort, dir] = filter.sort.split(':');
    if (filter.q) p.set('q', filter.q);
    if (filter.status) p.set('status', filter.status);
    // Date pickers are local days; send exact local start/end instants.
    if (filter.from) p.set('from', new Date(`${filter.from}T00:00:00`).toISOString());
    if (filter.to) p.set('to', new Date(`${filter.to}T23:59:59.999`).toISOString());
    p.set('sort', sort); p.set('dir', dir);
    for (const [k, v] of Object.entries(extra)) p.set(k, String(v));
    return p.toString();
  }

  /* ---------------- layout ---------------- */
  function build() {
    built = true;
    const field = (label, id, input, help) => h('div', { class: 'enq-filter' }, h('label', { for: id }, label), input, help || null);
    els.search = h('input', { type: 'search', id: 'enq-search', placeholder: 'Name, company, phone, product…', 'aria-describedby': 'enq-search-help', autocomplete: 'off' });
    els.search.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { filter.q = els.search.value.trim(); load(); }, 350); });
    els.status = h('select', { id: 'enq-status', onchange: () => { filter.status = els.status.value; load(); } });
    els.from = h('input', { type: 'date', id: 'enq-from', onchange: () => { filter.from = els.from.value; load(); } });
    els.to = h('input', { type: 'date', id: 'enq-to', onchange: () => { filter.to = els.to.value; load(); } });
    els.sort = h('select', { id: 'enq-sort', onchange: () => { filter.sort = els.sort.value; load(); } }, SORTS.map(([v, t]) => h('option', { value: v }, t)));
    els.clear = h('button', { class: 'btn', type: 'button', onclick: clearFilters }, 'Clear filters');
    els.info = h('p', { class: 'muted enq-info', role: 'status', 'aria-live': 'polite' });
    els.notice = h('div', { class: 'enq-notice', hidden: true });
    els.body = h('tbody');
    els.more = h('button', { class: 'btn', type: 'button', hidden: true, onclick: () => load(true) }, 'Load more');
    els.export = h('button', { class: 'btn', type: 'button', onclick: exportCsv, title: 'Download the enquiries that match the current filters as a spreadsheet file' }, '⬇ Export CSV');
    root.append(
      h('header', { class: 'panel-head' },
        h('div', {}, h('h1', {}, 'Enquiries'), h('p', { class: 'muted' }, 'Customer enquiries saved to Google Sheets. Change a status, open the details, or export to a spreadsheet.')),
        h('div', { class: 'row enq-head-actions' }, els.export,
          h('button', { class: 'btn', type: 'button', onclick: (e) => manageStatuses(e.currentTarget) }, '⚙ Manage statuses'),
          h('button', { class: 'btn', type: 'button', onclick: () => load() }, '↻ Refresh'))),
      els.notice,
      h('div', { class: 'card enq-toolbar' },
        h('div', { class: 'enq-filters' },
          field('Search', 'enq-search', els.search, h('small', { class: 'help', id: 'enq-search-help' }, 'Searches name, company, email, phone, city, products, message and enquiry ID.')),
          field('Status', 'enq-status', els.status), field('From date', 'enq-from', els.from), field('To date', 'enq-to', els.to), field('Sort by', 'enq-sort', els.sort)),
        h('div', { class: 'row' }, els.clear), els.info),
      h('div', { class: 'table-wrap' }, h('table', { class: 'list enq-table' },
        h('caption', { class: 'visually-hidden' }, 'Customer enquiries'),
        h('thead', {}, h('tr', {}, ['Enquiry', 'Date', 'Customer', 'Contact', 'Requested products', 'Files', 'Status', ''].map((t) => h('th', { scope: 'col' }, t)))),
        els.body)),
      h('div', { class: 'enq-pager' }, els.more));
    els.modal = h('div', { class: 'modal enq-modal', hidden: true, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'enq-modal-title' });
    els.modal.addEventListener('click', (e) => { if (e.target === els.modal) closeModal(); });
    // Esc is handled on the document: a button that becomes disabled while saving drops focus out of the dialog.
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !els.modal.hidden) { e.preventDefault(); closeModal(); } });
    els.modal.addEventListener('keydown', (e) => { if (e.key === 'Tab') trapFocus(e); });
    document.body.append(els.modal);
    fillStatusFilter();
  }
  function trapFocus(e) {
    const f = [...els.modal.querySelectorAll('button, a[href], input, select, textarea')].filter((x) => !x.disabled && x.offsetParent !== null);
    if (!f.length) return;
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
    else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
  }
  function fillStatusFilter() {
    const names = [...new Set([...statuses, ...Object.keys(counts)])];
    els.status.replaceChildren(h('option', { value: '' }, 'All statuses'), ...names.map((s) => h('option', { value: s, selected: s === filter.status }, counts[s] != null ? `${s} (${counts[s]})` : s)));
    els.status.value = filter.status;
  }
  function clearFilters() {
    Object.assign(filter, { q: '', status: '', from: '', to: '', sort: 'date:desc' });
    els.search.value = ''; els.from.value = ''; els.to.value = ''; els.sort.value = filter.sort;
    load();
  }

  /* ---------------- loading ---------------- */
  async function load(more = false) {
    if (!built) build();
    if (loading && more) return;
    loading = true;
    const seq = (load.seq = (load.seq || 0) + 1);
    els.more.disabled = true;
    els.info.textContent = more ? 'Loading more…' : 'Loading enquiries…';
    if (!more) root.classList.add('enq-loading');
    try {
      const data = await api('GET', `/api/admin/enquiries?${query({ offset: more ? nextOffset : 0, limit: 25 })}`);
      if (seq !== load.seq) return; // a newer search started
      els.notice.hidden = true;
      statuses = data.statuses || statuses; counts = data.statusCounts || {}; total = data.total || 0; nextOffset = data.nextOffset;
      list = more ? list.concat(data.enquiries) : data.enquiries;
      fillStatusFilter();
      render();
    } catch (e) {
      if (seq !== load.seq) return;
      list = []; nextOffset = null; total = 0;
      if (e.status === 503) {
        els.notice.hidden = false;
        els.notice.replaceChildren(h('p', {}, e.message, ' '), h('button', { class: 'btn sm', type: 'button', onclick: () => window.AdminTabs?.show('integrations') }, 'Open Integrations'));
      }
      els.body.replaceChildren(h('tr', {}, h('td', { colspan: 8, class: 'empty' }, e.status === 503 ? 'Enquiries appear here once Google Sheets is connected.' : `Could not load enquiries: ${e.message}`)));
      els.info.textContent = '';
      els.more.hidden = true;
    } finally {
      if (seq === load.seq) { loading = false; els.more.disabled = false; root.classList.remove('enq-loading'); }
    }
  }

  function render() {
    const filtered = filter.q || filter.status || filter.from || filter.to;
    els.info.textContent = total ? `Showing ${list.length} of ${total} enquir${total === 1 ? 'y' : 'ies'}${filtered ? ' matching your filters' : ''}.` : '';
    els.more.hidden = nextOffset == null;
    if (!list.length) {
      els.body.replaceChildren(h('tr', {}, h('td', { colspan: 8, class: 'empty' }, filtered ? 'No enquiries match these filters. Try “Clear filters”.' : 'No enquiries yet. They appear here when customers send the enquiry form on your website.')));
      return;
    }
    els.body.replaceChildren(...list.map(row));
  }
  function row(e) {
    const f = e.fields || {};
    const files = e.attachments || [];
    // One wrapper per cell keeps the mobile card layout (label | value) intact.
    const cell = (label, content, cls) => h('td', { 'data-label': label, class: cls || null }, h('div', { class: 'enq-cell' }, content));
    return h('tr', { dataset: { id: e.enquiryId } },
      cell('Enquiry', h('button', { class: 'link-btn enq-id', type: 'button', title: `${e.enquiryId} – open details`, onclick: (ev) => openDetails(e, ev.currentTarget) }, shortId(e.enquiryId))),
      cell('Date', when(e.submittedAt, true)),
      cell('Customer', [h('strong', {}, show(f.name)), f.company ? h('div', { class: 'muted small' }, f.company) : null]),
      cell('Contact', [
        f.email ? h('div', {}, h('a', { href: `mailto:${encodeURIComponent(f.email).replace(/%40/g, '@')}` }, f.email)) : null,
        f.phone ? h('div', {}, h('a', { href: `tel:${String(f.phone).replace(/[^\d+]/g, '')}` }, f.phone)) : null,
        !f.email && !f.phone ? '—' : null], 'enq-contact'),
      cell('Products', (e.items || []).length ? h('ul', { class: 'enq-items' }, e.items.map((i) => h('li', {}, `${i.productName} – `, h('strong', {}, `${i.quantity} ${i.unit || 'CTN'}`)))) : '—'),
      cell('Files', files.length
        ? h('button', { class: 'link-btn', type: 'button', title: 'Show the files for this enquiry', onclick: () => (window.AdminAttachments ? window.AdminAttachments.open(e.enquiryId) : openDetails(e)) }, `📎 ${files.length} file${files.length === 1 ? '' : 's'}`)
        : h('span', { class: 'muted' }, 'None')),
      cell('Status', statusSelect(e, `enq-st-${e.enquiryId}`)),
      h('td', { class: 'enq-actions' }, h('button', { class: 'btn sm', type: 'button', onclick: (ev) => openDetails(e, ev.currentTarget) }, 'Details')));
  }

  /* ---------------- status ---------------- */
  function statusSelect(e, id) {
    const names = statuses.includes(e.status) ? statuses : [e.status, ...statuses];
    const sel = h('select', { class: 'enq-status-select', id, 'aria-label': `Status of enquiry from ${e.fields?.name || e.enquiryId}` },
      names.map((s) => h('option', { value: s, selected: s === e.status }, s)));
    sel.addEventListener('change', () => changeStatus(e, sel));
    return sel;
  }
  async function changeStatus(e, sel) {
    const before = e.status, next = sel.value;
    if (next === before) return;
    e.status = next; sel.disabled = true; // optimistic
    try {
      const r = await api('PATCH', `/api/admin/enquiries/${encodeURIComponent(e.enquiryId)}`, { revision: e.revision, status: next });
      replace(r.enquiry);
      counts[before] = Math.max(0, (counts[before] || 1) - 1); counts[next] = (counts[next] || 0) + 1; fillStatusFilter();
      toast(`Status changed to “${next}”`);
    } catch (err) {
      e.status = before; sel.value = before;
      toast(err.status === 409 ? `${err.message}` : `Status not changed: ${err.message}`, true);
      if (err.status === 409) refreshOne(e.enquiryId);
    } finally { sel.disabled = false; }
  }
  /** Replaces an enquiry everywhere (list row + open details) after a save. */
  function replace(updated) {
    const i = list.findIndex((x) => x.enquiryId === updated.enquiryId);
    if (i >= 0) {
      list[i] = { ...list[i], ...updated };
      const tr = els.body.querySelector(`tr[data-id="${CSS.escape(updated.enquiryId)}"]`);
      if (tr) tr.replaceWith(row(list[i]));
    }
    if (current && current.enquiryId === updated.enquiryId) {
      if (current.editing) return; // never wipe what the owner is typing; a stale save is reported by the server
      current = { ...current, ...updated }; renderDetails();
    }
  }
  async function refreshOne(id) {
    try { const r = await api('GET', `/api/admin/enquiries/${encodeURIComponent(id)}`); statuses = r.statuses || statuses; replace(r.enquiry); } catch { /* list stays as it was */ }
  }

  /* ---------------- details ---------------- */
  function openDetails(e, opener) {
    lastFocus = opener || document.activeElement;
    // The list row is re-rendered when the latest revision arrives; remember which row button opened the pop-up.
    lastFocusRow = lastFocus && lastFocus.closest && lastFocus.closest('tr[data-id]') ? { id: e.enquiryId, sel: lastFocus.closest('.enq-actions') ? '.enq-actions button' : '.enq-id' } : null;
    current = { ...e }; current.editing = false;
    renderDetails();
    els.modal.hidden = false;
    els.modal.querySelector('h2').focus();
    refreshOne(e.enquiryId); // fetch the latest revision + original values
  }
  function closeModal() {
    if (els.modal.hidden) return;
    if (current?.editing && current.dirty && !confirm('Close without saving your changes to the customer details?')) return;
    els.modal.hidden = true; els.modal.replaceChildren(); current = null;
    if (lastFocus && !lastFocus.isConnected && lastFocusRow) lastFocus = els.body.querySelector(`tr[data-id="${CSS.escape(lastFocusRow.id)}"] ${lastFocusRow.sel}`);
    if (lastFocus && lastFocus.isConnected) lastFocus.focus();
  }
  function labelled(e) {
    // Labels come from this enquiry's own snapshot, so renamed or removed form fields still show what the customer saw.
    const snap = e.fieldSnapshot || {}, f = e.fields || {};
    const ids = [...Object.keys(snap).filter((id) => snap[id]?.type !== 'file'), ...Object.keys(f).filter((id) => !snap[id])];
    return ids.map((id) => ({ id, label: snap[id]?.label || id, type: snap[id]?.type || 'text', value: f[id] }));
  }
  function renderDetails() {
    const e = current;
    if (!e) return;
    const focusedId = document.activeElement && els.modal.contains(document.activeElement) ? document.activeElement.id : '';
    const f = e.fields || {};
    const quote = window.AdminQuotations && typeof window.AdminQuotations.createFromEnquiry === 'function';
    const original = e.originalFields || null;
    const body = h('div', { class: 'enq-detail' },
      h('dl', { class: 'enq-meta' },
        h('dt', {}, 'Enquiry ID'), h('dd', { class: 'enq-mono' }, e.enquiryId),
        h('dt', {}, 'Received'), h('dd', {}, when(e.submittedAt)),
        h('dt', {}, 'Last updated'), h('dd', {}, when(e.lastUpdated), e.updatedBy ? ` by ${e.updatedBy}` : ''),
        h('dt', {}, h('label', { for: 'enq-detail-status' }, 'Status')), h('dd', {}, statusSelect(e, 'enq-detail-status'))),
      h('section', {}, h('h3', {}, 'Customer details'),
        e.editing ? editForm(e) : h('dl', { class: 'enq-fields' }, labelled(e).map((x) => [
          h('dt', {}, x.label),
          h('dd', {}, show(x.value), original && JSON.stringify(original[x.id]) !== JSON.stringify(x.value) ? h('div', { class: 'muted small' }, `Customer originally wrote: ${show(original[x.id])}`) : null)])),
        e.editing ? null : h('button', { class: 'btn', type: 'button', id: 'enq-edit', onclick: () => { current.editing = true; current.dirty = false; renderDetails(); els.modal.querySelector('.enq-edit input, .enq-edit textarea')?.focus(); } }, '✎ Edit customer details')),
      h('section', {}, h('h3', {}, 'Requested products'),
        (e.items || []).length ? h('div', { class: 'table-wrap' }, h('table', { class: 'list' },
          h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Product'), h('th', { scope: 'col' }, 'Quantity'), h('th', { scope: 'col' }, 'Notes'))),
          h('tbody', {}, e.items.map((i) => h('tr', {}, h('td', {}, i.productName, h('div', { class: 'muted small' }, i.productId)), h('td', {}, h('strong', {}, `${i.quantity} ${i.unit || 'CTN'}`)), h('td', {}, i.notes || '—')))))) : h('p', { class: 'muted' }, 'No products.'),
        (e.items || []).length ? h('p', { class: 'muted small' }, `Total: ${(e.items || []).reduce((s, i) => s + (Number(i.quantity) || 0), 0)} CTN`) : null),
      h('section', {}, h('h3', {}, 'Files from the customer'),
        (e.attachments || []).length ? h('ul', { class: 'enq-files' }, e.attachments.map((a) => h('li', {},
          h('span', { class: 'enq-file-name' }, a.fileName || a.attachmentId), h('span', { class: 'muted small' }, ` ${a.fileSize ? size(a.fileSize) : ''} · ${a.state === 'Complete' ? 'Saved' : a.state || '—'}`),
          a.state === 'Complete' ? h('span', { class: 'enq-file-actions' },
            h('a', { class: 'btn sm', href: fileUrl(a, false), target: '_blank', rel: 'noopener' }, 'Preview'),
            h('a', { class: 'btn sm', href: fileUrl(a, true), download: a.fileName || '' }, 'Download')) : null)))
          : h('p', { class: 'muted' }, 'No files were attached.'),
        (e.attachments || []).length && window.AdminAttachments ? h('button', { class: 'btn sm', type: 'button', onclick: () => { const id = e.enquiryId; closeModal(); window.AdminAttachments.open(id); } }, 'Open in Attachments') : null),
      h('p', { class: 'muted small' }, `Form version ${e.formVersion || 1}.`));
    els.modal.replaceChildren(h('div', { class: 'modal-card enq-card' },
      h('header', {}, h('h2', { id: 'enq-modal-title', tabindex: '-1' }, `Enquiry from ${f.name || 'customer'}${f.company ? ` – ${f.company}` : ''}`),
        h('button', { class: 'btn', type: 'button', 'aria-label': 'Close details', onclick: closeModal }, '✕')),
      body,
      h('footer', {},
        quote ? h('button', { class: 'btn primary', type: 'button', onclick: () => { const enq = { ...current }; delete enq.editing; delete enq.dirty; closeModal(); window.AdminQuotations.createFromEnquiry(enq); } }, '🧾 Create quotation') : null,
        h('button', { class: 'btn', type: 'button', onclick: closeModal }, 'Close'))));
    if (focusedId) document.getElementById(focusedId)?.focus();
  }

  function editForm(e) {
    const fields = labelled(e);
    for (const [id, [label, type]] of Object.entries(CORE_EXTRA)) if (!fields.some((x) => x.id === id)) fields.push({ id, label, type, value: '' });
    const errorBox = h('p', { class: 'field-error enq-form-error', role: 'alert', hidden: true });
    const inputs = {};
    const form = h('form', { class: 'form-grid enq-edit', novalidate: true },
      fields.map((x) => {
        const id = `enq-f-${x.id}`, errId = `${id}-err`;
        let input;
        if (x.type === 'checkbox') input = h('input', { type: 'checkbox', id, checked: x.value === true });
        else if (x.type === 'textarea') input = h('textarea', { id, rows: 3, maxlength: 4000 }, x.value == null ? '' : String(x.value));
        else input = h('input', { id, type: x.type === 'email' ? 'email' : x.type === 'phone' ? 'tel' : x.type === 'number' ? 'number' : 'text', value: x.value == null ? '' : String(x.value),
          inputmode: x.type === 'number' ? 'decimal' : null, autocomplete: 'off', maxlength: x.type === 'number' ? null : 4000, required: x.id === 'name' });
        input.addEventListener('input', () => { current.dirty = true; clearError(input); });
        inputs[x.id] = { input, x, errId };
        return h('div', { class: `field${x.type === 'textarea' ? ' full' : ''}${x.type === 'checkbox' ? ' check' : ''}` },
          h('label', { for: id }, x.label, x.id === 'name' ? ' *' : ''), input, h('span', { class: 'field-error', id: errId, hidden: true }));
      }),
      h('div', { class: 'field full' }, errorBox,
        h('p', { class: 'help' }, 'The values the customer originally sent are kept in Google Sheets the first time you edit, and are never overwritten.'),
        h('div', { class: 'row' },
          h('button', { class: 'btn primary', type: 'submit' }, 'Save details'),
          h('button', { class: 'btn', type: 'button', onclick: () => { if (current.dirty && !confirm('Discard your changes?')) return; current.editing = false; renderDetails(); els.modal.querySelector('#enq-edit')?.focus(); } }, 'Cancel'))));
    function clearError(input) { input.removeAttribute('aria-invalid'); const s = document.getElementById(`${input.id}-err`); if (s) { s.hidden = true; s.textContent = ''; } }
    function setError(item, msg) {
      const s = document.getElementById(item.errId); s.textContent = msg; s.hidden = false;
      item.input.setAttribute('aria-invalid', 'true'); item.input.setAttribute('aria-describedby', item.errId);
    }
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      errorBox.hidden = true;
      const changes = {};
      let firstBad = null;
      for (const [id, item] of Object.entries(inputs)) {
        clearError(item.input);
        let v = item.x.type === 'checkbox' ? item.input.checked : item.input.value.trim();
        if (item.x.type === 'number' && v !== '') v = Number(v);
        const msg = id === 'name' && !v ? 'Enter the customer’s name.'
          : (id === 'email' || item.x.type === 'email') && v && !/^[^\s@?&%#]+@[^\s@.?&%#]+(?:\.[^\s@.?&%#]+)+$/.test(v) ? 'Enter a valid email address, e.g. name@company.com.'
          : id === 'phone' && v && !/^(?:(?:\+91|91|0)?[6-9]\d{9}|\+\d{8,15})$/.test(String(v).replace(/[\s()-]/g, '')) ? 'Enter a 10-digit mobile number, or an international number starting with +.'
          : id === 'pincode' && v && !/^[1-9][0-9]{5}$/.test(v) ? 'Enter a 6-digit PIN code.'
          : item.x.type === 'number' && v !== '' && !Number.isFinite(v) ? 'Enter a number.' : '';
        if (msg) { setError(item, msg); firstBad = firstBad || item.input; continue; }
        const old = item.x.value == null ? (item.x.type === 'checkbox' ? false : '') : item.x.value;
        if (v !== old) changes[id] = v;
      }
      if (firstBad) { firstBad.focus(); return; }
      if (!Object.keys(changes).length) { current.editing = false; renderDetails(); toast('No changes to save'); return; }
      const btn = form.querySelector('[type=submit]'); btn.disabled = true; btn.textContent = 'Saving…';
      try {
        const r = await api('PATCH', `/api/admin/enquiries/${encodeURIComponent(e.enquiryId)}`, { revision: current.revision, fields: changes });
        current.editing = false; current.dirty = false;
        replace(r.enquiry); refreshOne(e.enquiryId);
        toast('Customer details saved');
        els.modal.querySelector('#enq-edit')?.focus();
      } catch (err) {
        btn.disabled = false; btn.textContent = 'Save details'; btn.focus();
        errorBox.hidden = false;
        errorBox.replaceChildren(err.message, ' ');
        if (err.status === 409) errorBox.append(h('button', { class: 'btn sm', type: 'button', onclick: () => { current.editing = false; current.dirty = false; refreshOne(e.enquiryId).then(renderDetails); } }, 'Reload enquiry (your edits will be lost)'));
        toast(err.message, true);
      }
    });
    return form;
  }

  /* ---------------- export ---------------- */
  async function exportCsv() {
    const btn = els.export; btn.disabled = true; btn.textContent = 'Preparing…';
    try {
      const r = await window.adminFetch(`/api/admin/enquiries/export.csv?${query()}`);
      if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || `Export failed (${r.status})`); }
      const blob = await r.blob();
      const name = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') || '')?.[1] || 'enquiries.csv';
      const url = URL.createObjectURL(blob);
      const a = h('a', { href: url, download: name, hidden: true }); document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      toast('CSV downloaded – open it with Excel or Google Sheets');
    } catch (e) { toast(e.message, true); }
    finally { btn.disabled = false; btn.textContent = '⬇ Export CSV'; }
  }

  /* ---------------- manage statuses ---------------- */
  async function manageStatuses(opener) {
    if (!built) build();
    lastFocus = opener; current = null;
    let names;
    try { const { doc } = await window.AdminUI.loadDoc('admin-settings'); names = [...(doc.published.enquiryStatuses || [])]; }
    catch (e) { toast(e.message, true); return; }
    const errorBox = h('p', { class: 'field-error', role: 'alert', hidden: true });
    const ul = h('ol', { class: 'enq-status-list' });
    const draw = (focusIndex) => {
      ul.replaceChildren(...names.map((n, i) => {
        const locked = i === 0;
        const input = h('input', { type: 'text', value: n, maxlength: 40, id: `enq-status-${i}`, readonly: locked, 'aria-label': `Status ${i + 1}${locked ? ' (fixed)' : ''}` });
        input.addEventListener('input', () => { names[i] = input.value; });
        return h('li', {}, input,
          locked ? h('span', { class: 'muted small' }, 'First status for every new enquiry – cannot be changed') : [
            h('button', { class: 'btn sm', type: 'button', 'aria-label': `Move ${n || 'status'} up`, disabled: i === 1, onclick: () => { [names[i - 1], names[i]] = [names[i], names[i - 1]]; draw(i - 1); } }, '↑'),
            h('button', { class: 'btn sm', type: 'button', 'aria-label': `Move ${n || 'status'} down`, disabled: i === names.length - 1, onclick: () => { [names[i + 1], names[i]] = [names[i], names[i + 1]]; draw(i + 1); } }, '↓'),
            h('button', { class: 'btn sm danger', type: 'button', 'aria-label': `Remove ${n || 'status'}`, onclick: () => {
              const used = counts[n];
              if (used && !confirm(`${used} enquir${used === 1 ? 'y has' : 'ies have'} the status “${n}”. They keep it, but you will not be able to choose it again. Remove it from the list?`)) return;
              names.splice(i, 1); draw(Math.min(i, names.length - 1));
            } }, 'Remove')]);
      }));
      if (focusIndex != null) ul.querySelector(`#enq-status-${focusIndex}`)?.focus();
    };
    draw();
    const save = async (ev) => {
      ev.preventDefault();
      errorBox.hidden = true;
      const btn = ev.submitter || form.querySelector('[type=submit]'); btn.disabled = true;
      try {
        const r = await docs.publish('admin-settings', { enquiryStatuses: names.map((n) => n.trim()) });
        statuses = r.published.enquiryStatuses;
        toast(r.sync && !r.sync.ok && !r.sync.skipped ? `Statuses saved. ${r.sync.message}` : 'Statuses saved', r.sync && !r.sync.ok && !r.sync.skipped);
        closeModal(); fillStatusFilter(); render();
      } catch (e) { errorBox.textContent = e.message; errorBox.hidden = false; btn.disabled = false; }
    };
    const form = h('form', { class: 'enq-status-form', onsubmit: save },
      h('p', { class: 'help' }, 'These are the steps an enquiry can be in. Use ↑ ↓ to change the order shown in the lists. Renaming a status does not change enquiries that already have the old name – they keep it until you pick a new status.'),
      ul,
      h('button', { class: 'btn', type: 'button', disabled: names.length >= 20, onclick: () => { if (names.length >= 20) return; names.push(''); draw(names.length - 1); } }, '+ Add status'),
      errorBox);
    els.modal.replaceChildren(h('div', { class: 'modal-card enq-card enq-status-card' },
      h('header', {}, h('h2', { id: 'enq-modal-title', tabindex: '-1' }, 'Manage enquiry statuses'), h('button', { class: 'btn', type: 'button', 'aria-label': 'Close', onclick: closeModal }, '✕')),
      h('div', { class: 'enq-detail' }, form),
      h('footer', {}, h('button', { class: 'btn', type: 'button', onclick: closeModal }, 'Cancel'), h('button', { class: 'btn primary', type: 'button', onclick: (ev) => save({ preventDefault() {}, submitter: ev.currentTarget }) }, 'Save statuses'))));
    els.modal.hidden = false;
    els.modal.querySelector('h2').focus();
  }

  window.AdminEnquiries = { reload: () => load(), open: async (id) => { window.AdminTabs?.show('enquiries'); try { const r = await api('GET', `/api/admin/enquiries/${encodeURIComponent(id)}`); statuses = r.statuses || statuses; openDetails(r.enquiry); } catch (e) { toast(e.message, true); } } };
  onTab('enquiries', () => load());
  if (window.AdminTabs && window.AdminTabs.current() === 'enquiries') load();
})();
