'use strict';
// Shared helpers for the internal user-friendliness suite (`npm run test:ux`).
// - One Chromium per test file, one real dashboard/gateway per file (tests/support/harness.js: sign-in off,
//   temporary copy of site/, the real Apps Script code in an in-memory Sheets/Drive double).
// - Realistic PUBLISHED sample content is written into that temporary site only (reels on, prices on, a published
//   form, an announcement bar, one saved enquiry and one quotation). The real site/data files are never touched.
// - All external network is blocked; instagram.com gets a tiny stub page so the reel player can "load".
const { before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { startApp } = require('../support/harness');

const AXE_PATH = require.resolve('axe-core');
const VIEWPORTS = [
  { name: 'small Android 360x740', width: 360, height: 740, mobile: true },
  { name: 'iPhone 390x844', width: 390, height: 844, mobile: true },
  { name: 'tablet 768x1024', width: 768, height: 1024, mobile: false },
  { name: 'laptop 1280x800', width: 1280, height: 800, mobile: false },
];
const MOBILE = VIEWPORTS.filter((v) => v.mobile);
const vp = (width) => VIEWPORTS.find((v) => v.width === width);

const REELS = [
  ['https://www.instagram.com/reel/ABCde12345/', 'Gel pens in six colours – smooth ink, quick dry', 'assets/images/prod-pen.svg'],
  ['https://www.instagram.com/reel/XYZ_-98765/', 'Unboxing a carton of A5 hardcover notebooks', 'assets/images/prod-notebook.svg'],
  ['https://www.instagram.com/reel/HLtr0001ab/', 'Highlighter set: chisel tip demo', ''],
  ['https://www.instagram.com/reel/STPLR22xyz/', '', 'assets/images/prod-stapler.svg'],
  ['https://www.instagram.com/reel/PNCL333abc/', '24-shade colour pencils – shade card', 'assets/images/prod-pencils.svg'],
  ['https://www.instagram.com/reel/STKY4444de/', 'Sticky notes in bright colours', ''],
];

/** Publishes realistic sample content into the harness's temporary site (never the real site/). */
async function seedContent(app) {
  const ok = (r, what) => assert.equal(r.status, 200, `${what}: ${JSON.stringify(r.body)}`);
  const reels = { enabled: true, heading: 'Watch our products in action', description: 'Short videos of our stationery range – see the quality before you order.',
    visibleCount: 4, columns: { desktop: 4, tablet: 3, mobile: 2 }, items: REELS.map(([url, caption, thumbnail]) => ({ url, caption, thumbnail })) };
  ok(await app.admin('/api/admin/docs/reels/publish', { method: 'POST', body: { value: reels } }), 'publish reels');
  const item = (pricePerCtn, moqCtn) => ({ pricePerCtn, moqCtn, enabled: true, publicVisible: true });
  const pricing = { enabled: true, publicVisible: true, showEstimate: true, currency: 'INR',
    items: { 'p-gel-pen': item(1250, 5), 'p-highlighter': item(980.5, 2), 'p-notebook': item(2400, 1), 'p-stapler': item(3150, 3) } };
  ok(await app.admin('/api/admin/docs/pricing/publish', { method: 'POST', body: { value: pricing } }), 'publish pricing');
  const form = (await app.admin('/api/admin/docs/form')).body;
  ok(await app.admin('/api/admin/docs/form/publish', { method: 'POST', body: { value: form.published } }), 'publish form');
  const website = (await app.admin('/api/admin/docs/website')).body.published;
  ok(await app.admin('/api/admin/docs/website/publish', { method: 'POST',
    body: { value: { ...website, announcement: { enabled: true, text: 'New stock of Japanese highlighters has arrived', link: 'products.html?cat=writing' } } } }), 'publish website');
  // One real enquiry through the public gateway (token must be at least 1.5 s old) and one quotation.
  const config = await (await app.request('/api/public/config')).json();
  await new Promise((r) => setTimeout(r, 1600));
  const enquiry = await app.request('/api/public/enquiries', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: app.base },
    body: JSON.stringify({ submissionKey: '00000000-0000-4000-8000-000000000001', formVersion: config.formVersion, token: config.token, website: '',
      fields: { name: 'Asha Rao', company: 'Asha Traders', email: 'asha@example.test', phone: '9876543210', city: 'Pune', message: 'Need logo printing on 2 cartons' },
      items: [{ productId: 'p-gel-pen', quantity: 2 }, { productId: 'p-notebook', quantity: 5 }], attachments: [] }) });
  assert.equal(enquiry.status, 201, `seed enquiry: ${await enquiry.text()}`);
  const quotation = { customer: { name: 'Asha Rao', company: 'Asha Traders', address: 'MG Road, Pune', phone: '9876543210', email: 'asha@example.test', gstin: '' },
    company: { name: 'Apex Stationery Imports', address: 'Pune', phone: '+91 98765 43210', email: 'sales@example.com', gstin: '' },
    quotationDate: '2026-12-11', validityDate: '2026-12-26', currency: 'INR', status: 'Draft',
    items: [{ productId: 'p-gel-pen', productName: 'Gel pen', quantity: 3, unit: 'CTN', unitPrice: 1250 }], charges: [], taxes: [], notes: '', terms: '' };
  ok(await app.admin('/api/admin/quotations', { method: 'POST', body: { quotation } }), 'create quotation');
}

