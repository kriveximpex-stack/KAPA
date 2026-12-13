/* sections/reels.js – Instagram Reels Collection editor (#reels-root). Draft/publish document 'reels'. */
(function () {
  'use strict';
  const { h, api, toast, docs, publishBar, loadDoc, uploadImage, previewUrl, onTab } = window.AdminUI;
  const root = document.getElementById('reels-root');
  if (!root) return;
  const REEL_URL = /^https:\/\/(?:www\.)?instagram\.com\/(?:reels?|p|tv)\/([A-Za-z0-9_-]{5,40})\/?(?:\?[^#\s]*)?$/i;
  const URL_HELP = 'Paste the link from Instagram (Share → Copy link), e.g. https://www.instagram.com/reel/ABC123xyz/';
  const MAX = 60;
  let state = null, bar = null, frame = null, caps = { oembed: false }, built = false, uid = 0;

  /** Returns the canonical reel URL, or '' when the link is not an Instagram reel/post link. */
  const normalize = (v) => { const m = REEL_URL.exec(String(v || '').trim()); return m ? `https://www.instagram.com/reel/${m[1]}/` : ''; };
  const code = (url) => (REEL_URL.exec(url) || [])[1] || '';
  const dupOf = (url, except) => state.items.some((r) => r !== except && code(r.url).toLowerCase() === code(url).toLowerCase());
  function urlProblem(value, item) {
    if (!String(value).trim()) return 'Enter the Instagram reel link.';
    const n = normalize(value);
    if (!n) return `This is not an Instagram reel link. ${URL_HELP}`;
    if (dupOf(n, item)) return 'This reel is already in your list.';
    return '';
  }
  function setError(input, errEl, message) {
    errEl.textContent = message; errEl.hidden = !message;
    if (message) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
  }
  const field = (label, control, help, errEl) => {
    const id = control.id || (control.id = `reels-f${++uid}`);
    const helpId = help ? `${id}-help` : null;
    if (errEl) errEl.id = `${id}-err`;
    control.setAttribute('aria-describedby', [helpId, errEl && errEl.id].filter(Boolean).join(' ') || null);
    if (!control.getAttribute('aria-describedby')) control.removeAttribute('aria-describedby');
    return h('div', { class: 'field' }, h('label', { for: id }, label), control, help ? h('small', { class: 'help', id: helpId }, help) : null, errEl || null);
  };
  const toggle = (label, on, onchange) => {
    const btn = h('button', { type: 'button', class: `switch${on ? ' on' : ''}`, role: 'switch', 'aria-checked': String(!!on), 'aria-label': label });
    btn.addEventListener('click', () => { const v = btn.getAttribute('aria-checked') !== 'true'; btn.setAttribute('aria-checked', String(v)); btn.classList.toggle('on', v); onchange(v); });
    return btn;
  };
  const select = (value, min, max, onchange) => {
    const s = h('select', {}, Array.from({ length: max - min + 1 }, (_, i) => h('option', { value: String(min + i), selected: min + i === value }, String(min + i))));
    s.addEventListener('change', () => onchange(Number(s.value)));
    return s;
  };

  /* ---------- Preview ---------- */
  let previewTimer;
  function schedulePreview() { clearTimeout(previewTimer); previewTimer = setTimeout(renderPreview, 250); }
  function renderPreview() {
    const win = frame && frame.contentWindow;
    if (!state || !win || !win.StationeryReels) return;
    win.StationeryReels.render(collect());
    // Scroll inside the iframe only (scrollIntoView would also scroll the dashboard page).
    const section = win.document.getElementById('reels');
    if (section && !section.hidden) win.scrollTo({ top: section.getBoundingClientRect().top + win.scrollY - 8, behavior: 'instant' });
    const note = document.getElementById('reels-preview-note');
    if (note) note.textContent = !state.enabled ? 'The section is switched off, so it is hidden on the website. Switch it on to see it here.'
      : !state.items.some((r) => r.active !== false) ? 'Add at least one visible reel to show the section.' : 'Preview of your current changes (not yet published). Click a reel to try the video window.';
  }

  /* ---------- Editor ---------- */
  const collect = () => JSON.parse(JSON.stringify(state));
  function changed() { schedulePreview(); }

  function settingsCard() {
    const heading = h('input', { type: 'text', maxlength: '80', value: state.heading });
    heading.addEventListener('input', () => { state.heading = heading.value; changed(); });
    const desc = h('textarea', { rows: '3', maxlength: '300' }, state.description);
    desc.addEventListener('input', () => { state.description = desc.value; changed(); });
    const count = select(state.visibleCount, 1, 24, (v) => { state.visibleCount = v; changed(); });
    const col = (k, min, max) => select(state.columns[k], min, max, (v) => { state.columns[k] = v; changed(); });
    return h('div', { class: 'card' },
      h('h2', {}, 'Section settings'),
      h('label', { class: 'reels-switch-row' }, toggle('Show the Instagram Reels section on the homepage', state.enabled, (v) => { state.enabled = v; changed(); }),
        h('span', {}, 'Show the Instagram Reels section on the homepage')),
      h('div', { class: 'form-grid' },
        field('Section heading', heading, 'Up to 80 characters.'),
        field('Short description', desc, 'Optional. Up to 300 characters, shown under the heading.'),
        field('Reels shown at first', count, 'Visitors can tap “View more” to see the rest.'),
        field('Columns on computers', col('desktop', 2, 6)),
        field('Columns on tablets', col('tablet', 2, 4)),
        field('Columns on phones', col('mobile', 1, 3))));
  }

  function move(from, to) {
    if (to < 0 || to >= state.items.length || from === to) return;
    const [item] = state.items.splice(from, 1); state.items.splice(to, 0, item);
    renderList(); changed();
    document.querySelector(`#reels-list li[data-index="${to}"] .reels-drag`)?.focus();
  }

  function thumbBlock(item) {
    const preview = item.thumbnail ? h('img', { src: previewUrl(item.thumbnail), alt: 'Thumbnail preview' }) : h('span', { class: 'reels-thumb-empty' }, '▶', h('small', {}, 'No thumbnail – a coloured card will be shown'));
    const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', class: 'reels-file', 'aria-label': 'Choose thumbnail image' });
    file.addEventListener('change', async () => {
      const f = file.files[0]; if (!f) return;
      try { item.thumbnail = await uploadImage(f); toast('Thumbnail uploaded'); renderList(); changed(); }
      catch (e) { toast(e.message, true); }
    });
    const auto = caps.oembed ? h('button', { type: 'button', class: 'btn sm', onclick: async (e) => {
      const b = e.currentTarget; b.disabled = true;
      try {
        const r = await api('POST', '/api/admin/reels/oembed', { url: item.url });
        if (r.ok && r.thumbnail) { item.thumbnail = r.thumbnail; renderList(); changed(); toast(r.message); } else toast(r.message, true);
      } catch (err) { toast(err.message, true); } finally { b.disabled = false; }
    } }, 'Get from Instagram') : null;
    return h('div', { class: 'reels-thumb' }, h('div', { class: 'reels-thumb-box' }, preview),
      h('div', { class: 'reels-thumb-actions' },
        h('button', { type: 'button', class: 'btn sm', onclick: () => file.click() }, item.thumbnail ? 'Change thumbnail' : 'Upload thumbnail'), file,
        item.thumbnail ? h('button', { type: 'button', class: 'btn sm', onclick: () => { if (!confirm('Remove this thumbnail? A coloured card will be shown instead.')) return; item.thumbnail = ''; renderList(); changed(); } }, 'Remove thumbnail') : null,
        auto));
  }

  function reelRow(item, i) {
    const url = h('input', { type: 'url', value: item.url, inputmode: 'url', autocomplete: 'off', spellcheck: 'false' });
    const err = h('p', { class: 'field-error', hidden: true, role: 'alert' });
    url.addEventListener('input', () => {
      const p = urlProblem(url.value, item); setError(url, err, p);
      if (!p) { item.url = normalize(url.value); changed(); }
    });
    url.addEventListener('change', () => { if (!urlProblem(url.value, item)) url.value = item.url; });
    const caption = h('input', { type: 'text', maxlength: '150', value: item.caption });
    caption.addEventListener('input', () => { item.caption = caption.value; changed(); });
    const n = state.items.length;
    const handle = h('button', { type: 'button', class: 'btn sm reels-drag', 'aria-label': `Reel ${i + 1}: drag to reorder, or use the arrow keys`, title: 'Drag to reorder' }, '⠿');
    handle.addEventListener('keydown', (e) => { if (e.key === 'ArrowUp') { e.preventDefault(); move(i, i - 1); } if (e.key === 'ArrowDown') { e.preventDefault(); move(i, i + 1); } });
    touchDrag(handle, i);
    const li = h('li', { class: `card reels-item${item.active === false ? ' is-hidden' : ''}`, draggable: 'true', dataset: { index: String(i) } },
      h('div', { class: 'reels-item-head' }, handle, h('strong', {}, `Reel ${i + 1}`),
        h('span', { class: 'chip-status' }, item.active === false ? 'Hidden' : 'Visible'),
        h('span', { class: 'reels-item-tools' },
          h('label', { class: 'reels-switch-row' }, toggle(`Show reel ${i + 1} on the website`, item.active !== false, (v) => { item.active = v; renderList(); changed(); }), h('span', {}, 'Show')),
          h('button', { type: 'button', class: 'btn sm', 'aria-label': `Move reel ${i + 1} up`, disabled: i === 0, onclick: () => move(i, i - 1) }, '↑'),
          h('button', { type: 'button', class: 'btn sm', 'aria-label': `Move reel ${i + 1} down`, disabled: i === n - 1, onclick: () => move(i, i + 1) }, '↓'),
          h('button', { type: 'button', class: 'btn sm danger', onclick: () => {
            if (!confirm(`Remove reel ${i + 1} from the collection? It disappears from the website after you publish.`)) return;
            state.items.splice(i, 1); renderList(); changed(); toast('Reel removed from the draft');
          } }, 'Remove'))),
      h('div', { class: 'reels-item-body' }, thumbBlock(item),
        h('div', { class: 'reels-item-fields' },
          field('Instagram reel link', url, null, err),
          field('Caption', caption, 'Optional, up to 150 characters. Shown on the card and used as the image description.'))));
    // HTML5 drag and drop (mouse). Touch devices use the handle (touchDrag) or the arrow buttons.
    li.addEventListener('dragstart', (e) => { if (!e.target.closest || e.target !== li) return; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); li.classList.add('dragging'); });
    li.addEventListener('dragend', () => li.classList.remove('dragging'));
    li.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; });
    li.addEventListener('drop', (e) => { e.preventDefault(); const from = Number(e.dataTransfer.getData('text/plain')); if (Number.isInteger(from)) move(from, i); });
    // Text fields must stay selectable inside a draggable row.
    li.querySelectorAll('input, textarea').forEach((x) => { x.addEventListener('focus', () => (li.draggable = false)); x.addEventListener('blur', () => (li.draggable = true)); });
    return li;
  }

  /** Touch / pen fallback: press the handle and slide up or down. */
  function touchDrag(handle, index) {
    handle.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse') return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      const li = handle.closest('li'); li.classList.add('dragging');
      let target = index;
      const onMove = (ev) => {
        const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('#reels-list li');
        if (over) target = Number(over.dataset.index);
      };
      const onUp = () => { handle.removeEventListener('pointermove', onMove); li.classList.remove('dragging'); move(index, target); };
      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onUp, { once: true });
      handle.addEventListener('pointercancel', () => { handle.removeEventListener('pointermove', onMove); li.classList.remove('dragging'); }, { once: true });
    });
  }

  function renderList() {
    const list = document.getElementById('reels-list');
    list.replaceChildren(...state.items.map(reelRow));
    document.getElementById('reels-empty').hidden = state.items.length > 0;
    document.getElementById('reels-count').textContent = `${state.items.length} of ${MAX} reels · ${state.items.filter((r) => r.active !== false).length} visible`;
  }

  function addForm() {
    const url = h('input', { type: 'url', inputmode: 'url', autocomplete: 'off', spellcheck: 'false', required: true });
    const err = h('p', { class: 'field-error', hidden: true, role: 'alert' });
    const caption = h('input', { type: 'text', maxlength: '150' });
    url.addEventListener('input', () => setError(url, err, url.value.trim() ? urlProblem(url.value) : ''));
    const form = h('form', { class: 'card', novalidate: true },
      h('h2', {}, 'Add a reel'),
      h('div', { class: 'form-grid' }, field('Instagram reel link', url, URL_HELP, err), field('Caption (optional)', caption, 'Up to 150 characters.')),
      h('p', { class: 'help' }, 'Tip: after adding, upload a thumbnail image (a screenshot of the reel works well, ideally tall 9:16). Without one, a coloured card with a play icon is shown.'),
      h('button', { type: 'submit', class: 'btn primary' }, '+ Add reel'));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const problem = urlProblem(url.value);
      if (problem) { setError(url, err, problem); url.focus(); return; }
      if (state.items.length >= MAX) { toast(`You can add up to ${MAX} reels.`, true); return; }
      const btn = form.querySelector('[type=submit]'); btn.disabled = true;
      const next = collect(); next.items.push({ url: normalize(url.value), caption: caption.value.trim(), thumbnail: '', active: true });
      try {
        // Saving the draft lets the server assign the reel's permanent ID straight away.
        const r = await docs.saveDraft('reels', next);
        state = r.draft; renderList(); changed();
        url.value = ''; caption.value = ''; setError(url, err, '');
        bar.setStatus('Reel added to your draft. Publish to show it on the website.', 'warn');
        toast('Reel added');
      } catch (ex) { toast(ex.message, true); } finally { btn.disabled = false; }
    });
    return form;
  }

  function build() {
    root.replaceChildren(
      h('header', { class: 'panel-head' }, h('div', {}, h('h1', {}, 'Instagram Reels Collection'),
        h('p', { class: 'muted' }, 'Show a gallery of your Instagram reels on the homepage. Visitors tap a reel to watch it in a pop-up window.'))),
      h('div', { id: 'reels-bar' }),
      h('div', { class: 'split reels-split' },
        h('div', { class: 'reels-editor' },
          h('div', { id: 'reels-settings' }),
          addForm(),
          h('div', { class: 'card' }, h('h2', {}, 'Your reels'),
            h('p', { class: 'help', id: 'reels-count' }),
            h('p', { class: 'help' }, 'Drag the ⠿ handle (or use the ↑ ↓ buttons) to change the order. The first reels are shown first.'),
            h('p', { class: 'muted', id: 'reels-empty' }, 'No reels yet. Add your first reel above.'),
            h('ol', { class: 'reels-list', id: 'reels-list' }))),
        h('div', { class: 'card reels-preview' }, h('h2', {}, 'Live preview'), h('p', { class: 'help', id: 'reels-preview-note', role: 'status' }),
          frame = h('iframe', { class: 'preview-frame', title: 'Website preview of the reels section', src: '/preview/#reels' }))));
    frame.addEventListener('load', renderPreview);
    bar = publishBar(document.getElementById('reels-bar'), { name: 'reels', collect, apply, preview: async () => { renderPreview(); frame.scrollIntoView({ behavior: 'smooth', block: 'start' }); } });
    built = true;
  }
  function apply(value) {
    state = JSON.parse(JSON.stringify(value));
    document.getElementById('reels-settings').replaceChildren(settingsCard());
    renderList(); changed();
  }

  async function load() {
    try {
      if (!built) build();
      const [{ doc, value }, c] = await Promise.all([loadDoc('reels'), api('GET', '/api/admin/reels/capabilities').catch(() => ({ oembed: false }))]);
      caps = c; apply(value); bar.refresh(doc);
    } catch (e) { toast(`Could not load reels: ${e.message}`, true); }
  }
  onTab('reels', load);
})();
