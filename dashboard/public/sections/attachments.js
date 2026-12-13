/* sections/attachments.js – customer files (#attachments-root): list, search, preview and download.
 * Files stay in the private Google Drive folder; this page streams them through the local dashboard only.
 * window.AdminAttachments.open(enquiryId) shows the files for one enquiry (used by the Enquiries section). */
(function () {
  'use strict';
  const { h, api, toast, onTab } = window.AdminUI;
  const root = document.getElementById('attachments-root');
  if (!root) return;
  const TYPE = { 'image/jpeg': 'JPG image', 'image/png': 'PNG image', 'application/pdf': 'PDF' };
  const STATE = { Complete: 'Saved', Uploading: 'Uploading…', Failed: 'Failed' };
  let built = false, filter = { enquiryId: '', q: '', offset: 0 }, els = {}, lastFocus = null, searchTimer;

  const size = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
  const when = (iso) => { const d = new Date(iso); return iso && !Number.isNaN(d.getTime()) ? d.toLocaleString() : '—'; };
  const contentUrl = (a, download) => `/api/admin/attachments/${encodeURIComponent(a.attachmentId)}/content${download ? '?download=1' : ''}`;

  function build() {
    built = true;
    els.search = h('input', { type: 'search', id: 'att-search', placeholder: 'Customer, company, file name or enquiry ID', 'aria-describedby': 'att-search-help' });
    els.search.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { filter.q = els.search.value.trim(); filter.offset = 0; load(); }, 300); });
    els.chip = h('div', { class: 'att-filter', hidden: true });
    els.status = h('p', { class: 'muted', role: 'status', 'aria-live': 'polite' });
    els.body = h('tbody');
    els.more = h('div', { class: 'att-pager' });
    els.notice = h('div', { class: 'att-notice', hidden: true });
    root.append(
      h('div', { class: 'panel-head' }, h('div', {}, h('h1', {}, 'Attachments'),
        h('p', { class: 'muted' }, 'Photos and PDFs customers sent with their enquiries. They are stored privately in your Google Drive and are never on the public website.'))),
      els.notice,
      h('div', { class: 'card' },
        h('div', { class: 'toolbar' }, h('label', { for: 'att-search', class: 'att-search-label' }, 'Search'), els.search,
          h('button', { class: 'btn', type: 'button', onclick: () => load() }, '↻ Refresh')),
        h('small', { class: 'help', id: 'att-search-help' }, 'Search by customer name, company, file name or enquiry ID.'),
        els.chip, els.status,
        h('div', { class: 'table-wrap' }, h('table', { class: 'list att-table' },
          h('thead', {}, h('tr', {}, ['Enquiry ID', 'Customer', 'File name', 'Type', 'Size', 'Uploaded', 'Status', 'Actions'].map((t) => h('th', { scope: 'col' }, t)))),
          els.body)),
        els.more));
    els.modal = h('div', { class: 'modal att-modal', hidden: true, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'att-modal-title' });
    els.modal.addEventListener('click', (e) => { if (e.target === els.modal) close(); });
    els.modal.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') close();
      if (e.key === 'Tab') { // keep focus inside the dialog
        const f = [...els.modal.querySelectorAll('button, a[href], iframe')].filter((x) => !x.hidden);
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    });
    document.body.append(els.modal);
  }

  function showFilter() {
    els.chip.replaceChildren();
    els.chip.hidden = !filter.enquiryId;
    if (filter.enquiryId) els.chip.append(h('span', {}, 'Showing files for enquiry ', h('strong', {}, filter.enquiryId), ' '),
      h('button', { class: 'btn sm', type: 'button', onclick: () => { filter.enquiryId = ''; filter.offset = 0; load(); } }, 'Show all files'));
  }

  async function load() {
    if (!built) build();
    showFilter();
    els.status.textContent = 'Loading…';
    const params = new URLSearchParams();
    if (filter.enquiryId) params.set('enquiryId', filter.enquiryId);
    if (filter.q) params.set('q', filter.q);
    if (filter.offset) params.set('offset', String(filter.offset));
    try {
      const data = await api('GET', `/api/admin/attachments?${params}`);
      els.notice.hidden = data.uploadsEnabled !== false;
      els.notice.replaceChildren(h('p', {}, 'Customers cannot attach files at the moment because the private Google Drive folder is not set up yet. Files already received are still listed below. Whoever set up Google for you can follow the “Attachments” steps in docs/attachments.md (run setupDriveFolder once), then check Integrations → Verify Sheets connection.'));
      render(data);
    } catch (e) {
      els.body.replaceChildren(h('tr', {}, h('td', { colspan: 8, class: 'empty' }, e.status === 503 ? `${e.message} Attachments appear here once Google Sheets is connected (Integrations).` : e.message)));
      els.status.textContent = '';
      els.more.replaceChildren();
    }
  }

  function render(data) {
    const items = data.items || [];
    els.status.textContent = data.total ? `${data.total} file${data.total === 1 ? '' : 's'}${filter.q ? ` matching “${filter.q}”` : ''}.` : '';
    if (!items.length) {
      els.body.replaceChildren(h('tr', {}, h('td', { colspan: 8, class: 'empty' }, filter.q || filter.enquiryId ? 'No files match this search.' : 'No customer files yet. Files appear here after customers attach them to an enquiry.')));
    } else {
      els.body.replaceChildren(...items.map((a) => {
        const ok = a.state === 'Complete';
        return h('tr', {},
          h('td', { 'data-label': 'Enquiry' }, h('button', { class: 'link-btn', type: 'button', title: 'Show only this enquiry’s files', onclick: () => open(a.enquiryId) }, a.enquiryId)),
          h('td', { 'data-label': 'Customer' }, a.customerName || '—', a.companyName ? h('div', { class: 'muted small' }, a.companyName) : null),
          h('td', { 'data-label': 'File', class: 'att-name' }, a.originalName || a.fileName),
          h('td', { 'data-label': 'Type' }, TYPE[a.type] || a.type),
          h('td', { 'data-label': 'Size' }, size(a.size)),
          h('td', { 'data-label': 'Uploaded' }, when(a.uploadDate)),
          h('td', { 'data-label': 'Status' }, h('span', { class: `chip-status att-${String(a.state).toLowerCase()}`, title: a.error || '' }, STATE[a.state] || a.state || '—'),
            a.error && !ok ? h('div', { class: 'muted small' }, a.error) : null),
          h('td', { 'data-label': 'Actions', class: 'att-actions' }, ok ? [
            h('button', { class: 'btn sm', type: 'button', onclick: (e) => preview(a, e.currentTarget) }, 'Preview'),
            h('a', { class: 'btn sm', href: contentUrl(a, true), download: a.originalName || a.fileName }, 'Download'),
          ] : h('span', { class: 'muted small' }, 'Not available yet')));
      }));
    }
    els.more.replaceChildren(...[ // replaceChildren would print "null" for empty slots
      filter.offset ? h('button', { class: 'btn', type: 'button', onclick: () => { filter.offset = Math.max(0, filter.offset - 50); load(); } }, '← Newer') : null,
      data.nextOffset != null ? h('button', { class: 'btn', type: 'button', onclick: () => { filter.offset = data.nextOffset; load(); } }, 'Older →') : null].filter(Boolean));
  }

  function preview(a, opener) {
    lastFocus = opener || document.activeElement;
    const name = a.originalName || a.fileName, url = contentUrl(a, false);
    let body;
    if (a.type === 'application/pdf') {
      body = h('iframe', { class: 'att-pdf', src: url, title: `PDF preview: ${name}` });
    } else {
      body = h('img', { class: 'att-img', src: url, alt: `Customer image: ${name}` });
      body.addEventListener('error', () => body.replaceWith(h('p', { class: 'muted' }, 'This image could not be shown. Use Download instead.')));
    }
    els.modal.replaceChildren(h('div', { class: 'modal-card att-card' },
      h('header', {}, h('h2', { id: 'att-modal-title' }, name), h('button', { class: 'btn', type: 'button', 'aria-label': 'Close preview', onclick: close }, '✕')),
      h('div', { class: 'att-view' }, body),
      h('footer', {}, h('span', { class: 'muted small' }, `${a.enquiryId} · ${a.customerName || ''} · ${size(a.size)}`),
        h('a', { class: 'btn', href: url, target: '_blank', rel: 'noopener' }, 'Open in new tab'),
        h('a', { class: 'btn primary', href: contentUrl(a, true), download: name }, 'Download'))));
    els.modal.hidden = false;
    els.modal.querySelector('header button').focus();
  }
  function close() {
    if (els.modal.hidden) return;
    els.modal.hidden = true; els.modal.replaceChildren();
    if (lastFocus && lastFocus.isConnected) lastFocus.focus();
  }

  /** Shows the attachments of one enquiry (switches to this tab). */
  function open(enquiryId) {
    filter = { enquiryId: String(enquiryId || ''), q: '', offset: 0 };
    if (els.search) els.search.value = '';
    if (window.AdminTabs && window.AdminTabs.current() !== 'attachments') window.AdminTabs.show('attachments'); // fires admin:tab → load()
    else load();
  }
  window.AdminAttachments = { open, reload: load };
  onTab('attachments', load);
  if (window.AdminTabs && window.AdminTabs.current() === 'attachments') load();
})();