/**
 * Registers before/after hooks for a test file: starts the app (+ sample content) and one Chromium.
 * Returns a context object filled in by the time tests run: { app, browser }.
 */
function setup({ seed = true, appOptions = {} } = {}) {
  const ctx = {};
  before(async () => {
    ctx.app = await startApp({ drive: true, ...appOptions });
    if (seed) await seedContent(ctx.app);
    ctx.browser = await chromium.launch();
  });
  after(async () => { await ctx.browser?.close(); await ctx.app?.stop(); });
  return ctx;
}

const INSTAGRAM_STUB = '<!doctype html><html lang="en"><title>Instagram stub</title><body style="margin:0;font:16px sans-serif">Reel player (test stub)</body></html>';

/**
 * New isolated browser context + page at a viewport. Blocks every https:// request except the Instagram stub.
 * Returns { page, context, errors, requests, close }. errors = console errors + uncaught page errors.
 */
async function openPage(ctx, viewport, { reducedMotion, route } = {}) {
  const v = typeof viewport === 'number' ? vp(viewport) : viewport;
  const context = await ctx.browser.newContext({ viewport: { width: v.width, height: v.height }, isMobile: v.mobile, hasTouch: v.mobile,
    deviceScaleFactor: v.mobile ? 2 : 1, reducedMotion: reducedMotion || 'no-preference' });
  await context.route('https://**', (r) => (/^https:\/\/www\.instagram\.com\//.test(r.request().url())
    ? r.fulfill({ status: 200, contentType: 'text/html', body: INSTAGRAM_STUB }) : r.abort('blockedbyclient')));
  if (route) await route(context);
  const page = await context.newPage();
  const errors = [], requests = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('request', (r) => requests.push(r.url()));
  // Own in-flight counter: Playwright's 'networkidle' never re-fires on the dashboard after its preview iframes navigate.
  page._inflight = 0;
  page.on('request', () => page._inflight++);
  page.on('requestfinished', () => page._inflight--);
  page.on('requestfailed', () => page._inflight--);
  return { page, context, errors, requests, close: () => context.close() };
}

/** Opens a customer page and waits until the catalogue, prices, reels and the enquiry form are ready. */
async function gotoSite(ctx, page, path = '/preview/', { pricing = true, reels = true, form = true } = {}) {
  await page.goto(ctx.app.base + path);
  await page.waitForFunction(() => window.Stationery && window.Stationery.ready);
  if (pricing) await page.waitForFunction(() => document.documentElement.classList.contains('pricing-on'));
  if (reels && /\/preview\/(index\.html)?$/.test(path)) await page.waitForSelector('#reels .reel-card');
  if (form) await page.waitForFunction(() => !document.querySelector('#submit-enquiry').disabled);
  await settle(page);
}

