/* reels.js – Instagram Reels Collection on the homepage, rendered from data/reels.json.
 * The official Instagram embed iframe is created only when a visitor opens a reel (no embed.js, no preloading).
 * window.StationeryReels.render(config) is used by the dashboard live preview. */
(function () {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const CODE = /^[A-Za-z0-9_-]{5,40}$/;
  const clamp = (v, min, max, d) => (Number.isInteger(v) && v >= min && v <= max ? v : d);
  const safeThumb = (s) => typeof s === 'string' && s.length < 1000 && !/[\s"'<>\\()`]/.test(s) && (/^https:\/\//i.test(s) || (!s.startsWith('/') && !s.includes(':') && !s.split('/').includes('..'))) ? s : '';

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v != null && v !== false) node.setAttribute(k, v === true ? '' : String(v));
    for (const c of children) if (c != null && c !== false) node.append(c);
    return node;
  }
  function svg(paths, cls) {
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false'); s.setAttribute('class', cls);
    for (const d of paths) { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); s.append(p); }
    return s;
  }
  // Reels-style clapper icon and play triangle (inline SVG, no external requests).
  const reelsIcon = () => svg(['M7 2h10a5 5 0 0 1 5 5v10a5 5 0 0 1-5 5H7a5 5 0 0 1-5-5V7a5 5 0 0 1 5-5Zm-3.2 6h16.4M8.5 2.3 11.5 8M14 2.3 17 8', 'M10 11.2v6l5-3-5-3Z'], 'reel-icon');
  const playIcon = () => svg(['M8 5.5v13l11-6.5-11-6.5Z'], 'reel-play-icon');

  /* ---------- Modal (one instance, created on first use) ---------- */
  let modal, lastTrigger, timer, scrollY = 0;
  function buildModal() {
    const title = el('h3', { id: 'reel-modal-title', class: 'reel-modal-title' });
    const close = el('button', { type: 'button', class: 'reel-close', 'aria-label': 'Close video' }, '✕');
    const spinner = el('div', { class: 'reel-spinner', role: 'status' }, el('span', { class: 'reel-spinner-ring', 'aria-hidden': 'true' }), el('span', { class: 'reel-sr' }, 'Loading video…'));
    const fallback = el('div', { class: 'reel-fallback', hidden: true },
      el('p', {}, 'This video could not be shown here.'), el('p', { class: 'reel-fallback-sub' }, 'Tap “Open on Instagram” below to watch it in the Instagram app or website.'));
    const player = el('div', { class: 'reel-player' }, spinner, fallback);
    const open = el('a', { class: 'btn reel-open', target: '_blank', rel: 'noopener noreferrer' }, 'Open on Instagram');
    const dialog = el('div', { class: 'reel-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'reel-modal-title', tabindex: '-1' },
      el('div', { class: 'reel-dialog-head' }, title, close), player, el('div', { class: 'reel-dialog-foot' }, open, el('p', { class: 'reel-hint' }, 'Video not playing? Watch it on Instagram instead.')));
    const root = el('div', { class: 'reel-modal', hidden: true }, el('div', { class: 'reel-backdrop', 'data-close': '' }), dialog);
    root.addEventListener('click', (e) => { if (e.target === root || e.target.hasAttribute('data-close')) closeModal(); });
    close.addEventListener('click', closeModal);
    document.body.append(root);
    modal = { root, dialog, title, close, player, spinner, fallback, open };
  }
  function onKey(e) {
    if (!modal || modal.root.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); closeModal(); return; }
    if (e.key !== 'Tab') return;
    const items = [modal.close, modal.open];
    const i = items.indexOf(document.activeElement);
    if (e.shiftKey && (i === 0 || i === -1)) { e.preventDefault(); items[items.length - 1].focus(); }
    else if (!e.shiftKey && i === items.length - 1) { e.preventDefault(); items[0].focus(); }
  }
  function onFocusIn(e) { if (modal && !modal.root.hidden && !modal.dialog.contains(e.target)) modal.close.focus(); }
  function showFallback() { modal.spinner.hidden = true; modal.fallback.hidden = false; modal.player.classList.add('failed'); }
  function openModal(item, trigger) {
    if (!modal) buildModal();
    lastTrigger = trigger;
    modal.title.textContent = item.caption || 'Instagram reel';
    modal.open.href = `https://www.instagram.com/reel/${item.shortcode}/`;
    modal.spinner.hidden = false; modal.fallback.hidden = true; modal.player.classList.remove('failed');
    const frame = el('iframe', { class: 'reel-frame', src: `https://www.instagram.com/reel/${item.shortcode}/embed/`, title: `Instagram reel: ${item.caption || item.shortcode}`,
      allow: 'autoplay; encrypted-media; picture-in-picture; clipboard-write', allowfullscreen: true, loading: 'eager', scrolling: 'no' });
    let loaded = false;
    frame.addEventListener('load', () => { loaded = true; clearTimeout(timer); modal.spinner.hidden = true; });
    frame.addEventListener('error', showFallback);
    modal.player.prepend(frame);
    clearTimeout(timer);
    timer = setTimeout(() => { if (!loaded) showFallback(); }, 8000);
    // Lock background scroll (position:fixed keeps iOS Safari from scrolling the page behind).
    scrollY = window.scrollY;
    Object.assign(document.body.style, { position: 'fixed', top: `-${scrollY}px`, left: '0', right: '0', width: '100%', overflow: 'hidden' });
    modal.root.hidden = false;
    document.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocusIn);
    modal.close.focus();
  }
  function closeModal() {
    if (!modal || modal.root.hidden) return;
    clearTimeout(timer);
    modal.player.querySelectorAll('iframe').forEach((f) => f.remove()); // stops playback
    modal.root.hidden = true;
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('focusin', onFocusIn);
    Object.assign(document.body.style, { position: '', top: '', left: '', right: '', width: '', overflow: '' });
    window.scrollTo({ top: scrollY, left: 0, behavior: 'instant' });
    if (lastTrigger && lastTrigger.isConnected) lastTrigger.focus({ preventScroll: true });
  }

  /* ---------- Section ---------- */
  function card(item, index) {
    const thumb = safeThumb(item.thumbnail);
    const caption = String(item.caption || '');
    const btn = el('button', { type: 'button', class: `reel-card${thumb ? '' : ' no-thumb'}` });
    const media = el('span', { class: 'reel-media', 'aria-hidden': thumb ? null : 'true' });
    if (thumb) {
      const img = el('img', { src: thumb, alt: caption || `Instagram reel ${index + 1}`, loading: 'lazy', decoding: 'async' });
      img.addEventListener('error', () => { img.remove(); btn.classList.add('no-thumb'); }, { once: true });
      media.append(img);
    }
    btn.append(el('span', { class: 'reel-sr' }, 'Play video: '), media, reelsIcon(), el('span', { class: 'reel-play' }, playIcon()));
    if (caption) btn.append(el('span', { class: 'reel-caption', 'aria-hidden': thumb ? 'true' : null }, caption));
    else if (!thumb) btn.append(el('span', { class: 'reel-sr' }, `Instagram reel ${index + 1}`));
    btn.addEventListener('click', () => openModal(item, btn));
    return el('li', { class: 'reel-item' }, btn);
  }

  function render(config) {
    const section = document.getElementById('reels');
    if (!section) return;
    if (modal && !modal.root.hidden) closeModal();
    section.replaceChildren();
    const c = config && typeof config === 'object' ? config : {};
    const items = (Array.isArray(c.items) ? c.items : []).filter((r) => r && r.active !== false && CODE.test(r.shortcode || ''));
    if (c.enabled !== true || !items.length) { section.hidden = true; return; }
    const cols = c.columns || {};
    section.style.setProperty('--reels-cols-m', clamp(cols.mobile, 1, 3, 2));
    section.style.setProperty('--reels-cols-t', clamp(cols.tablet, 2, 4, 3));
    section.style.setProperty('--reels-cols-d', clamp(cols.desktop, 2, 6, 4));
    const visible = clamp(c.visibleCount, 1, 24, 8);
    const list = el('ul', { class: 'reels-grid', role: 'list' });
    items.forEach((item, i) => { const li = card(item, i); if (i >= visible) li.hidden = true; list.append(li); });
    const head = el('div', { class: 'reels-head' }, el('h2', { id: 'reels-heading' }, c.heading || 'Instagram reels'));
    if (c.description) head.append(el('p', { class: 'reels-desc' }, c.description));
    const wrap = el('div', { class: 'container' }, head, list);
    if (items.length > visible) {
      const more = el('button', { type: 'button', class: 'btn btn-outline reels-more' }, `View more reels (${items.length - visible})`);
      more.addEventListener('click', () => {
        const hidden = [...list.children].filter((li) => li.hidden);
        hidden.forEach((li) => (li.hidden = false));
        more.remove();
        hidden[0]?.querySelector('button')?.focus();
      });
      wrap.append(el('div', { class: 'reels-more-wrap' }, more));
    }
    section.append(wrap);
    section.hidden = false;
  }

  let external = false; // a dashboard preview render wins over the late-arriving published file
  window.StationeryReels = { render: (config) => { external = true; render(config); }, close: closeModal };
  const load = () => fetch('data/reels.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).then((c) => { if (!external) render(c); }).catch(() => {});
  if (document.getElementById('reels')) load();
})();
