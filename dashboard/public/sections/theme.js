/* sections/theme.js – Theme Settings editor (#theme-root). Draft/publish document 'theme'.
 * Contrast maths and the font list come from the website's own site-settings.js (window.StationeryThemeCore),
 * the same code the server uses, so the badges here match what Publish accepts. */
(function () {
  'use strict';
  const { h, toast, docs, publishBar, loadDoc, uploadImage, previewUrl, onTab } = window.AdminUI;
  const root = document.getElementById('theme-root');
  if (!root) return;
  let core = null, state = null, bar = null, frame = null, built = false, uid = 0, timer;

  function loadCore() {
    if (window.StationeryThemeCore) return Promise.resolve(window.StationeryThemeCore);
    return new Promise((resolve, reject) => {
      const s = h('script', { src: '/preview/assets/js/site-settings.js' });
      s.onload = () => (window.StationeryThemeCore ? resolve(window.StationeryThemeCore) : reject(new Error('Theme helpers missing')));
      s.onerror = () => reject(new Error('Could not load the theme helpers from the website files.'));
      document.head.append(s);
    });
  }

  const LABELS = {
    primaryColor: ['Main brand colour', 'Hero background, enquiry button, links and the contact band.'],
    secondaryColor: ['Accent colour', 'Highlights such as the enquiry counter, slide dots and side bars.'],
    backgroundColor: ['Page background', 'Usually white or a very light colour.'],
    sectionAltBackground: ['Shaded section background', 'Used for every second section (e.g. Featured products).'],
    textColor: ['Body text', 'Paragraphs and descriptions.'],
    headingColor: ['Headings', 'Section and product titles.'],
    buttonColor: ['Button colour', 'Main buttons such as “+ Enquiry”.'],
    buttonTextColor: ['Button text', 'Text on the main buttons.'],
  };
  const GROUPS = [
    { title: 'Brand colours', keys: ['primaryColor', 'secondaryColor'], checks: ['link'] },
    { title: 'Page colours', keys: ['backgroundColor', 'sectionAltBackground', 'textColor', 'headingColor'], checks: ['text', 'textAlt', 'heading'] },
    { title: 'Buttons', keys: ['buttonColor', 'buttonTextColor'], checks: ['button'] },
  ];
  const STYLE_LABELS = {
    headerStyle: { light: 'Light (page background)', dark: 'Dark', brand: 'Brand colour' },
    footerStyle: { dark: 'Dark', light: 'Light (shaded background)', brand: 'Brand colour' },
    cardStyle: { shadow: 'Soft shadow', border: 'Outline only', flat: 'Flat (no outline or shadow)' },
  };
  const field = (label, control, help) => {
    const id = control.id || (control.id = `theme-f${++uid}`);
    if (help) control.setAttribute('aria-describedby', `${id}-help`);
    return h('div', { class: 'field' }, h('label', { for: id }, label), control, help ? h('small', { class: 'help', id: `${id}-help` }, help) : null);
  };

  /* ---------- Live preview ---------- */
  function schedulePreview() { clearTimeout(timer); timer = setTimeout(renderPreview, 120); }
  function renderPreview() {
    const win = frame && frame.contentWindow;
    if (state && win && win.StationeryTheme) win.StationeryTheme.apply(collect());
  }
  function changed() { renderBadges(); schedulePreview(); }

  /* ---------- Contrast badges ---------- */
  function badge(c) {
    const text = c.ok ? `${c.advisory ? 'Good' : 'AA pass'} · ${c.ratio}:1` : `${c.advisory ? 'Low' : 'Fails'} · ${c.ratio}:1 (needs ${c.min}:1)`;
    return h('li', { class: `theme-check ${c.ok ? 'pass' : c.advisory ? 'low' : 'fail'}` },
      h('span', { class: 'theme-swatch', style: `background:${c.bg};color:${c.fg}`, 'aria-hidden': 'true' }, 'Aa'),
      h('span', { class: 'theme-check-label' }, c.label), h('span', { class: 'chip-status' }, c.ok ? '✓ ' : '✕ ', text));
  }
  function renderBadges() {
    const list = core.checks(core.sanitize(state));
    for (const g of GROUPS) {
      const ul = document.getElementById(`theme-checks-${g.keys[0]}`);
      if (ul) ul.replaceChildren(...list.filter((c) => g.checks.includes(c.id)).map(badge));
    }
    const failing = list.filter((c) => !c.ok && !c.advisory);
    const sum = document.getElementById('theme-check-summary');
    sum.textContent = failing.length ? `⚠ ${failing.length} colour pair${failing.length > 1 ? 's are' : ' is'} hard to read. You can save a draft, but Publish is blocked until every pair passes.` : 'All text colours are easy to read (WCAG AA).';
    sum.className = `theme-summary ${failing.length ? 'fail' : 'pass'}`;
  }

  /* ---------- Editor ---------- */
  function colorField(key) {
    const [label, help] = LABELS[key];
    const picker = h('input', { type: 'color', value: state[key], 'aria-label': `${label} – colour picker` });
    const hex = h('input', { type: 'text', value: state[key], maxlength: '7', spellcheck: 'false', autocomplete: 'off', class: 'theme-hex', inputmode: 'text' });
    const err = h('small', { class: 'field-error', id: `theme-${key}-err`, hidden: true }, 'Use a colour code like #1e3a8a.');
    picker.addEventListener('input', () => { state[key] = picker.value; hex.value = picker.value; hex.removeAttribute('aria-invalid'); err.hidden = true; changed(); });
    hex.addEventListener('input', () => {
      let v = hex.value.trim(); if (v && v[0] !== '#') v = `#${v}`;
      const ok = /^#[0-9a-fA-F]{6}$/.test(v);
      err.hidden = ok || v.length < 7; if (!ok && v.length >= 7) hex.setAttribute('aria-invalid', 'true'); else hex.removeAttribute('aria-invalid');
      if (ok) { state[key] = v.toLowerCase(); picker.value = state[key]; changed(); }
    });
    hex.addEventListener('blur', () => { if (!/^#[0-9a-fA-F]{6}$/.test(hex.value.trim().replace(/^([^#])/, '#$1'))) { hex.value = state[key]; err.hidden = true; hex.removeAttribute('aria-invalid'); } });
    const f = field(label, hex, help);
    hex.setAttribute('aria-describedby', `${hex.id}-help ${err.id}`);
    f.querySelector('label').after(h('div', { class: 'theme-color-row' }, picker, hex));
    f.append(err);
    return f;
  }
  function fontSelect(key, label) {
    const sel = h('select', {}, Object.entries(core.FONTS).map(([k, f]) => h('option', { value: k, selected: state[key] === k }, f.label)));
    const sample = h('p', { class: 'theme-sample', 'aria-hidden': 'true' }, key === 'headingFont' ? 'Premium notebooks & office supplies' : 'Bulk stationery delivered across India. Quality-checked, on time.');
    const show = () => { sample.style.fontFamily = core.FONTS[state[key]].stack; loadDashboardFont(); };
    sel.addEventListener('change', () => { state[key] = sel.value; show(); changed(); });
    const f = field(label, sel, 'Fonts marked “Google Fonts” are downloaded from Google when a visitor opens your website (Google can see the visitor’s IP address). The other fonts are already on the visitor’s device and load instantly.');
    f.append(sample); show();
    return f;
  }
  // The sample text in the dashboard needs the Google font too.
  function loadDashboardFont() {
    const url = core.googleFontUrl(core.sanitize(state));
    let link = document.getElementById('theme-dashboard-font');
    if (!url) return link && link.remove();
    if (!link) { link = h('link', { id: 'theme-dashboard-font', rel: 'stylesheet' }); document.head.append(link); }
    if (link.getAttribute('href') !== url) link.href = url;
  }
  function choice(key, label, help) {
    const sel = h('select', {}, core.CHOICES[key].map((v) => h('option', { value: v, selected: state[key] === v }, STYLE_LABELS[key][v])));
    sel.addEventListener('change', () => { state[key] = sel.value; changed(); });
    return field(label, sel, help);
  }
  function radiusField() {
    const out = h('output', { class: 'theme-radius-value' }, `${state.borderRadius}px`);
    const range = h('input', { type: 'range', min: '0', max: '24', step: '1', value: String(state.borderRadius) });
    range.addEventListener('input', () => { state.borderRadius = Number(range.value); out.textContent = `${range.value}px`; range.setAttribute('aria-valuetext', `${range.value} pixels`); changed(); });
    const f = field('Corner roundness', range, '0 = square corners, 24 = very rounded. Applies to cards, buttons and pop-ups.');
    f.querySelector('label').append(' ', out);
    return f;
  }
  function logoCard() {
    const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/svg+xml', class: 'theme-file', tabindex: '-1', 'aria-hidden': 'true' });
    const img = state.logo ? h('img', { src: previewUrl(state.logo), alt: 'Current logo' }) : h('span', { class: 'muted' }, 'No logo – the small icon is shown.');
    const status = h('p', { class: 'help', role: 'status' });
    file.addEventListener('change', async () => {
      const f = file.files[0]; if (!f) return;
      status.textContent = 'Uploading…';
      try { state.logo = await uploadImage(f); status.textContent = ''; rebuildLogo(); changed(); toast('Logo uploaded – save or publish to keep it'); }
      catch (e) { status.textContent = e.message; toast(e.message, true); } finally { file.value = ''; }
    });
    return h('div', { class: 'card', id: 'theme-logo' }, h('h2', {}, 'Logo'),
      h('p', { class: 'help' }, 'Shown at the top left of every page, 40 pixels tall. A wide PNG or SVG with a transparent background works best. Your company name is still shown next to it.'),
      h('div', { class: 'theme-logo-box' }, img),
      h('div', { class: 'toolbar' },
        h('button', { type: 'button', class: 'btn', onclick: () => file.click() }, state.logo ? 'Replace logo' : 'Upload logo'), file,
        state.logo ? h('button', { type: 'button', class: 'btn danger', onclick: () => { if (!confirm('Remove the logo? The small default icon will be shown instead.')) return; state.logo = ''; rebuildLogo(); changed(); } }, 'Remove logo') : null),
      status);
  }
  const rebuildLogo = () => document.getElementById('theme-logo').replaceWith(logoCard());

  function editor() {
    return h('div', { class: 'theme-editor' },
      h('div', { class: 'card' }, h('h2', {}, 'Colours'),
        h('p', { class: 'theme-summary', id: 'theme-check-summary', role: 'status', 'aria-live': 'polite' }),
        GROUPS.map((g) => h('fieldset', { class: 'theme-group' }, h('legend', {}, g.title),
          h('div', { class: 'form-grid' }, g.keys.map(colorField)),
          h('ul', { class: 'theme-checks', id: `theme-checks-${g.keys[0]}`, 'aria-label': `Readability of ${g.title.toLowerCase()}` })))),
      h('div', { class: 'card' }, h('h2', {}, 'Fonts'), h('div', { class: 'form-grid' }, fontSelect('headingFont', 'Heading font'), fontSelect('bodyFont', 'Body text font'))),
      h('div', { class: 'card' }, h('h2', {}, 'Layout style'),
        h('div', { class: 'form-grid' },
          choice('headerStyle', 'Top bar (header)', 'Text colour in the header is picked automatically for best readability.'),
          choice('footerStyle', 'Bottom bar (footer)', 'Text colour in the footer is picked automatically.'),
          choice('cardStyle', 'Product & category cards', 'How the cards stand out from the page.'),
          radiusField())),
      logoCard());
  }

  function build() {
    const sizes = h('div', { class: 'toolbar theme-sizes', role: 'group', 'aria-label': 'Preview width' });
    // Phone: real 390px wide frame. Computer: a 1280px wide page scaled down to fit the card.
    let size = 0;
    const setSize = (w) => {
      size = w;
      const wrap = frame.parentElement;
      wrap.style.maxWidth = w ? `${w}px` : '';
      const scale = w ? 1 : Math.min(1, wrap.clientWidth / 1280);
      Object.assign(frame.style, w || scale === 1 ? { width: '', height: '', transform: '' } : { width: '1280px', height: `${Math.round(640 / scale)}px`, transform: `scale(${scale})` });
      wrap.style.height = w || scale === 1 ? '' : '640px';
      sizes.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.w === String(w))));
    };
    window.addEventListener('resize', () => { if (built && !size) setSize(0); });
    sizes.append(h('button', { type: 'button', class: 'btn sm', dataset: { w: '390' }, onclick: () => setSize(390) }, '📱 Phone'),
      h('button', { type: 'button', class: 'btn sm', dataset: { w: '0' }, 'aria-pressed': 'true', onclick: () => setSize(0) }, '🖥 Computer'));
    root.replaceChildren(
      h('header', { class: 'panel-head' }, h('div', {}, h('h1', {}, 'Theme Settings'),
        h('p', { class: 'muted' }, 'Choose your website’s colours, fonts and logo. The preview shows your changes straight away; visitors see them only after you publish.'))),
      h('div', { id: 'theme-bar' }),
      h('div', { class: 'split theme-split' },
        h('div', { id: 'theme-editor-wrap' }),
        h('div', { class: 'card theme-preview' }, h('h2', {}, 'Live preview'), sizes,
          h('p', { class: 'help' }, 'Unpublished preview of your home page. Scroll inside it to see every section.'),
          h('div', { class: 'theme-frame-wrap' }, frame = h('iframe', { class: 'preview-frame', title: 'Website preview with your theme', src: '/preview/' })))));
    frame.addEventListener('load', renderPreview);
    requestAnimationFrame(() => setSize(0));
    bar = publishBar(document.getElementById('theme-bar'), { name: 'theme', collect, apply,
      preview: async () => { renderPreview(); frame.scrollIntoView({ behavior: 'smooth', block: 'start' }); } });
    built = true;
  }
  const collect = () => ({ ...state, borderRadius: Number(state.borderRadius) });
  function apply(value) {
    state = { ...core.DEFAULT_THEME, ...JSON.parse(JSON.stringify(value || {})) };
    document.getElementById('theme-editor-wrap').replaceChildren(editor());
    changed();
  }
  async function load() {
    try {
      core = await loadCore();
      if (!built) build();
      const { doc, value } = await loadDoc('theme');
      apply(value); bar.refresh(doc);
    } catch (e) { toast(`Could not load theme settings: ${e.message}`, true); }
  }
  onTab('theme', load);
})();