/** Opens the dashboard on a tab and waits for it to settle. */
/** Waits until no request has been in flight for `quiet` ms (max `timeout` ms). */
async function settle(page, { quiet = 250, timeout = 8000 } = {}) {
  const end = Date.now() + timeout;
  let calmSince = Date.now();
  while (Date.now() < end) {
    if (page._inflight > 0) calmSince = Date.now();
    else if (Date.now() - calmSince >= quiet) return;
    await page.waitForTimeout(50);
  }
}
async function gotoDashboard(ctx, page, tab = 'overview') {
  await page.goto(`${ctx.app.base}/#${tab}`);
  await page.waitForFunction((t) => window.AdminTabs && window.AdminTabs.current() === t, tab);
  await settle(page);
}
/**
 * Switches dashboard tab the way a person does: on phones the tab list sits behind the "☰ Menu" button,
 * so it is opened first and the tab button is tapped; on wider screens the sidebar button is clicked directly.
 */
async function showTab(page, tab) {
  const toggle = page.locator('#nav-toggle');
  if (await toggle.isVisible() && !(await page.evaluate(() => document.body.classList.contains('nav-open')))) await toggle.click();
  await page.locator(`#tabs [data-tab="${tab}"]`).click();
  await page.waitForFunction((t) => window.AdminTabs.current() === t, tab);
  await settle(page);
  await page.waitForTimeout(100);
}
/** Presses Escape and waits for the drawer/modal close transition (hidden overlays are not measured mid-animation). */
async function closeOverlay(page) {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
}
async function dashboardTabs(page) { return page.$$eval('#tabs [data-tab]', (bs) => bs.map((b) => ({ tab: b.dataset.tab, label: b.textContent.trim() }))); }

/* ---------------- In-page measurements (run with page.evaluate) ---------------- */

// Short CSS-ish description of an element for failure messages.
const DESCRIBE = `(el) => { const id = el.id ? '#' + el.id : ''; const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '';
  const text = (el.getAttribute('aria-label') || el.textContent || el.value || '').trim().replace(/\\s+/g, ' ').slice(0, 40); return el.tagName.toLowerCase() + id + cls + (text ? ' "' + text + '"' : ''); }`;

/**
 * Horizontal overflow: (1) the document scrolls sideways, (2) visible elements stick out of the viewport without
 * a clipping ancestor (catches overflow hidden by body{overflow-x:hidden}), (3) scroll containers that scroll sideways
 * (catches overflow inside the drawer/modals). allowScroll: selectors of intentional horizontal scrollers.
 */
async function overflowReport(page, { allowScroll = [] } = {}) {
  return page.evaluate(({ allowScroll, DESCRIBE }) => {
    const describe = eval(DESCRIBE); // eslint-disable-line no-eval
    const vw = document.documentElement.clientWidth;
    const clipped = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (getComputedStyle(p).overflowX !== 'visible') return true; return false; };
    const sticking = [], scrollers = [];
    for (const el of document.body.querySelectorAll('*')) {
      if (!el.checkVisibility({ visibilityProperty: true })) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      if (r.right > vw + 1 && !clipped(el) && !sticking.some((s) => s.el.contains(el))) sticking.push({ el, text: `${describe(el)} right=${Math.round(r.right)}px` });
      const s = getComputedStyle(el);
      if ((s.overflowX === 'auto' || s.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1 && !allowScroll.some((a) => el.matches(a)))
        scrollers.push(`${describe(el)} scrolls sideways by ${el.scrollWidth - el.clientWidth}px`);
    }
    return { viewport: vw, documentOverflow: document.documentElement.scrollWidth - vw, sticking: sticking.slice(0, 8).map((s) => s.text), scrollers: scrollers.slice(0, 8) };
  }, { allowScroll, DESCRIBE });
}
async function assertNoOverflow(page, label, opts) {
  const r = await overflowReport(page, opts);
  assert.ok(r.documentOverflow <= 1 && !r.sticking.length && !r.scrollers.length,
    `UX: horizontal overflow on ${label} (viewport ${r.viewport}px): page scrolls sideways by ${r.documentOverflow}px.\n  Sticking out: ${r.sticking.join('; ') || 'none'}\n  Sideways scrollers: ${r.scrollers.join('; ') || 'none'}`);
}

