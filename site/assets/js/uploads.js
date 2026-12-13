/* uploads.js – reference files for the enquiry form (JPG/PNG/PDF, up to 15 MB each, max 5).
 * Mounts into the form's file field (StationeryEnquiryForm.onFileField). Each file uploads right after it is chosen,
 * with a progress bar, to the private dashboard gateway (never to this website); the enquiry then sends only the
 * returned upload ids. Files reach the shop's private Google Drive after the enquiry is saved. */
(function () {
  'use strict';
  const form = window.StationeryEnquiryForm;
  if (!form) return;
  const EXT = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', pdf: 'application/pdf' };
  const ACCEPT = '.jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf';
  const REUSE_MS = 100 * 60 * 1000; // server keeps staged files for 2 hours
  let settings = { enabled: false }, base = '', token = null, tokenAt = 0, field = null, box = null, uid = 0, active = 0;
  const items = [];          // { key, name, size, type, file, status: queued|uploading|done|error|sent|failed-transfer, progress, uploadId, checksum, error, xhr }
  const session = new Map(); // name|size|lastModified → { uploadId, checksum, at } (reuse within this visit)

  const el = (tag, attrs = {}, ...children) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v === true ? '' : String(v));
    }
    children.forEach((c) => c != null && n.append(c));
    return n;
  };
  const size = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
  const limitMb = () => Math.round((settings.maxBytes || 15728640) / 1048576);
  const maxFiles = () => settings.maxFiles || 5;
  const live = () => items;

  function typeOf(file) {
    const ext = (/\.([a-z0-9]+)$/i.exec(file.name || '') || [])[1];
    const mime = EXT[(ext || '').toLowerCase()];
    if (!mime) return '';
    // Some phones send no type; when they do, it must agree with the extension.
    if (file.type && file.type !== mime && !(mime === 'image/jpeg' && file.type === 'image/jpg')) return '';
    return mime;
  }

  function add(fileList) {
    const notes = [];
    // Files already sent belong to the previous enquiry: choosing new files starts a fresh set.
    if (items.some((i) => i.status === 'sent')) items.splice(0);
    for (const file of Array.from(fileList || [])) {
      const type = typeOf(file);
      if (live().length >= maxFiles()) { notes.push(`You can attach up to ${maxFiles()} files.`); break; }
      if (!type) { notes.push(`“${file.name}” is not a JPG, PNG or PDF file.`); continue; }
      if (!file.size) { notes.push(`“${file.name}” is empty.`); continue; }
      if (file.size > (settings.maxBytes || 15728640)) { notes.push(`“${file.name}” is ${size(file.size)}. Files must be ${limitMb()} MB or smaller.`); continue; }
      const key = `${file.name}|${file.size}|${file.lastModified}`;
      if (live().some((i) => i.key === key)) { notes.push(`“${file.name}” is already added.`); continue; }
      const known = session.get(key);
      const item = { id: ++uid, key, name: file.name, size: file.size, type, file, status: 'queued', progress: 0 };
      if (known && Date.now() - known.at < REUSE_MS) Object.assign(item, { status: 'done', progress: 100, uploadId: known.uploadId, checksum: known.checksum });
      items.push(item);
    }
    setError(notes.join(' '));
    draw(); pump();
  }

  function pump() {
    while (active < 2) {
      const next = items.find((i) => i.status === 'queued');
      if (!next) return;
      send(next);
    }
  }
  async function freshToken() {
    if (!token || Date.now() - tokenAt > 25 * 60 * 1000) { token = await window.StationeryEnquiryForm.refreshToken?.(); tokenAt = Date.now(); }
    const wait = 2000 - (Date.now() - tokenAt); // the server rejects forms used within 1.5 s
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    return token;
  }
  async function send(item, retried = false) {
    active++; item.status = 'uploading'; item.progress = 0; item.error = ''; draw();
    let result;
    try {
      const t = await freshToken();
      result = await new Promise((resolve) => {
        const xhr = item.xhr = new XMLHttpRequest();
        xhr.open('POST', `${base}/api/public/uploads`);
        xhr.timeout = 10 * 60 * 1000;
        xhr.setRequestHeader('Content-Type', item.type);
        xhr.setRequestHeader('X-File-Name', encodeURIComponent(item.name));
        xhr.setRequestHeader('X-Upload-Token', t || '');
        xhr.upload.onprogress = (e) => { if (e.lengthComputable) { item.progress = Math.min(99, Math.round((e.loaded / e.total) * 100)); drawItem(item); } };
        xhr.onload = () => { let body = {}; try { body = JSON.parse(xhr.responseText); } catch { /* not JSON */ } resolve({ status: xhr.status, body }); };
        xhr.onerror = () => resolve({ status: 0, body: {} });
        xhr.ontimeout = () => resolve({ status: 0, body: {} });
        xhr.onabort = () => resolve({ aborted: true });
        xhr.send(item.file);
      });
    } catch { result = { status: 0, body: {} }; }
    active--; item.xhr = null;
    if (result.aborted) { pump(); return; }
    if (result.status === 201 && result.body.uploadId) {
      const dupe = live().find((i) => i !== item && i.checksum && i.checksum === result.body.checksum);
      Object.assign(item, { status: 'done', progress: 100, uploadId: result.body.uploadId, checksum: result.body.checksum });
      session.set(item.key, { uploadId: item.uploadId, checksum: item.checksum, at: Date.now() });
      if (dupe) { items.splice(items.indexOf(item), 1); setError(`“${item.name}” is the same file as “${dupe.name}”, so it was added only once.`); }
    } else if (result.status === 400 && !retried && /verification|expired/i.test(result.body.error || '')) {
      token = null; send(item, true); return;
    } else {
      item.status = 'error';
      item.error = result.status === 0 ? 'Upload failed – check your internet connection and press Retry.' : result.body.error || 'Upload failed. Press Retry.';
    }
    draw(); pump();
  }

  function remove(item) {
    if (item.xhr) item.xhr.abort();
    items.splice(items.indexOf(item), 1);
    setError(''); draw();
    box?.querySelector('.uf-pick')?.focus();
  }
  function setError(message) {
    const err = box?.querySelector('.ef-error'), pick = box?.querySelector('.uf-pick');
    if (!err) return;
    err.textContent = message || ''; err.hidden = !message;
    box.closest('.ef-field')?.classList.toggle('has-error', !!message);
    if (pick) { if (message) pick.setAttribute('aria-invalid', 'true'); else pick.removeAttribute('aria-invalid'); }
  }

  const STATUS = {
    queued: () => 'Waiting…', uploading: (i) => `Uploading ${i.progress}%`, done: () => 'Ready to send',
    error: (i) => i.error, sent: () => 'Sent with your enquiry', 'failed-transfer': () => 'Not attached yet – press “Retry upload” below.',
  };
  function drawItem(item) {
    const row = box?.querySelector(`.uf-item[data-id="${item.id}"]`);
    if (!row) return;
    row.className = `uf-item is-${item.status}`;
    row.querySelector('.uf-state').textContent = `${size(item.size)} · ${STATUS[item.status](item)}`;
    const bar = row.querySelector('progress');
    bar.value = item.status === 'done' || item.status === 'sent' ? 100 : item.progress;
    bar.hidden = !['queued', 'uploading'].includes(item.status);
    row.querySelector('.uf-retry').hidden = item.status !== 'error';
  }
  function draw() {
    if (!box) return;
    const list = box.querySelector('.uf-list');
    if (!list) return;
    list.replaceChildren(...items.map((item) => {
      const row = el('li', { class: 'uf-item', 'data-id': item.id },
        el('span', { class: 'uf-icon', 'aria-hidden': 'true', text: item.type === 'application/pdf' ? 'PDF' : 'IMG' }),
        el('div', { class: 'uf-meta' }, el('span', { class: 'uf-name', text: item.name }), el('span', { class: 'uf-state' }),
          el('progress', { max: 100, value: 0, 'aria-label': `Upload progress for ${item.name}` })),
        el('button', { type: 'button', class: 'uf-btn uf-retry', text: 'Retry', 'aria-label': `Retry uploading ${item.name}`, onclick: () => send(item) }),
        el('button', { type: 'button', class: 'uf-btn uf-remove', 'aria-label': `Remove ${item.name}`, title: 'Remove', text: '×', onclick: () => remove(item) }));
      return row;
    }));
    items.forEach(drawItem);
    const count = box.querySelector('.uf-count');
    if (count) count.textContent = live().length ? `${live().length} of ${maxFiles()} files` : '';
    const pick = box.querySelector('.uf-pick');
    if (pick) pick.disabled = live().length >= maxFiles();
  }

  function mount(container, f) {
    field = f; box = container;
    container.querySelector('.uf-widget')?.remove();
    const note = container.querySelector('.file-field-note');
    if (!settings.enabled) { if (note) note.hidden = false; return; }
    if (note) note.hidden = true;
    const id = `ef-${f.id}`;
    const input = el('input', { type: 'file', id: `${id}-input`, class: 'uf-input', multiple: true, accept: settings.accept || ACCEPT, tabindex: '-1', 'aria-hidden': 'true' });
    input.addEventListener('change', () => { add(input.files); input.value = ''; });
    const hint = el('small', { class: 'uf-hint', id: `${id}-hint`, text: `JPG, PNG or PDF · up to ${limitMb()} MB each · max ${maxFiles()} files. On a phone you can take a photo.` });
    const pick = el('button', { type: 'button', class: 'btn btn-outline uf-pick', id, 'aria-describedby': `${id}-hint ${id}-err`, onclick: () => input.click() }, '📎 Choose files');
    const widget = el('div', { class: 'uf-widget' },
      el('div', { class: 'uf-drop' }, pick, el('span', { class: 'uf-or', text: 'or drag files here' }), input),
      hint, el('p', { class: 'uf-count', 'aria-live': 'polite' }), el('ul', { class: 'uf-list', 'aria-live': 'polite', 'aria-label': 'Chosen files' }));
    const err = container.querySelector('.ef-error');
    container.insertBefore(widget, err);
    const drop = widget.querySelector('.uf-drop');
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('is-over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
    drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('is-over'); add(e.dataTransfer?.files); });
    draw();
  }

  window.StationeryUploads = {
    /** Upload ids to send with the enquiry. Files already sent with a saved enquiry are not sent again; files that
     * failed to reach Drive are (same ids + same retry key = "Retry upload" re-sends only the missing files). */
    getUploadIds: () => (settings.enabled ? live().filter((i) => i.uploadId && i.status !== 'sent').map((i) => i.uploadId) : []),
    /** '' when the files are ready; otherwise a message (shown inline) explaining what to do. */
    check() {
      if (!settings.enabled || !box || !box.isConnected) return '';
      let message = '';
      if (live().some((i) => i.status === 'queued' || i.status === 'uploading')) message = 'Please wait until your files finish uploading.';
      else if (live().some((i) => i.status === 'error')) message = 'Some files could not be uploaded. Press Retry, or remove them.';
      else if (field?.required && !live().some((i) => i.uploadId)) message = `${field.label} is required. Please choose at least one file.`;
      setError(message);
      return message;
    },
    mount, reset() { items.splice(0); setError(''); draw(); },
  };

  document.addEventListener('stationery:upload-config', (e) => {
    const d = e.detail || {}, was = settings.enabled;
    settings = d.uploads && d.uploads.enabled ? d.uploads : { enabled: false };
    base = d.base || ''; if (d.token) { token = d.token; tokenAt = d.tokenAt || Date.now(); }
    // Token refreshes also fire this event: rebuild the widget only when needed, so focus is not lost.
    if (box && box.isConnected && field && (was !== settings.enabled || !box.querySelector('.uf-widget'))) mount(box, field);
  });
  // After a save: mark files as sent, or show which ones still need "Retry upload" (the same ids are re-sent).
  document.addEventListener('stationery:submitted', (e) => {
    const results = (e.detail && e.detail.attachments) || [];
    const sending = live().filter((i) => i.uploadId && i.status !== 'sent');
    if (results.every((r) => r.ok)) sending.forEach((i) => { i.status = 'sent'; });
    else sending.forEach((i) => { const r = results.find((x) => x.name === i.name); i.status = r && !r.ok ? 'failed-transfer' : 'done'; });
    draw();
  });
  form.onFileField(mount);
  const ctx = form.uploadContext;
  if (ctx) document.dispatchEvent(new CustomEvent('stationery:upload-config', { detail: ctx }));
})();
