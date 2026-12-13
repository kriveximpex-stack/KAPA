/* site-settings.js – Theme Settings + Website Settings on the public site.
 *
 * Part 1 (pure helpers, no DOM): font allow-list, default theme, WCAG contrast maths and the CSS variable
 * derivation. The SAME code is required by dashboard/features/theme.js (Node), so the published theme.css,
 * the server-side contrast checks and the live preview can never disagree.
 *
 * Part 2 (browser only): applies data/website.json (section visibility, announcement bar, SEO, contact CTA,
 * catalogue intro) and the logo from data/theme.json. Colours/fonts come from the static assets/css/theme.css.
 * For dashboard live previews: window.StationeryTheme.apply(themeDraft) and window.StationerySiteSettings.apply(websiteDraft).
 */
(function () {
  'use strict';
  const HEX = /^#[0-9a-f]{6}$/;
  const SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
  const FONTS = {
    system: { label: 'Device default (system font, fastest)', stack: SANS },
    segoe: { label: 'Clean sans-serif – Segoe UI / system (current)', stack: '"Segoe UI", system-ui, -apple-system, Roboto, Arial, sans-serif' },
    georgia: { label: 'Classic serif – Georgia', stack: 'Georgia, Cambria, "Times New Roman", serif' },
    inter: { label: 'Inter (Google Fonts)', stack: `"Inter", ${SANS}`, google: 'Inter:wght@400;500;600;700' },
    poppins: { label: 'Poppins (Google Fonts)', stack: `"Poppins", ${SANS}`, google: 'Poppins:wght@400;500;600;700' },
    roboto: { label: 'Roboto (Google Fonts)', stack: `"Roboto", ${SANS}`, google: 'Roboto:wght@400;500;700' },
    lato: { label: 'Lato (Google Fonts)', stack: `"Lato", ${SANS}`, google: 'Lato:wght@400;700' },
    montserrat: { label: 'Montserrat (Google Fonts)', stack: `"Montserrat", ${SANS}`, google: 'Montserrat:wght@400;500;600;700' },
    'open-sans': { label: 'Open Sans (Google Fonts)', stack: `"Open Sans", ${SANS}`, google: 'Open+Sans:wght@400;600;700' },
    merriweather: { label: 'Merriweather – serif (Google Fonts)', stack: '"Merriweather", Georgia, "Times New Roman", serif', google: 'Merriweather:wght@400;700' },
    'playfair-display': { label: 'Playfair Display – serif (Google Fonts)', stack: '"Playfair Display", Georgia, "Times New Roman", serif', google: 'Playfair+Display:wght@400;600;700' },
  };
  const COLORS = ['primaryColor', 'secondaryColor', 'backgroundColor', 'sectionAltBackground', 'textColor', 'headingColor', 'buttonColor', 'buttonTextColor'];
  const CHOICES = { headerStyle: ['light', 'dark', 'brand'], footerStyle: ['dark', 'light', 'brand'], cardStyle: ['shadow', 'border', 'flat'] };
  // Reproduces the original look of style.css exactly.
  const DEFAULT_THEME = Object.freeze({
    primaryColor: '#1e3a8a', secondaryColor: '#f59e0b', backgroundColor: '#ffffff', sectionAltBackground: '#f8fafc',
    textColor: '#334155', headingColor: '#0f172a', buttonColor: '#f59e0b', buttonTextColor: '#111827',
    headingFont: 'segoe', bodyFont: 'segoe', headerStyle: 'light', footerStyle: 'dark', logo: '', borderRadius: 14, cardStyle: 'shadow',
  });
  const LOGO = /^assets\/images\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.(?:png|jpe?g|webp|gif|svg)$/i;
  const DARK = '#0f172a', WHITE = '#ffffff';

  function luminance(hex) {
    const n = parseInt(hex.slice(1), 16);
    const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  /** WCAG 2 contrast ratio, rounded down to 2 decimals (never rounds a failing pair up to a pass). */
  function contrast(a, b) {
    const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
    return Math.floor(((x + 0.05) / (y + 0.05)) * 100) / 100;
  }
  const bestText = (bg) => (contrast(WHITE, bg) >= contrast(DARK, bg) ? WHITE : DARK);
  const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };
  const readable = (fg, bg, fallback, min = 4.5) => (contrast(fg, bg) >= min ? fg : fallback);

  /** Colour pairs checked on publish (blocking) plus advisory ones. */
  function checks(t) {
    return [
      { id: 'text', label: 'Body text on the page background', fg: t.textColor, bg: t.backgroundColor, min: 4.5 },
      { id: 'textAlt', label: 'Body text on shaded sections', fg: t.textColor, bg: t.sectionAltBackground, min: 4.5 },
      { id: 'heading', label: 'Headings on the page background', fg: t.headingColor, bg: t.backgroundColor, min: 3 },
      { id: 'button', label: 'Button text on the button colour', fg: t.buttonTextColor, bg: t.buttonColor, min: 4.5 },
      { id: 'link', label: 'Links (main brand colour) on the page background', fg: t.primaryColor, bg: t.backgroundColor, min: 3, advisory: true },
    ].map((c) => ({ ...c, ratio: contrast(c.fg, c.bg), ok: contrast(c.fg, c.bg) >= c.min }));
  }

  /** Google Fonts stylesheet URL for the chosen fonts, or '' when only system fonts are used. */
  function googleFontUrl(t) {
    const fams = [...new Set([t.headingFont, t.bodyFont].map((k) => FONTS[k] && FONTS[k].google).filter(Boolean))];
    return fams.length ? `https://fonts.googleapis.com/css2?${fams.map((f) => `family=${f}`).join('&')}&display=swap` : '';
  }

  /** CSS custom properties for a VALID theme (validate first – values are inserted into CSS). */
  function themeVars(t) {
    const bgDark = bestText(t.backgroundColor) === WHITE;
    const line = bgDark ? 'rgba(255,255,255,.14)' : '#e2e8f0';
    const primary600 = t.primaryColor === DEFAULT_THEME.primaryColor ? '#1d4ed8' : t.primaryColor; // brighter link blue for the default brand
    const headerSolid = { light: t.backgroundColor, dark: DARK, brand: t.primaryColor }[t.headerStyle];
    const headerText = bestText(headerSolid);
    const light = t.headerStyle === 'light';
    const footerSolid = { dark: '#0b1220', light: t.sectionAltBackground, brand: t.primaryColor }[t.footerStyle];
    const footerText = bestText(footerSolid);
    const footer = t.footerStyle === 'dark'
      ? { text: WHITE, muted: '#94a3b8', link: '#cbd5e1', border: '#1e293b' }
      : { text: footerText, muted: t.footerStyle === 'light' ? readable(t.textColor, footerSolid, footerText) : footerText,
        link: t.footerStyle === 'light' ? readable(primary600, footerSolid, footerText) : footerText, border: rgba(footerText, 0.2) };
    const r = t.borderRadius;
    const shadow = { shadow: '0 1px 2px rgba(15,23,42,.06), 0 8px 24px rgba(15,23,42,.06)', border: 'none', flat: 'none' }[t.cardStyle];
    const hover = { shadow: '0 14px 30px rgba(15,23,42,.1)', border: '0 6px 16px rgba(15,23,42,.08)', flat: 'none' }[t.cardStyle];
    const brandHeader = t.headerStyle === 'brand';
    return {
      '--primary-color': t.primaryColor, '--secondary-color': t.secondaryColor, '--background-color': t.backgroundColor,
      '--text-color': t.textColor, '--heading-color': t.headingColor, '--button-color': t.buttonColor, '--button-text-color': t.buttonTextColor,
      '--heading-font': FONTS[t.headingFont].stack, '--body-font': FONTS[t.bodyFont].stack,
      '--radius': `${r}px`, '--radius-sm': `${Math.round((r * 10) / 14)}px`, '--radius-lg': `${Math.round((r * 18) / 14)}px`,
      '--header-bg': light ? rgba(t.backgroundColor, 0.95) : headerSolid, '--header-solid': headerSolid, '--header-text': headerText,
      '--header-link': light ? readable(t.textColor, headerSolid, headerText) : headerText,
      '--header-link-hover': light ? readable(primary600, headerSolid, headerText) : headerText,
      '--header-border': light ? line : rgba(headerText, 0.15),
      '--header-btn-bg': brandHeader ? t.secondaryColor : t.primaryColor, '--header-btn-text': bestText(brandHeader ? t.secondaryColor : t.primaryColor),
      '--footer-bg': footerSolid, '--footer-text': footer.text, '--footer-muted': footer.muted, '--footer-link': footer.link, '--footer-border': footer.border,
      '--section-alt-bg': t.sectionAltBackground, '--card-bg': t.backgroundColor, '--card-shadow': shadow, '--card-shadow-hover': hover,
      '--card-border': `1px solid ${t.cardStyle === 'flat' ? 'transparent' : line}`,
      '--primary-text': bestText(t.primaryColor), '--accent-text': bestText(t.secondaryColor),
      // Variable names used throughout style.css and the feature stylesheets.
      '--primary': t.primaryColor, '--primary-600': primary600, '--accent': t.secondaryColor, '--ink': t.headingColor, '--text': t.textColor,
      '--bg': t.backgroundColor, '--bg-alt': t.sectionAltBackground, '--muted': readable('#64748b', t.backgroundColor, t.textColor), '--line': line,
    };
  }

  /** Lenient cleaner for the browser preview: anything unexpected falls back to the default (server validation is strict). */
  function sanitize(input) {
    const t = { ...DEFAULT_THEME }, v = input && typeof input === 'object' ? input : {};
    for (const k of COLORS) if (typeof v[k] === 'string' && HEX.test(v[k].toLowerCase())) t[k] = v[k].toLowerCase();
    for (const k of ['headingFont', 'bodyFont']) if (Object.prototype.hasOwnProperty.call(FONTS, v[k])) t[k] = v[k];
    for (const [k, list] of Object.entries(CHOICES)) if (list.includes(v[k])) t[k] = v[k];
    if (Number.isInteger(v.borderRadius) && v.borderRadius >= 0 && v.borderRadius <= 24) t.borderRadius = v.borderRadius;
    if (typeof v.logo === 'string' && LOGO.test(v.logo) && !v.logo.split('/').includes('..')) t.logo = v.logo;
    return t;
  }

  const core = { FONTS, COLORS, CHOICES, DEFAULT_THEME, LOGO, HEX, luminance, contrast, bestText, checks, googleFontUrl, themeVars, sanitize };
  if (typeof module === 'object' && module.exports) { module.exports = core; return; }
  window.StationeryThemeCore = core;

  /* ===================== Browser part ===================== */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const isSite = () => !!$('header.header');

  /* ---------- Theme (logo + live preview) ---------- */
  let appliedVars = [], themeApplied = false;
  function applyLogo(t) {
    $$('header .brand img').forEach((img) => {
      if (!img.dataset.fallback) img.dataset.fallback = img.getAttribute('src') || '';
      const name = (window.Stationery && window.Stationery.site && window.Stationery.site.companyName) || '';
      if (t.logo) {
        img.onerror = () => { img.onerror = null; img.src = img.dataset.fallback; img.alt = ''; img.classList.remove('brand-logo'); };
        img.src = t.logo; img.alt = name ? `${name} logo` : 'Company logo'; img.classList.add('brand-logo');
      } else if (img.classList.contains('brand-logo')) {
        img.src = img.dataset.fallback; img.alt = ''; img.classList.remove('brand-logo');
      }
    });
  }
  function loadFont(t) {
    const url = googleFontUrl(t);
    let link = $('#ss-theme-font');
    if (!url) { if (link) link.remove(); return; }
    if (!link) { link = document.createElement('link'); link.id = 'ss-theme-font'; link.rel = 'stylesheet'; document.head.append(link); }
    if (link.getAttribute('href') !== url) link.href = url;
  }
  /** Live preview: sets the theme variables inline on <html> (overrides theme.css) and loads the chosen fonts. */
  function applyTheme(draft) {
    const t = sanitize(draft);
    const root = document.documentElement.style;
    appliedVars.forEach((k) => root.removeProperty(k));
    const vars = themeVars(t);
    appliedVars = Object.keys(vars);
    for (const [k, v] of Object.entries(vars)) root.setProperty(k, v);
    loadFont(t); applyLogo(t); themeApplied = true;
    return t;
  }
  window.StationeryTheme = { apply: applyTheme, core };

  /* ---------- Website settings ---------- */
  const SECTIONS = {
    categories: () => $('#category-grid') && $('#category-grid').closest('section'),
    featured: () => $('#featured-grid') && $('#featured-grid').closest('section'),
    reels: () => $('#reels'),
    about: () => $('#about'),
    contact: () => $('#contact'),
  };
  const NAV = { about: 'a[href$="#about"]', contact: 'a[href$="#contact"]' };
  const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  /** Same rules as the server: relative links without a scheme, or https:// links. */
  function safeLink(v) {
    if (typeof v !== 'string' || !v || v.length > 300 || /[\s"'<>\\`\u0000-\u001f]/.test(v) || v.startsWith('//')) return '';
    if (/^https:\/\//i.test(v)) { try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password ? v : ''; } catch { return ''; } }
    return /^[a-z][a-z0-9+.-]*:/i.test(v) ? '' : v;
  }
  const originals = {};
  function remember(key, el, prop) { if (el && !(key in originals)) originals[key] = prop === 'content' ? el.getAttribute('content') : el.textContent; return el; }
  function setText(key, el, value) { if (!remember(key, el)) return; el.textContent = value || originals[key]; }

  function announcement(a, respectDismiss) {
    const old = $('#site-announcement');
    if (old) old.remove();
    const text = str(a && a.text, 140);
    if (!a || a.enabled !== true || !text) return;
    const key = `announcement-dismissed:${text}`;
    try { if (respectDismiss && sessionStorage.getItem(key)) return; } catch { /* storage blocked */ }
    const bar = document.createElement('div');
    bar.id = 'site-announcement'; bar.className = 'announcement'; bar.setAttribute('role', 'region'); bar.setAttribute('aria-label', 'Announcement');
    const inner = document.createElement('div'); inner.className = 'container announcement-inner';
    const link = safeLink(a.link);
    const msg = document.createElement(link ? 'a' : 'p');
    msg.className = 'announcement-text'; msg.textContent = text;
    if (link) { msg.href = link; if (/^https:/i.test(link)) { msg.target = '_blank'; msg.rel = 'noopener noreferrer'; } }
    const close = document.createElement('button');
    close.type = 'button'; close.className = 'announcement-close'; close.setAttribute('aria-label', 'Dismiss announcement'); close.textContent = '✕';
    close.addEventListener('click', () => {
      try { sessionStorage.setItem(key, '1'); } catch { /* ignore */ }
      const next = $('.header .brand') || $('main');
      bar.remove(); if (next) next.focus({ preventScroll: true });
    });
    inner.append(msg, close); bar.append(inner);
    document.body.prepend(bar);
  }

  let website = null;
  function applyWebsite(draft, respectDismiss = false) {
    const w = draft && typeof draft === 'object' ? draft : {};
    website = w;
    const sections = w.sections && typeof w.sections === 'object' ? w.sections : {};
    for (const [name, find] of Object.entries(SECTIONS)) {
      const el = find(); if (!el) continue;
      el.classList.toggle('ss-off', sections[name] === false);
      if (NAV[name]) $$(NAV[name], $('.header') || document).forEach((a) => a.classList.toggle('ss-off', sections[name] === false));
    }
    announcement(w.announcement, respectDismiss);
    const seo = w.seo && typeof w.seo === 'object' ? w.seo : {};
    const title = str(seo.title, 70);
    if (title) { if (!('title' in originals)) originals.title = document.title; document.title = document.body.dataset.page === 'home' ? title : `${$('h1') ? $('h1').textContent.trim() : 'Products'} | ${title}`; }
    else if ('title' in originals) document.title = originals.title;
    const meta = remember('description', $('meta[name="description"]'), 'content');
    if (meta) meta.setAttribute('content', str(seo.description, 160) || originals.description);
    const cta = w.cta && typeof w.cta === 'object' ? w.cta : {};
    setText('ctaHeading', $('#contact h2'), str(cta.heading, 80));
    setText('ctaText', $('#contact .cta-inner p'), str(cta.text, 300));
    setText('catalogueIntro', $('.page-head p'), str(w.catalogueIntro, 300));
    return w;
  }
  window.StationerySiteSettings = { apply: (draft) => applyWebsite(draft) };

  async function init() {
    if (!isSite()) return;
    const get = (name) => (window.Stationery && window.Stationery.getJSON ? window.Stationery.getJSON(name) : fetch(`data/${name}.json`, { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(name))))).catch(() => null);
    const [theme, site] = await Promise.all([get('theme'), get('website')]);
    if (theme && !themeApplied) applyLogo(sanitize(theme));
    // Re-applied after main.js has finished (it sets the document title and the bound texts).
    if (site && !website) applyWebsite(site, true);
  }
  const start = () => { init(); };
  if (window.Stationery && window.Stationery.ready) start();
  else document.addEventListener('stationery:ready', start, { once: true });
  // A failed catalogue load never blocks the announcement/sections.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(() => { if (!website) init(); }, 1500));
  else setTimeout(() => { if (!website) init(); }, 1500);
})();
