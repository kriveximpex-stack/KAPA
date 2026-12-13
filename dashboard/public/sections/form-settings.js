/* sections/form-settings.js – Enquiry Form Settings (#form-settings-root). Draft/publish document 'form' (dashboard/features/enquiry-form.js). */
(function () {
  'use strict';
  const { h, toast, publishBar, loadDoc, onTab } = window.AdminUI;
  const root = document.getElementById('form-settings-root');
  if (!root) return;
  const TYPES = { text: 'Short text', textarea: 'Long text (paragraph)', number: 'Number', email: 'Email address', phone: 'Phone number', dropdown: 'Dropdown list', checkbox: 'Tick box (yes/no)', file: 'File upload' };
  const RULES = { '': 'No extra check', email: 'Email address', indian_mobile: 'Indian mobile number (10 digits)', international_phone: 'International phone (+country code)', indian_pincode: 'Indian PIN code (6 digits)' };
  const RULE_TYPES = { email: ['email', 'text'], indian_mobile: ['phone', 'text'], international_phone: ['phone', 'text'], indian_pincode: ['text'] };
  // Built-in fields are stored in their own spreadsheet columns, so their type and check are limited (the server enforces the same rules).
  const CORE = { name: ['text'], company: ['text'], email: ['email'], phone: ['phone'], pincode: ['text'], city: ['text', 'dropdown'], state: ['dropdown', 'text'], message: ['textarea', 'text'], attachments: ['file'] };
  const CORE_RULES = { email: ['email'], phone: ['indian_mobile', 'international_phone'], pincode: ['indian_pincode'] };
  const LENGTH_TYPES = ['text', 'textarea', 'email', 'phone'];
  let state = null, bar = null, frame = null, built = false, publishedIds = new Set(), open = null, tmp = 0;

  const isCore = (f) => Object.prototype.hasOwnProperty.call(CORE, f.id);
  const allowedTypes = (f) => (isCore(f) ? CORE[f.id] : Object.keys(TYPES).filter((t) => t !== 'file'));
  const allowedRules = (f) => (isCore(f) ? CORE_RULES[f.id] || [''] : Object.keys(RULES).filter((r) => !r || RULE_TYPES[r].includes(f.type)));
  const visible = () => state.fields.filter((f) => !f.archived);
  const collect = () => { const v = JSON.parse(JSON.stringify(state)); v.fields.forEach((f, i) => { f.order = i; }); return v; };

  /* ---------- Live preview (the real website renderer inside /preview/) ---------- */
  let timer;
  const changed = () => { clearTimeout(timer); timer = setTimeout(renderPreview, 200); };
  function renderPreview() {
    const win = frame && frame.contentWindow;
    if (!win || !win.StationeryEnquiryForm || !state) return;
    win.StationeryEnquiryForm.preview(collect());
    const drawer = win.document.getElementById('enquiry-drawer');
    if (drawer && !drawer.classList.contains('open')) {
      drawer.classList.add('open'); drawer.setAttribute('aria-hidden', 'false');
      const panel = drawer.querySelector('.drawer-panel'), form = win.document.getElementById('enquiry-form');
      if (panel && form) panel.scrollTop = form.offsetTop - 70;
    }
  }

  /* ---------- Field list ---------- */
  function move(from, to) {
    const list = visible();
    if (to < 0 || to >= list.length || from === to) return;
    const a = state.fields.indexOf(list[from]), b = state.fields.indexOf(list[to]);
    const [f] = state.fields.splice(a, 1); state.fields.splice(b, 0, f);
    renderList(); changed();
    document.querySelector(`#fs-list li[data-index="${to}"] .fs-drag`)?.focus();
  }
  const toggle = (label, on, onchange, disabled) => {
    const btn = h('button', { type: 'button', class: `switch${on ? ' on' : ''}`, role: 'switch', 'aria-checked': String(!!on), 'aria-label': label, disabled });
    btn.addEventListener('click', () => { const v = btn.getAttribute('aria-checked') !== 'true'; btn.setAttribute('aria-checked', String(v)); btn.classList.toggle('on', v); onchange(v); });
    return btn;
  };
  let uid = 0;
  const field = (label, control, help, full) => {
    const id = control.id || (control.id = `fs-c${++uid}`);
    if (help) control.setAttribute('aria-describedby', `${id}-help`);
    return h('div', { class: `field${full ? ' full' : ''}` }, h('label', { for: id }, label), control, help ? h('small', { class: 'help', id: `${id}-help` }, help) : null);
  };
  const numberInput = (f, key, onchange) => {
    const input = h('input', { type: 'number', inputmode: 'decimal', value: f[key] == null ? '' : String(f[key]), step: key.endsWith('Length') ? '1' : 'any' });
    input.addEventListener('input', () => { f[key] = input.value === '' ? null : Number(input.value); onchange(); });
    return input;
  };

  function editor(f, i) {
    const err = h('p', { class: 'field-error', role: 'alert', hidden: true });
    const label = h('input', { type: 'text', maxlength: '80', value: f.label, required: true });
    label.addEventListener('input', () => {
      f.label = label.value; err.textContent = label.value.trim() ? '' : 'Enter a label (what the customer sees above the box).'; err.hidden = !err.textContent;
      label.toggleAttribute('aria-invalid', !!err.textContent);
      document.querySelector(`#fs-list li[data-index="${i}"] .fs-title`).textContent = f.label || '(no label)'; changed();
    });
    const type = h('select', { disabled: allowedTypes(f).length < 2 }, allowedTypes(f).map((t) => h('option', { value: t, selected: f.type === t }, TYPES[t])));
    type.addEventListener('change', () => {
      f.type = type.value;
      if (f.type === 'email') f.validation = 'email'; else if (!allowedRules(f).includes(f.validation)) f.validation = allowedRules(f)[0];
      if (f.type === 'dropdown' && !f.options.length) f.options = ['Option 1', 'Option 2'];
      renderList(); changed();
    });
    const rule = h('select', { disabled: allowedRules(f).length < 2 || f.type === 'email' }, allowedRules(f).map((r) => h('option', { value: r, selected: (f.validation || '') === r }, RULES[r])));
    rule.addEventListener('change', () => { f.validation = rule.value; changed(); });
    const required = h('input', { type: 'checkbox', checked: f.required, disabled: f.id === 'name' });
    required.addEventListener('change', () => { f.required = required.checked; renderList(); changed(); });
    const text = (key, max, multiline) => {
      const input = multiline ? h('textarea', { rows: '2', maxlength: String(max) }, f[key] || '') : h('input', { type: 'text', maxlength: String(max), value: f[key] || '' });
      input.addEventListener('input', () => { f[key] = input.value; changed(); });
      return input;
    };
    const parts = [
      h('div', { class: 'field' }, h('label', { for: label.id = `fs-label-${i}` }, 'Label (shown to customers)'), label, err),
      field('Answer type', type, isCore(f) && allowedTypes(f).length < 2 ? 'Built-in field: the type is fixed.' : null),
      h('label', { class: 'field check' }, required, f.id === 'name' ? ' Required (the name is always required)' : ' Required – customers must fill this in'),
      f.type === 'file' || f.type === 'checkbox' || f.type === 'dropdown' ? null : field('Check the answer', rule, 'The website and server both check this before accepting the enquiry.'),
      f.type === 'checkbox' || f.type === 'file' || f.type === 'dropdown' ? null : field('Example text inside the box (placeholder)', text('placeholder', 120), 'Optional. Disappears when the customer types – keep important info in the label or help text.'),
      field('Help text', text('help', 300, true), 'Optional short hint shown under the field.', true),
    ];
    if (LENGTH_TYPES.includes(f.type)) parts.push(field('Minimum characters', numberInput(f, 'minLength', changed)), field('Maximum characters', numberInput(f, 'maxLength', changed), 'Up to 4000.'));
    if (f.type === 'number') parts.push(field('Lowest allowed number', numberInput(f, 'min', changed)), field('Highest allowed number', numberInput(f, 'max', changed)));
    if (f.type === 'dropdown') {
      const opts = h('textarea', { rows: '6' }, (f.options || []).join('\n'));
      opts.addEventListener('input', () => { f.options = opts.value.split('\n').map((s) => s.trim()).filter(Boolean); changed(); });
      parts.push(field('Choices (one per line)', opts, 'Up to 100 choices, each up to 100 characters.', true));
    }
    if (f.type === 'file') parts.push(h('p', { class: 'help full' }, 'Customers can attach reference images or PDFs here once file uploads are switched on in Integrations.'));
    return h('div', { class: 'form-grid fs-editor' }, parts);
  }

  function row(f, i, n) {
    const handle = h('button', { type: 'button', class: 'btn sm fs-drag', 'aria-label': `${f.label}: drag to reorder, or press the up and down arrow keys`, title: 'Drag to reorder' }, '⠿');
    handle.addEventListener('keydown', (e) => { if (e.key === 'ArrowUp') { e.preventDefault(); move(i, i - 1); } if (e.key === 'ArrowDown') { e.preventDefault(); move(i, i + 1); } });
    touchDrag(handle, i);
    const expanded = open === f;
    const editBtn = h('button', { type: 'button', class: 'btn sm', 'aria-expanded': String(expanded), onclick: () => { open = expanded ? null : f; renderList(); } }, expanded ? 'Close' : 'Edit');
    const remove = isCore(f) ? null : h('button', { type: 'button', class: 'btn sm danger', onclick: () => {
      const was = publishedIds.has(f.id);
      if (!confirm(was ? `Remove “${f.label}” from the form? It is kept in the background so old enquiries still show this answer with its label.` : `Delete “${f.label}”? It has never been published.`)) return;
      if (was) Object.assign(f, { archived: true, active: false }); else state.fields.splice(state.fields.indexOf(f), 1);
      if (open === f) open = null;
      renderList(); changed(); toast('Field removed from the draft');
    } }, 'Remove');
    const li = h('li', { class: `card fs-item${f.active ? '' : ' is-off'}`, draggable: 'true', dataset: { index: String(i) } },
      h('div', { class: 'fs-item-head' }, handle,
        h('div', { class: 'fs-name' }, h('strong', { class: 'fs-title' }, f.label || '(no label)'),
          h('span', { class: 'fs-chips' }, h('span', { class: 'chip-status' }, TYPES[f.type] || f.type), f.required ? h('span', { class: 'chip-status fs-req' }, 'Required') : null,
            isCore(f) ? h('span', { class: 'chip-status fs-core', title: 'Built-in fields can be switched off but not removed' }, 'Built-in') : null,
            f.active ? null : h('span', { class: 'chip-status fs-off' }, 'Hidden'))),
        h('span', { class: 'fs-tools' },
          h('label', { class: 'fs-switch' }, toggle(`Show “${f.label}” on the form`, f.active, (v) => { f.active = v; renderList(); changed(); }, f.id === 'name'), h('span', {}, 'Show')),
          h('button', { type: 'button', class: 'btn sm', 'aria-label': `Move ${f.label} up`, disabled: i === 0, onclick: () => move(i, i - 1) }, '↑'),
          h('button', { type: 'button', class: 'btn sm', 'aria-label': `Move ${f.label} down`, disabled: i === n - 1, onclick: () => move(i, i + 1) }, '↓'),
          editBtn, remove)),
      expanded ? editor(f, i) : null);
    li.addEventListener('dragstart', (e) => { if (e.target !== li) return; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); li.classList.add('dragging'); });
    li.addEventListener('dragend', () => li.classList.remove('dragging'));
    li.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; });
    li.addEventListener('drop', (e) => { e.preventDefault(); const from = Number(e.dataTransfer.getData('text/plain')); if (Number.isInteger(from)) move(from, i); });
    li.querySelectorAll('input, textarea, select').forEach((x) => { x.addEventListener('focus', () => (li.draggable = false)); x.addEventListener('blur', () => (li.draggable = true)); });
    return li;
  }
  function touchDrag(handle, index) {
    handle.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse') return;
      e.preventDefault(); handle.setPointerCapture(e.pointerId);
      const li = handle.closest('li'); li.classList.add('dragging');
      let target = index;
      const onMove = (ev) => { const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('#fs-list li'); if (over) target = Number(over.dataset.index); };
      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', () => { handle.removeEventListener('pointermove', onMove); li.classList.remove('dragging'); move(index, target); }, { once: true });
      handle.addEventListener('pointercancel', () => { handle.removeEventListener('pointermove', onMove); li.classList.remove('dragging'); }, { once: true });
    });
  }

  function renderList() {
    const list = visible();
    document.getElementById('fs-list').replaceChildren(...list.map((f, i) => row(f, i, list.length)));
    document.getElementById('fs-count').textContent = `${list.length} fields · ${list.filter((f) => f.active).length} shown on the website`;
    const archived = state.fields.filter((f) => f.archived);
    const box = document.getElementById('fs-archived');
    box.hidden = !archived.length;
    document.getElementById('fs-archived-list').replaceChildren(...archived.map((f) => h('li', {}, h('span', {}, f.label, ' ', h('small', { class: 'muted' }, `(${TYPES[f.type] || f.type})`)),
      h('button', { type: 'button', class: 'btn sm', onclick: () => { Object.assign(f, { archived: false, active: true }); renderList(); changed(); toast(`“${f.label}” restored`); } }, 'Restore'))));
    const contact = document.getElementById('fs-contact');
    if (contact) contact.replaceChildren(toggle('Ask for an email address or mobile number (at least one)', state.requireContact !== false, (v) => { state.requireContact = v; changed(); }),
      h('span', {}, 'Customers must give an email address or a mobile number (at least one). Recommended.'));
  }

  function addField() {
    if (state.fields.length >= 60) return toast('A form can have at most 60 fields.', true);
    const f = { id: `new_${++tmp}`, label: 'New field', type: 'text', required: false, validation: '', order: 0, active: true, options: [], placeholder: '', help: '', minLength: null, maxLength: null, min: null, max: null, core: false };
    state.fields.push(f); open = f; renderList(); changed();
    const input = document.getElementById(`fs-label-${visible().length - 1}`); if (input) { input.focus(); input.select(); }
    bar.setStatus('New field added to your draft. Fill in its label, then Save draft or Publish.', 'warn');
  }

  function build() {
    root.replaceChildren(
      h('header', { class: 'panel-head' }, h('div', {}, h('h1', {}, 'Enquiry Form Settings'),
        h('p', { class: 'muted' }, 'Choose which details customers fill in when they send an enquiry. Changes show on the website after you publish.'))),
      h('div', { id: 'fs-bar' }),
      h('div', { class: 'split fs-split' },
        h('div', {},
          h('div', { class: 'card' }, h('h2', {}, 'Form fields'),
            h('p', { class: 'help', id: 'fs-count' }),
            h('p', { class: 'help' }, 'Drag the ⠿ handle (or use the ↑ ↓ buttons) to change the order. Use “Show” to hide a field without deleting it.'),
            h('p', { class: 'help' }, 'Renaming a field never breaks old enquiries: every field keeps a permanent internal ID, and each enquiry stores the labels as they were when it was sent.'),
            h('ol', { class: 'fs-list', id: 'fs-list' }),
            h('button', { type: 'button', class: 'btn primary', onclick: addField }, '+ Add field')),
          h('div', { class: 'card' }, h('h2', {}, 'Contact details'), h('div', { class: 'fs-switch-row', id: 'fs-contact' })),
          h('div', { class: 'card', id: 'fs-archived', hidden: true }, h('h2', {}, 'Removed fields'),
            h('p', { class: 'help' }, 'These fields are no longer on the form but are kept so older enquiries still show their answers. Restore one to show it again.'),
            h('ul', { class: 'fs-archived', id: 'fs-archived-list' }))),
        h('div', { class: 'card fs-preview' }, h('h2', {}, 'Live preview'),
          h('p', { class: 'help', role: 'status' }, 'This is exactly how customers see the form (your unpublished changes included). You can type in it to test the checks.'),
          frame = h('iframe', { class: 'preview-frame', title: 'Website preview of the enquiry form', src: '/preview/products.html' }))));
    frame.addEventListener('load', renderPreview);
    bar = publishBar(document.getElementById('fs-bar'), { name: 'form', collect, apply, preview: async () => { renderPreview(); frame.scrollIntoView({ behavior: 'smooth', block: 'start' }); } });
    built = true;
  }
  function apply(value, doc) {
    state = JSON.parse(JSON.stringify(value));
    if (doc) publishedIds = new Set((doc.published?.fields || []).map((f) => f.id));
    else if (value && value.version) publishedIds = new Set(state.fields.map((f) => f.id)); // just published
    open = null; renderList(); changed();
  }
  async function load() {
    try {
      if (!built) build();
      const { doc, value } = await loadDoc('form');
      apply(value, doc); bar.refresh(doc);
    } catch (e) { toast(`Could not load the enquiry form settings: ${e.message}`, true); }
  }
  onTab('form-settings', load);
})();