/**
 * Tap targets smaller than min×min CSS px among visible interactive elements in scope.
 * Exemptions (WCAG 2.5.8 / 2.5.5 exceptions), applied here and nowhere else:
 *  - inline text links inside running text (the link is part of a sentence with other text in the same block);
 *  - screen-reader-only controls (1×1 px clip) and the hidden honeypot (aria-hidden + tabindex=-1);
 *  - off-canvas elements entirely outside the viewport (closed slide-in navigation);
 *  - checkboxes/radios are measured together with their <label> (the label is part of the target).
 */
async function smallTargets(page, { min = 44, scope = 'body', exempted } = {}) {
  const res = await page.evaluate(({ min, scope, DESCRIBE }) => {
    const describe = eval(DESCRIBE); // eslint-disable-line no-eval
    const root = document.querySelector(scope);
    const sel = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=tab], [tabindex]:not([tabindex="-1"])';
    const fails = [], exempt = [];
    const blockOf = (el) => { let p = el.parentElement; while (p && getComputedStyle(p).display.startsWith('inline')) p = p.parentElement; return p; };
    for (const el of root.querySelectorAll(sel)) {
      if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      if (el.closest('[aria-hidden="true"]') && el.tabIndex < 0) continue;
      let r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) continue;
      if (r.right <= 0 || r.left >= innerWidth) continue;
      if (el.tagName === 'A' && getComputedStyle(el).display === 'inline') {
        const block = blockOf(el);
        const own = el.textContent.trim().length, all = (block ? block.textContent : '').replace(/\s+/g, ' ').trim().length;
        const otherLinks = block ? [...block.querySelectorAll('a')].reduce((n, a) => n + a.textContent.trim().length, 0) : own;
        if (all - otherLinks > 15) { const r0 = el.getBoundingClientRect(); if (r0.width < min - 0.5 || r0.height < min - 0.5) exempt.push(`${describe(el)} (inline text link, ${Math.round(r0.width)}×${Math.round(r0.height)}px)`); continue; } // a sentence with other text around the link
      }
      if (el.matches('input[type=checkbox], input[type=radio]')) {
        const label = el.closest('label') || (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`));
        if (label) { const l = label.getBoundingClientRect(); r = { width: Math.max(r.right, l.right) - Math.min(r.left, l.left), height: Math.max(r.bottom, l.bottom) - Math.min(r.top, l.top) }; }
      }
      if (r.width < min - 0.5 || r.height < min - 0.5) fails.push(`${describe(el)} is ${Math.round(r.width)}×${Math.round(r.height)}px`);
    }
    return { fails, exempt };
  }, { min, scope, DESCRIBE });
  if (exempted) exempted.push(...res.exempt);
  return res.fails;
}

/**
 * Text legibility in scope: visible text smaller than minText px, running text with line-height below minLine,
 * and text inputs/selects/textareas below minInput px (iOS Safari zooms the page when a smaller field is focused).
 * Exemptions (with reasons):
 *  - `.tag` category labels: uppercase, bold, letter-spaced metadata (also shown as filter chips/headings); must stay >= 12px;
 *  - glyph-only text of 1–2 characters (✕ ☰ − + →) is icon content, not reading text, for the line-height rule;
 *  - buttons and form controls are single-line controls; the line-height rule applies to reading text only.
 */
async function legibility(page, { minText = 14, minLine = 1.3, minInput = 16, scope = 'body', checkText = true } = {}) {
  return page.evaluate(({ minText, minLine, minInput, scope, checkText, DESCRIBE }) => {
    const describe = eval(DESCRIBE); // eslint-disable-line no-eval
    const root = document.querySelector(scope);
    const text = [], lines = [], inputs = [];
    const visible = (el) => { if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false; const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1 && r.right > 0 && r.left < innerWidth; };
    if (checkText) {
      for (const el of root.querySelectorAll('*')) {
        if (/^(SCRIPT|STYLE|OPTION|SELECT|TEXTAREA|INPUT|svg|path|TITLE)$/i.test(el.tagName)) continue;
        const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').replace(/\s+/g, ' ').trim();
        if (!own || !visible(el)) continue;
        if (el.closest('[aria-hidden="true"]') && el.closest('.enquiry-trap')) continue;
        const s = getComputedStyle(el), size = parseFloat(s.fontSize);
        const isTag = el.matches('.tag');
        if (size < (isTag ? 12 : minText) - 0.05) text.push(`${describe(el)} ${size.toFixed(1)}px`);
        if (own.length > 2 && !el.closest('button, select, label.btn, .btn')) {
          const lh = s.lineHeight === 'normal' ? 1.2 : parseFloat(s.lineHeight) / size;
          if (lh < minLine - 0.005) lines.push(`${describe(el)} line-height ${lh.toFixed(2)}`);
        }
      }
    }
    for (const el of root.querySelectorAll('input, select, textarea')) {
      if (el.matches('[type=checkbox], [type=radio], [type=file], [type=hidden], [type=range], [type=color], [type=submit], [type=button]') || !visible(el)) continue;
      if (el.closest('[aria-hidden="true"]') && el.tabIndex < 0) continue;
      const size = parseFloat(getComputedStyle(el).fontSize);
      if (size < minInput - 0.05) inputs.push(`${describe(el)} ${size.toFixed(1)}px`);
    }
    return { text: text.slice(0, 15), lines: lines.slice(0, 15), inputs: inputs.slice(0, 15) };
  }, { minText, minLine, minInput, scope, checkText, DESCRIBE });
}

/** axe-core WCAG 2.0 A/AA + 2.1 AA scan; returns serious/critical violations as readable strings. */
async function axe(page, { include } = {}) {
  if (!(await page.evaluate(() => !!window.axe))) await page.addScriptTag({ path: AXE_PATH });
  const violations = await page.evaluate(async (include) => {
    const r = await window.axe.run(include ? { include: [include] } : document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] }, resultTypes: ['violations'] });
    return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => ({ id: v.id, impact: v.impact, help: v.help, targets: v.nodes.slice(0, 6).map((n) => `${n.target.join(' ')}${n.failureSummary ? ` (${n.failureSummary.split('\n').slice(1, 2).join('').trim().slice(0, 120)})` : ''}`) }));
  }, include || null);
  return violations.map((v) => `[${v.impact}] ${v.id}: ${v.help}\n      ${v.targets.join('\n      ')}`);
}

/** Opens the enquiry drawer the way a visitor does (header button; on phones it sits next to the menu). */
async function openDrawer(page) {
  const btn = page.locator('[data-open-enquiry]:visible').first();
  if (!(await btn.count())) { await page.click('.menu-btn'); }
  await page.locator('[data-open-enquiry]:visible').first().click();
  await page.waitForSelector('#enquiry-drawer.open');
  await page.waitForTimeout(350); // slide-in transition
}
async function addFirstProduct(page) {
  await page.locator('#featured-grid [data-add], #product-grid [data-add]').first().click();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('enquiryList') || '[]').length > 0);
}
async function openReel(page) {
  await page.locator('#reels .reel-card').first().click();
  await page.waitForSelector('.reel-modal:not([hidden]) iframe');
  await page.waitForTimeout(100);
}
async function openProductModal(page) {
  await page.locator('[data-view]').first().click();
  await page.waitForSelector('#product-modal.open');
}

module.exports = { VIEWPORTS, MOBILE, vp, setup, seedContent, openPage, gotoSite, gotoDashboard, showTab, dashboardTabs, settle, closeOverlay,
  overflowReport, assertNoOverflow, smallTargets, legibility, axe, openDrawer, addFirstProduct, openReel, openProductModal, AXE_PATH };
