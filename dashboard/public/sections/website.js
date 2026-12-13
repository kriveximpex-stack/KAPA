/* sections/website.js – Website Settings editor (#website-root). Draft/publish document 'website'.
 * Live preview calls StationerySiteSettings.apply(draft) inside the /preview/ iframe. Styles: sections/theme.css. */
(function () {
  'use strict';
  const { h, toast, publishBar, loadDoc, onTab } = window.AdminUI;
  const root = document.getElementById('website-root');
  if (!root) return;
  let state = null, bar = null, frame = null, built = false, uid = 0, timer;

  const SECTIONS = [
    ['categories', 'Product categories', 'The category cards on the home page.'],
    ['featured', 'Featured products', 'Your highlighted products on the home page.'],
    ['reels', 'Instagram reels', 'Also needs to be switched on in Instagram Reels Collection.'],
    ['about', 'About us', 'Company introduction and highlights. The “About” menu link is hidden too.'],
    ['contact', 'Contact band', 'The “Looking for bulk pricing?” band with WhatsApp / email buttons. The “Contact” menu link is hidden too.'],
  ];
  /** Same rule as the server: a page on this site (products.html, #contact) or a full https:// address. */
  function linkProblem(v) {
    v = v.trim();
    if (!v) return '';
    const msg = 'Enter a page on this website (e.g. products.html) or a full address starting with https://';
    if (v.length > 300 || /[\s"'<>\\`]/.test(v) || v.startsWith('//')) return msg;
    if (/^https:\/\//i.test(v)) { try { const u = new URL(v); return u.username || u.password || !u.hostname.includes('.') ? msg : ''; } catch { return msg; } }
    return /^[a-z][a-z0-9+.-]*:/i.test(v) ? msg : '';
  }

  /* ---------- Preview ---------- */
  function schedulePreview() { clearTimeout(timer); timer = setTimeout(renderPreview, 150); }
  function renderPreview() {
    const win = frame && frame.contentWindow;
    if (state && win && win.StationerySiteSettings) win.StationerySiteSettings.apply(collect());
  }

  /* ---------- Controls ---------- */
  function switchRow(label, help, on, onchange) {
    const id = `ws-f${++uid}`;
    const btn = h('button', { type: 'button', id, class: `switch${on ? ' on' : ''}`, role: 'switch', 'aria-checked': String(!!on), 'aria-labelledby': `${id}-l`, 'aria-describedby': help ? `${id}-h` : null });
    btn.addEventListener('click', () => { const v = btn.getAttribute('aria-checked') !== 'true'; btn.setAttribute('aria-checked', String(v)); btn.classList.toggle('on', v); onchange(v); schedulePreview(); });
    return h('div', { class: 'ws-switch-row' }, h('div', {}, h('span', { id: `${id}-l` }, label), help ? h('small', { id: `${id}-h` }, help) : null), btn);
  }
  /** Text input/textarea with a live character counter and optional inline check. */
  function textField(label, path, max, { help, multiline, check, placeholder } = {}) {
    const id = `ws-f${++uid}`;
    const [group, key] = path.length === 2 ? path : [null, path[0]];
    const get = () => (group ? state[group][key] : state[key]) || '';
    const set = (v) => { if (group) state[group][key] = v; else state[key] = v; };
    const input = h(multiline ? 'textarea' : 'input', { id, value: get(), rows: multiline ? '3' : null, placeholder: placeholder || null, autocomplete: 'off' });
    if (multiline) input.value = get();
    const count = h('span', { class: 'ws-count', 'aria-hidden': 'true' });
    const err = h('small', { class: 'field-error', id: `${id}-err`, hidden: true });
    input.setAttribute('aria-describedby', [help ? `${id}-help` : '', `${id}-err`].filter(Boolean).join(' '));
    if (max) input.setAttribute('maxlength', String(max));
    const validate = () => {
      const v = input.value;
      count.textContent = max ? `${v.trim().length}/${max}` : '';
      const problem = (max && v.trim().length > max ? `Too long – maximum ${max} characters.` : '') || (check ? check(v) : '');
      err.textContent = problem; err.hidden = !problem;
      if (problem) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
      return !problem;
    };
    input.addEventListener('input', () => { set(input.value); validate(); schedulePreview(); });
    validate();
    return h('div', { class: 'field full' }, h('label', { for: id, style: 'display:flex;gap:8px' }, label, count), input,
      help ? h('small', { class: 'help', id: `${id}-help` }, help) : null, err);
  }

  function editor() {
    return h('div', {},
      h('div', { class: 'card' }, h('h2', {}, 'Home page sections'),
        h('p', { class: 'help' }, 'Switch a section off to hide it from the website. Its content is kept, so you can switch it back on at any time.'),
        SECTIONS.map(([key, label, help]) => switchRow(label, help, state.sections[key], (v) => { state.sections[key] = v; }))),
      h('div', { class: 'card' }, h('h2', {}, 'Announcement bar'),
        h('p', { class: 'help' }, 'A short message in a coloured bar at the very top of every page, e.g. “Diwali orders: book before 15 October”. Visitors can close it.'),
        switchRow('Show the announcement bar', null, state.announcement.enabled, (v) => { state.announcement.enabled = v; }),
        h('div', { class: 'form-grid' },
          textField('Message', ['announcement', 'text'], 140),
          textField('Link (optional)', ['announcement', 'link'], 300, { help: 'Makes the message clickable. Example: products.html or https://example.com/offer', check: linkProblem, placeholder: 'products.html' }))),
      h('div', { class: 'card' }, h('h2', {}, 'Text overrides'),
        h('p', { class: 'help' }, 'Leave a box empty to keep the standard text.'),
        h('div', { class: 'form-grid' },
          textField('Contact band heading', ['cta', 'heading'], 80, { placeholder: 'Looking for bulk pricing?' }),
          textField('Contact band text', ['cta', 'text'], 300, { multiline: true }),
          textField('Catalogue page introduction', ['catalogueIntro'], 300, { multiline: true, help: 'Shown under “Product catalogue” on the products page.' }))),
      h('div', { class: 'card' }, h('h2', {}, 'Search engines (SEO)'),
        h('p', { class: 'help' }, 'How your home page appears in Google results and browser tabs. Leave empty to use your company name and tagline.'),
        h('div', { class: 'form-grid' },
          textField('Page title', ['seo', 'title'], 70, { help: 'Best under 60 characters, e.g. “Apex Stationery – Wholesale Office Supplies India”.' }),
          textField('Description', ['seo', 'description'], 160, { multiline: true, help: 'One or two sentences about what you sell and to whom.' }))));
  }

  function build() {
    const page = h('select', { id: 'ws-preview-page', 'aria-label': 'Preview page' }, h('option', { value: '' }, 'Home page'), h('option', { value: 'products.html' }, 'Products page'));
    page.addEventListener('change', () => { frame.src = `/preview/${page.value}`; });
    root.replaceChildren(
      h('header', { class: 'panel-head' }, h('div', {}, h('h1', {}, 'Website Settings'),
        h('p', { class: 'muted' }, 'Show or hide home page sections, add an announcement, and change key texts. Changes go live only when you publish.'))),
      h('div', { id: 'website-bar' }),
      h('div', { class: 'split theme-split' },
        h('div', { id: 'website-editor-wrap' }),
        h('div', { class: 'card theme-preview' }, h('h2', {}, 'Live preview'),
          h('label', { class: 'toolbar toolbar-label' }, h('span', {}, 'Preview page'), page),
          h('p', { class: 'help' }, 'Unpublished preview. Scroll inside it to see every section.'),
          frame = h('iframe', { class: 'preview-frame', title: 'Website preview with your settings', src: '/preview/' }))));
    frame.addEventListener('load', renderPreview);
    bar = publishBar(document.getElementById('website-bar'), { name: 'website', collect, apply,
      preview: async () => { renderPreview(); frame.scrollIntoView({ behavior: 'smooth', block: 'start' }); } });
    built = true;
  }
  const collect = () => JSON.parse(JSON.stringify(state));
  function apply(value) {
    const v = JSON.parse(JSON.stringify(value || {}));
    state = { sections: { categories: true, featured: true, reels: true, about: true, contact: true, ...v.sections },
      announcement: { enabled: false, text: '', link: '', ...v.announcement }, seo: { title: '', description: '', ...v.seo },
      cta: { heading: '', text: '', ...v.cta }, catalogueIntro: v.catalogueIntro || '' };
    document.getElementById('website-editor-wrap').replaceChildren(editor());
    schedulePreview();
  }
  async function load() {
    try {
      if (!built) build();
      const { doc, value } = await loadDoc('website');
      apply(value); bar.refresh(doc);
    } catch (e) { toast(`Could not load website settings: ${e.message}`, true); }
  }
  onTab('website', load);
})();
