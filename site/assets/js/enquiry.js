/* Enquiry form: renders the owner-configured fields (data/form.json, Dashboard → Enquiry Form Settings),
 * validates them with the same rules as the server, and submits enquiries online. WhatsApp/email stay independent (main.js). */
(function () {
  'use strict';
  const STATES = ['Andaman and Nicobar Islands', 'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chandigarh', 'Chhattisgarh',
    'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jammu and Kashmir', 'Jharkhand', 'Karnataka',
    'Kerala', 'Ladakh', 'Lakshadweep', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Puducherry', 'Punjab',
    'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal'];
  // Built-in form used when data/form.json cannot be loaded, so the site never breaks. Mirrors the dashboard defaults.
  const DEFAULT_FORM = { version: 1, requireContact: true, fields: [
    { id: 'name', label: 'Your name', type: 'text', required: true, maxLength: 150 },
    { id: 'company', label: 'Company name', type: 'text', required: false, maxLength: 200 },
    { id: 'email', label: 'Email address', type: 'email', required: false, validation: 'email', maxLength: 254 },
    { id: 'phone', label: 'Mobile number', type: 'phone', required: false, validation: 'indian_mobile', maxLength: 20 },
    { id: 'pincode', label: 'PIN code', type: 'text', required: false, validation: 'indian_pincode', maxLength: 10 },
    { id: 'city', label: 'City', type: 'text', required: false, maxLength: 100 },
    { id: 'state', label: 'State', type: 'dropdown', required: false, options: STATES },
    { id: 'message', label: 'Requirements / notes', type: 'textarea', required: false, maxLength: 4000, placeholder: 'Delivery timeline, branding, packing, etc.' },
    { id: 'attachments', label: 'Reference images or PDF', type: 'file', required: false, help: 'Optional. Photos or PDFs of the products you need.' },
  ] };
  // Same rules as dashboard/lib/validation.js (keep identical).
  const PATTERNS = {
    email: /^[^\s@?&%#]+@[^\s@.?&%#]+(?:\.[^\s@.?&%#]+)+$/,
    indian_mobile: /^(?:\+91|91|0)?[6-9]\d{9}$/,
    international_phone: /^\+\d{8,15}$/,
    phone: /^\+?\d{6,15}$/,
    indian_pincode: /^[1-9][0-9]{5}$/,
    number: /^-?\d+(?:\.\d+)?$/,
  };
  const DEFAULT_MAX = { text: 200, textarea: 4000, email: 254, phone: 20 };
  const AUTOCOMPLETE = { name: 'name', company: 'organization', email: 'email', phone: 'tel', pincode: 'postal-code', city: 'address-level2', state: 'address-level1' };

  /** Returns { value, error } for one field. value is '' / null / false when empty. */
  function check(field, raw) {
    const label = field.label;
    if (field.type === 'checkbox') return field.required && raw !== true ? { error: `Please tick “${label}”.` } : { value: raw === true };
    if (field.type === 'number') {
      const s = String(raw ?? '').trim();
      if (!s) return field.required ? { error: `${label} is required.` } : { value: null };
      if (!PATTERNS.number.test(s) || s.length > 30) return { error: `${label} must be a number (digits only).` };
      const n = Number(s);
      if (field.min != null && n < field.min) return { error: `${label} must be at least ${field.min}.` };
      if (field.max != null && n > field.max) return { error: `${label} must be at most ${field.max}.` };
      return { value: n };
    }
    let v = String(raw ?? '').trim();
    if (!v) return field.required ? { error: `${label} is required.` } : { value: '' };
    const max = field.maxLength || DEFAULT_MAX[field.type] || 200;
    if (v.length > max) return { error: `${label} must be at most ${max} characters.` };
    if (field.minLength && v.length < field.minLength) return { error: `${label} must be at least ${field.minLength} characters.` };
    if (field.type === 'dropdown') return (field.options || []).includes(v) ? { value: v } : { error: `Choose an option for ${label}.` };
    const rule = field.type === 'email' ? 'email' : field.validation || (field.type === 'phone' ? 'phone' : '');
    if (rule === 'email') { v = v.toLowerCase(); if (!PATTERNS.email.test(v)) return { error: 'Enter a valid email address, e.g. name@company.com.' }; }
    if (rule === 'indian_mobile' || rule === 'international_phone' || rule === 'phone') {
      v = v.replace(/[\s()-]/g, '');
      if (!PATTERNS[rule].test(v)) return { error: rule === 'indian_mobile' ? 'Enter a valid 10-digit Indian mobile number, e.g. 98765 43210.' : rule === 'international_phone' ? 'Enter the number with country code, e.g. +14155550123.' : 'Enter a valid phone number.' };
    }
    if (rule === 'indian_pincode') { v = v.replace(/\s/g, ''); if (!PATTERNS.indian_pincode.test(v)) return { error: 'Enter a valid 6-digit PIN code, e.g. 400001.' }; }
    return { value: v };
  }

  const el = (tag, attrs = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v; else if (k === 'text') node.textContent = v; else node.setAttribute(k, v === true ? '' : String(v));
    }
    children.forEach((c) => c != null && node.append(c));
    return node;
  };
  const fileHooks = [];
  const activeFields = (config) => (config && Array.isArray(config.fields) ? config.fields : []).filter((f) => f && f.active !== false && !f.archived);

  /** Renders the form fields into container. opts.values = { id: value } to keep what the customer typed. */
  function render(container, config, opts = {}) {
    config = config && Array.isArray(config.fields) ? config : DEFAULT_FORM;
    const values = opts.values || {};
    const prefix = opts.prefix || 'ef';
    container.replaceChildren();
    container.dataset.formVersion = config.version;
    const note = container.ownerDocument.getElementById('ef-contact-note');
    if (note && container.id === 'enquiry-fields') note.hidden = config.requireContact === false;
    for (const f of activeFields(config)) {
      const id = `${prefix}-${f.id}`, helpId = `${id}-help`, errId = `${id}-err`;
      const wrap = el('div', { class: `ef-field ef-${f.type}`, 'data-field-id': f.id });
      const req = f.required ? [el('span', { class: 'ef-req', 'aria-hidden': 'true', text: ' *' }), el('span', { class: 'visually-hidden', text: ' (required)' })] : [];
      const help = f.help ? el('small', { class: 'ef-help', id: helpId, text: f.help }) : null;
      const err = el('p', { class: 'ef-error', id: errId, hidden: true });
      if (f.type === 'file') {
        const box = el('div', { class: 'file-field', 'data-field-id': f.id, role: 'group', 'aria-labelledby': `${id}-label` },
          el('span', { class: 'ef-label', id: `${id}-label` }, f.label, ...req), help,
          el('p', { class: 'file-field-note', text: 'Online file upload is being enabled. Meanwhile you can share files on WhatsApp or by email.' }), err);
        wrap.append(box); container.append(wrap);
        fileHooks.forEach((cb) => { try { cb(box, f); } catch (e) { console.error(e); } });
        continue;
      }
      let input;
      if (f.type === 'textarea') input = el('textarea', { rows: 3 });
      else if (f.type === 'dropdown') {
        input = el('select', {}, el('option', { value: '', text: f.required ? 'Choose one' : 'Choose one (optional)' }));
        (f.options || []).forEach((o) => input.append(el('option', { value: o, text: o })));
      } else if (f.type === 'checkbox') input = el('input', { type: 'checkbox' });
      else {
        const type = { email: 'email', phone: 'tel' }[f.type] || 'text';
        const mode = f.type === 'email' ? 'email' : f.type === 'phone' ? 'tel' : f.type === 'number' ? 'decimal' : f.validation === 'indian_pincode' ? 'numeric' : null;
        input = el('input', { type, inputmode: mode });
      }
      Object.assign(input, { id, name: f.id });
      input.dataset.fieldId = f.id;
      if (f.type !== 'checkbox' && f.type !== 'dropdown' && f.placeholder) input.placeholder = f.placeholder;
      if (f.maxLength && f.type !== 'checkbox' && f.type !== 'dropdown') input.maxLength = f.maxLength;
      if (AUTOCOMPLETE[f.id]) input.autocomplete = AUTOCOMPLETE[f.id];
      if (f.required) input.setAttribute('aria-required', 'true');
      if (help) input.setAttribute('aria-describedby', helpId);
      const v = values[f.id];
      if (f.type === 'checkbox') input.checked = v === true; else if (v != null) input.value = String(v);
      const label = el('label', { for: id, class: 'ef-label' }, f.label, ...req);
      const parts = f.type === 'checkbox' ? [el('div', { class: 'ef-check' }, input, label), help, err] : [label, input, help, err];
      wrap.append(...parts.filter(Boolean));
      container.append(wrap);
    }
  }
  const inputOf = (container, id) => container.querySelector(`[data-field-id="${CSS.escape(id)}"]:is(input, select, textarea)`);
  /** Raw values currently entered (used to keep them across re-renders). */
  function read(container, config) {
    const out = {};
    for (const f of activeFields(config)) { const i = inputOf(container, f.id); if (i) out[f.id] = f.type === 'checkbox' ? i.checked : i.value; }
    return out;
  }
  function setError(container, f, message) {
    const wrap = container.querySelector(`.ef-field[data-field-id="${CSS.escape(f.id)}"]`); if (!wrap) return;
    const err = wrap.querySelector('.ef-error'), input = inputOf(container, f.id);
    err.textContent = message || ''; err.hidden = !message;
    wrap.classList.toggle('has-error', !!message);
    if (!input) return;
    const ids = (input.getAttribute('aria-describedby') || '').split(' ').filter((x) => x && x !== err.id);
    if (message) { input.setAttribute('aria-invalid', 'true'); ids.push(err.id); } else input.removeAttribute('aria-invalid');
    if (ids.length) input.setAttribute('aria-describedby', ids.join(' ')); else input.removeAttribute('aria-describedby');
  }
  /** Validates every field; shows inline errors. Returns { fields, errors:[{field,message}] }. */
  function validate(container, config, { only } = {}) {
    const raw = read(container, config), fields = {}, errors = [];
    for (const f of activeFields(config)) {
      if (f.type === 'file' || (only && !only.includes(f.id))) continue;
      const r = check(f, raw[f.id]);
      setError(container, f, r.error);
      if (r.error) errors.push({ field: f, message: r.error });
      else if (r.value !== '' && r.value !== null) fields[f.id] = r.value;
    }
    if (!only && config.requireContact !== false && !fields.email && !fields.phone && !errors.length) {
      const target = activeFields(config).find((f) => f.id === 'email' || f.id === 'phone');
      if (target) { const message = 'Please give an email address or a mobile number so we can reply.'; setError(container, target, message); errors.push({ field: target, message }); }
    }
    return { fields, errors };
  }
  /** Filled fields as { label, value } pairs for WhatsApp/email messages. */
  function entries(container, config) {
    const raw = read(container, config);
    return activeFields(config).filter((f) => f.type !== 'file').map((f) => {
      const v = raw[f.id];
      return { id: f.id, label: f.label, value: f.type === 'checkbox' ? (v ? 'Yes' : '') : String(v ?? '').trim() };
    }).filter((e) => e.value);
  }

  const api = window.StationeryEnquiryForm = {
    DEFAULT_FORM, PATTERNS, check, render, read, validate, entries,
    config: DEFAULT_FORM, container: null, previewing: false,
    /** Attachments hook: cb(containerElement, field) runs whenever a file field is rendered (also for ones already on the page). */
    onFileField(cb) { fileHooks.push(cb); document.querySelectorAll('.file-field[data-field-id]').forEach((box) => { const f = activeFields(api.config).find((x) => x.id === box.dataset.fieldId); if (f) cb(box, f); }); },
    /** Re-renders the drawer form with a new config, keeping entered values. */
    apply(config) {
      if (!api.container || !config || !Array.isArray(config.fields)) return;
      const values = read(api.container, api.config);
      api.config = config; render(api.container, config, { values });
    },
    /** Dashboard live preview: renders a draft config and stops later network updates from replacing it. */
    preview(config) { api.previewing = true; api.config = config; if (api.container) render(api.container, config); },
  };

  window.StationeryEnquiry = {
    connect({ getItems }) {
      const $ = (s) => document.querySelector(s);
      const button = $('#submit-enquiry'), status = $('#submission-status'), form = $('#enquiry-form'), summary = $('#enquiry-error-summary');
      api.container = $('#enquiry-fields');
      let base = '', token = null, ready = false, busy = false, lastSavedPayload = null, pending = null;
      // Persist only a random retry key and a payload digest, never customer fields or credentials.
      try { pending = JSON.parse(sessionStorage.getItem('enquirySubmission')); } catch { /* new session */ }
      const say = (message) => { status.textContent = message; };
      const useConfig = (config) => { if (!api.previewing && config && Array.isArray(config.fields)) api.apply(config); };
      api.refreshToken = async () => { await loadConfig(); return token; };
      api.render(api.container, api.config);
      fetch('data/form.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).then(useConfig).catch(() => { /* built-in form stays */ });

      async function loadConfig() {
        const r = await fetch(`${base}/api/public/config`, { cache: 'no-store', credentials: 'omit' });
        if (!r.ok) throw new Error();
        const config = await r.json();
        token = config.token;
        if (config.form) useConfig(config.form);
        // File uploads (uploads.js): share the gateway address, the form token and the upload limits.
        api.uploadContext = { base, token, tokenAt: Date.now(), uploads: config.uploads || { enabled: false } };
        document.dispatchEvent(new CustomEvent('stationery:upload-config', { detail: api.uploadContext }));
        return config;
      }
      async function configure() {
        try {
          const settings = await fetch('data/integration.json', { cache: 'no-cache' });
          if (!settings.ok) throw new Error();
          base = (await settings.json()).apiBaseUrl || location.origin;
          const url = new URL(base);
          if (url.origin !== base || (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw new Error();
          const config = await loadConfig();
          ready = config.enquiriesEnabled === true;
          button.disabled = !ready;
          say(ready ? 'Submit securely, or contact us using WhatsApp or email.' : 'Online submission is not available yet. You can still use WhatsApp or email.');
        } catch { button.disabled = true; say('Online submission is unavailable. You can still use WhatsApp or email.'); }
      }
      function showSummary(errors) {
        summary.replaceChildren();
        if (!errors.length) { summary.hidden = true; return; }
        summary.append(el('p', { text: errors.length === 1 ? 'Please fix 1 problem:' : `Please fix ${errors.length} problems:` }));
        const ul = el('ul');
        errors.forEach(({ field, message }) => {
          const a = el('a', { href: `#ef-${field.id}`, text: message });
          a.addEventListener('click', (e) => { e.preventDefault(); focusField(field.id); });
          ul.append(el('li', {}, a));
        });
        summary.append(ul); summary.hidden = false;
      }
      const focusField = (id) => (inputOf(api.container, id) || api.container.querySelector(`.ef-field[data-field-id="${CSS.escape(id)}"] button`))?.focus();
      let retryButton = null;
      const showRetry = (show) => {
        if (show && !retryButton) {
          retryButton = el('button', { type: 'button', class: 'btn btn-outline uf-retry-all', text: 'Retry upload' });
          retryButton.addEventListener('click', () => form.requestSubmit());
          status.after(retryButton);
        }
        if (retryButton) retryButton.hidden = !show;
      };
      async function digest(text) {
        return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))).map((x) => x.toString(16).padStart(2, '0')).join('');
      }
      // Clear a field's error as soon as it becomes valid.
      const recheck = (e) => {
        const id = e.target.dataset?.fieldId;
        if (id && e.target.getAttribute('aria-invalid')) validate(api.container, api.config, { only: [id] });
      };
      api.container.addEventListener('change', recheck);
      api.container.addEventListener('input', recheck);
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (busy || !ready) return;
        const list = getItems();
        if (!list.length) return say('Add at least one product to your enquiry.');
        const { fields, errors } = validate(api.container, api.config);
        const fileField = activeFields(api.config).find((f) => f.type === 'file');
        const fileProblem = fileField && window.StationeryUploads?.check?.();
        if (fileProblem) errors.push({ field: fileField, message: fileProblem });
        showSummary(errors);
        if (errors.length) { focusField(errors[0].field.id); return say('Please correct the highlighted fields.'); }
        const items = list.map((item) => ({ productId: item.id, quantity: Number(item.qty), notes: '' }));
        if (items.some((i) => !Number.isSafeInteger(i.quantity) || i.quantity < 1 || i.quantity > 1000000)) return say('Enter a whole number of cartons (CTN), at least 1, for every product.');
        const attachments = window.StationeryUploads?.getUploadIds?.() || [];
        busy = true; button.disabled = true;
        try {
          const payload = JSON.stringify({ formVersion: api.config.version, fields, items, attachments });
          // Files already sent are not re-sent (uploads.js), so compare the details without them.
          const core = JSON.stringify({ formVersion: api.config.version, fields, items });
          if (core === lastSavedPayload && !attachments.length) return say('This enquiry has already been saved. Change the details to submit a new enquiry.');
          const hash = await digest(payload);
          if (!pending || pending.hash !== hash) pending = { key: crypto.randomUUID(), hash };
          try { sessionStorage.setItem('enquirySubmission', JSON.stringify(pending)); } catch { /* retry key still held in memory */ }
          say('Saving your enquiry…');
          const r = await fetch(`${base}/api/public/enquiries`, {
            method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...JSON.parse(payload), submissionKey: pending.key, token, website: $('#enq-website').value }),
            // Files are copied to Google Drive before the reply, so allow more time per attached file.
            signal: AbortSignal.timeout(35000 + 90000 * attachments.length),
          });
          const result = await r.json().catch(() => ({}));
          if (!r.ok) {
            if (r.status === 409 && result.code === 'FORM_OUTDATED') {
              // The owner changed the form: load the new one, keep what the customer typed, ask them to check and resend.
              await loadConfig().catch(() => {});
              throw new Error(result.error || 'The form has been updated. Please check your details and submit again.');
            }
            if (r.status === 400 && /verification|expired/.test(result.error || '')) await loadConfig().catch(() => {});
            throw new Error(result.error || 'The enquiry could not be saved.');
          }
          if (!result.enquiryId) throw new Error('The save could not be confirmed. Please retry.');
          summary.hidden = true;
          const failed = (result.attachments || []).filter((a) => !a.ok);
          if (failed.length) {
            // The enquiry IS saved. Keep the same retry key so "Retry upload" re-sends only the missing files.
            say(`Enquiry saved. Reference: ${result.enquiryId}. ${failed.length === 1 ? 'One file' : `${failed.length} files`} could not be attached (${failed.map((a) => a.name).join(', ')}). Press “Retry upload”, or send them on WhatsApp or by email.`);
          } else {
            lastSavedPayload = core;
            say(`Enquiry saved. Reference: ${result.enquiryId}.${result.attachments?.length ? ` ${result.attachments.length === 1 ? 'Your file was' : `All ${result.attachments.length} files were`} attached.` : ''} Thank you—we will contact you.`);
          }
          showRetry(failed.length > 0);
          document.dispatchEvent(new CustomEvent('stationery:submitted', { detail: { enquiryId: result.enquiryId, attachments: result.attachments || [] } }));
        } catch (err) { say(err.name === 'TimeoutError' || err.name === 'TypeError' ? 'The save could not be confirmed. Retry without changing your details to avoid duplicates.' : err.message); }
        finally { busy = false; button.disabled = !ready; }
      });
      configure();
    },
  };
})();
