'use strict';
/* Shared helpers for dashboard sections (window.AdminUI). Loaded after auth-client.js. */
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /** JSON API call through the CSRF-protected admin fetch. Throws Error(message) on failure. */
  async function api(method, url, body) {
    const init = { method, headers: {} };
    if (body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    const r = await window.adminFetch(url, init);
    const type = r.headers.get('content-type') || '';
    const data = type.includes('json') ? await r.json().catch(() => ({})) : await r.text();
    if (!r.ok) throw Object.assign(new Error((data && data.error) || `Request failed (${r.status})`), { status: r.status });
    return data;
  }

  function toast(msg, err) {
    const t = document.querySelector('#toast'); t.textContent = msg; t.className = `toast show${err ? ' err' : ''}`;
    t.setAttribute('role', err ? 'alert' : 'status');
    clearTimeout(toast._t); toast._t = setTimeout(() => (t.className = 'toast'), err ? 5000 : 2600);
  }

  /** h('button', { class: 'btn', onclick }, 'Text', childNode) – safe DOM builder (text is never parsed as HTML). */
  function h(tag, attrs = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'selected' || k === 'required') el[k] = !!v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return el;
  }

  /** Draft/publish documents (see dashboard/lib/store.js). */
  const docs = {
    load: (name) => api('GET', `/api/admin/docs/${name}`),
    saveDraft: (name, value) => api('PUT', `/api/admin/docs/${name}/draft`, { value }),
    discard: (name) => api('DELETE', `/api/admin/docs/${name}/draft`),
    reset: (name) => api('POST', `/api/admin/docs/${name}/reset`),
    publish: (name, value) => api('POST', `/api/admin/docs/${name}/publish`, value === undefined ? {} : { value }),
  };

  /**
   * Standard action bar: Save draft · Preview · Publish · Cancel changes · Reset to default.
   * handlers: { collect(): value, apply(value), preview?(value), name, labels? }
   * Returns { setStatus(text, kind), refresh(doc) }.
   */
  function publishBar(container, handlers) {
    const status = h('p', { class: 'publish-status', role: 'status', 'aria-live': 'polite' });
    const run = (label, fn) => async (e) => {
      const btn = e.currentTarget; btn.disabled = true;
      try { await fn(); } catch (err) { setStatus(err.message, 'err'); toast(err.message, true); } finally { btn.disabled = false; }
    };
    const setStatus = (text, kind = '') => { status.textContent = text; status.className = `publish-status ${kind}`; };
    const describe = (doc) => {
      const when = doc.publishedAt ? `Last published ${new Date(doc.publishedAt).toLocaleString()}.` : 'Not published from the dashboard yet.';
      setStatus(`${doc.hasDraft ? 'You have an unpublished draft. ' : ''}${when}${doc.sync && !doc.sync.ok && !doc.sync.skipped ? ` ⚠ ${doc.sync.message}` : ''}`, doc.hasDraft ? 'warn' : '');
    };
    const bar = h('div', { class: 'publish-bar' },
      h('button', { class: 'btn', type: 'button', onclick: run('save', async () => { await docs.saveDraft(handlers.name, handlers.collect()); setStatus('Draft saved. The website has not changed yet.', 'warn'); toast('Draft saved'); }) }, 'Save draft'),
      handlers.preview ? h('button', { class: 'btn', type: 'button', onclick: run('preview', async () => handlers.preview(handlers.collect())) }, 'Preview') : null,
      h('button', { class: 'btn primary', type: 'button', onclick: run('publish', async () => {
        const r = await docs.publish(handlers.name, handlers.collect());
        handlers.apply(r.published);
        setStatus(`${r.sync.message} Use "Publish to GitHub" to update the live website.`, r.sync.ok || r.sync.skipped ? 'ok' : 'warn');
        toast('Published');
      }) }, handlers.labels?.publish || 'Publish changes'),
      h('button', { class: 'btn', type: 'button', onclick: run('cancel', async () => {
        if (!confirm('Discard unpublished changes and go back to the published version?')) return;
        await docs.discard(handlers.name); const doc = await docs.load(handlers.name); handlers.apply(doc.published); describe(doc); toast('Changes cancelled');
      }) }, 'Cancel changes'),
      handlers.noReset ? null : h('button', { class: 'btn danger', type: 'button', onclick: run('reset', async () => {
        if (!confirm('Replace your draft with the default settings? The website changes only when you publish.')) return;
        const r = await docs.reset(handlers.name); handlers.apply(r.draft); setStatus('Defaults loaded as a draft. Publish to apply them.', 'warn');
      }) }, 'Reset to default'),
    );
    container.append(bar, status);
    return { setStatus, refresh: describe, element: bar };
  }

  /** Loads a document and returns the value to edit (draft if present, else published). */
  async function loadDoc(name) { const doc = await docs.load(name); return { doc, value: doc.hasDraft ? doc.draft : doc.published }; }

  /** Uploads a public marketing image (existing /api/upload) and returns its site-relative path. */
  async function uploadImage(file) {
    if (file.size > 8 * 1024 * 1024) throw new Error('Image is larger than 8 MB – please compress it first');
    const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
    return (await api('POST', '/api/upload', { filename: file.name, dataUrl })).path;
  }
  const previewUrl = (p) => (p ? (/^https?:/.test(p) ? p : `/preview/${p}`) : '');
  const money = (n, currency = 'INR') => (Number.isFinite(Number(n)) ? new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: 2 }).format(Number(n)) : '—');
  const onTab = (tab, fn) => document.addEventListener('admin:tab', (e) => { if (e.detail === tab) fn(); });

  window.AdminUI = { esc, api, toast, h, docs, publishBar, loadDoc, uploadImage, previewUrl, money, onTab };
})();
