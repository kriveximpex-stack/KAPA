'use strict';
// UX flows F1–F5: task efficiency of the enquiry flow on a phone, performance hygiene, robustness when data files are
// missing or broken, dashboard friendliness for a non-technical owner, and theme safety (poor contrast is refused).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');

const ctx = H.setup();
const list = (xs) => xs.map((x) => `  - ${x}`).join('\n');

// Console noise that is caused by the test set-up, not by the product: every https:// request is aborted on purpose
// (Google Fonts etc.), and a data file the test itself answers with 404 is logged by Chromium as a failed resource.
const EXPECTED_NOISE = /ERR_BLOCKED_BY_CLIENT|Failed to load resource: the server responded with a status of 404/;
const realErrors = (errors) => errors.filter((e) => !EXPECTED_NOISE.test(e));

/* ---------- F1. Task efficiency: home → confirmed enquiry on a phone ---------- */
test('F1: on a 390x844 phone a visitor goes from the home page to a saved enquiry (3 CTN) with a reference number in at most 12 interactions', async () => {
  const { page, errors, close } = await H.openPage(ctx, H.vp(390));
  try {
    await H.gotoSite(ctx, page, '/preview/');
    const loadedAt = Date.now();
    let interactions = 0; const steps = [];
    const tap = async (loc, what) => { interactions++; steps.push(`tap ${what}`); await loc.click(); };
    const type = async (loc, text, what) => { interactions++; steps.push(`type ${what}`); await loc.fill(text); };

    const add = page.locator('#featured-grid [data-add]').first();
    const productId = await add.getAttribute('data-add');
    await tap(add, '+ Enquiry on the first featured product');
    // The enquiry list button sits in the header; on phones it may be behind the ☰ menu.
    if (!(await page.locator('[data-open-enquiry]:visible').count())) await tap(page.locator('.menu-btn'), '☰ menu');
    await tap(page.locator('[data-open-enquiry]:visible').first(), 'Enquiry list');
    await page.waitForSelector('#enquiry-drawer.open');
    const plus = page.locator('#enquiry-items [data-step="1"]').first();
    await tap(plus, '+ (2 CTN)');
    await tap(plus, '+ (3 CTN)');
    assert.equal(await page.locator('#enquiry-items [data-qty]').first().inputValue(), '3', 'UX: two taps on + did not make the quantity 3 CTN');
    // Fill only what the form requires: every required field plus one contact route (the form asks for email OR mobile).
    const required = await page.$$eval('#enquiry-drawer [data-field-id]:is(input,textarea,select)[required], #enquiry-drawer [data-field-id]:is(input,textarea,select)[aria-required="true"]',
      (els) => [...new Set(els.map((e) => e.dataset.fieldId))]);
    const values = { name: 'Ravi Kumar', phone: '9876543210', email: 'ravi@example.test', company: 'Kumar Stores', city: 'Pune', pincode: '411001' };
    for (const id of required) await type(page.locator(`#enquiry-drawer [data-field-id="${id}"]:is(input,textarea)`), values[id] || 'Test', id);
    if (!required.includes('phone') && !required.includes('email')) await type(page.locator('#enquiry-drawer [data-field-id="phone"]:is(input)'), values.phone, 'mobile number');
    // The public form rejects submissions made less than 1.5 s after the page loaded (anti-spam). A person cannot fill
    // it that fast, but this script can, so it waits out the remainder. This is not counted as an interaction.
    await page.waitForTimeout(Math.max(0, loadedAt + 1700 - Date.now()));
    await tap(page.locator('#submit-enquiry'), 'Submit enquiry');
    await page.waitForFunction(() => /Reference:/.test(document.querySelector('#submission-status').textContent), null, { timeout: 15000 })
      .catch(async () => assert.fail(`UX: no confirmation after submitting. Status says: "${await page.textContent('#submission-status')}"`));
    const status = await page.textContent('#submission-status');
    const ref = status.match(/Reference: ([A-Za-z0-9_-]+)/)?.[1];
    assert.ok(ref, `UX: the confirmation has no reference number: "${status}"`);
    assert.ok(await page.locator('#submission-status').isVisible(), 'UX: the confirmation message is not visible');
    assert.ok(interactions <= 12, `UX: the enquiry took ${interactions} interactions (budget 12):\n${list(steps)}`);
    console.log(`# F1 measured: ${interactions} interactions (${steps.join(' → ')}); reference ${ref}`);

    const enquiry = ctx.app.gas.table('Enquiries').find((r) => r['Enquiry ID'] === ref);
    assert.ok(enquiry, `UX: enquiry ${ref} shown to the visitor is not in the Enquiries sheet`);
    const items = ctx.app.gas.table('Enquiry_Items').filter((r) => r['Enquiry ID'] === ref);
    assert.equal(items.length, 1, `UX: expected 1 item row for ${ref}, found ${items.length}`);
    assert.equal(items[0]['Product ID'], productId);
    assert.equal(Number(items[0].Quantity), 3, 'UX: the sheet does not show the 3 CTN the visitor chose');
    assert.equal(items[0]['Quantity Unit'], 'CTN');
    assert.deepEqual(realErrors(errors), [], 'UX: errors in the browser console during the enquiry flow');
  } finally { await close(); }
});

test('F1b: the CTN quantity box never goes below 1 and turns decimals, negatives and letters into a sensible whole number', async () => {
  const { page, close } = await H.openPage(ctx, H.vp(390));
  try {
    await H.gotoSite(ctx, page, '/preview/');
    await page.evaluate(() => localStorage.removeItem('enquiryList'));
    await H.gotoSite(ctx, page, '/preview/');
    await H.addFirstProduct(page);
    await H.openDrawer(page);
    const box = page.locator('#enquiry-items [data-qty]').first();
    const minus = page.locator('#enquiry-items [data-step="-1"]').first();
    const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('enquiryList'))[0].qty);
    const enter = async (text) => { await box.fill(text); await box.blur(); return { shown: await box.inputValue(), saved: await stored() }; };

    await minus.click(); await minus.click();
    assert.equal(await box.inputValue(), '1', 'UX: the − button took the quantity below 1 CTN');
    assert.equal(await stored(), 1);
    const problems = [];
    const expect = async (text, want, why) => { const r = await enter(text); if (r.shown !== String(want) || r.saved !== want) problems.push(`typing "${text}" gave box "${r.shown}" / saved ${r.saved}; expected ${want} (${why})`); };
    await expect('2.5', 2, 'cartons are whole numbers – the decimal part is dropped, not glued on as 25');
    await expect('7', 7, 'plain number');
    await expect('-4', 4, 'no negative quantities');
    await expect('abc', 4, 'letters are ignored and the last good quantity is kept');
    await expect('0', 1, 'at least 1 CTN');
    await expect('12abc', 12, 'trailing letters are dropped');
    await expect('1,200', 1200, 'a thousands separator is not a decimal point');
    // Typed key by key (not pasted): "2.5" must not become 25, and "1,200" typed with a comma stays 1200.
    const typeKeys = async (text) => { await box.fill(''); await box.pressSequentially(text); await box.blur(); return { shown: await box.inputValue(), saved: await stored() }; };
    for (const [text, want] of [['2.5', 2], ['10.75', 10], ['1,200', 1200], ['36', 36]]) {
      const r = await typeKeys(text);
      if (r.shown !== String(want) || r.saved !== want) problems.push(`typing "${text}" key by key gave box "${r.shown}" / saved ${r.saved}; expected ${want}`);
    }
    assert.equal(problems.length, 0, `UX: the CTN quantity box accepted bad input:\n${list(problems)}`);
    assert.equal(await box.getAttribute('inputmode'), 'numeric', 'UX: phones should show the number keypad for quantities');
  } finally { await close(); }
});

/* ---------- F2. Performance hygiene ---------- */
// Budget for the home page's own JavaScript + CSS (uncompressed bytes). Measured 114 KB (6 JS + 5 CSS files) when the
// test was written; the budget is that plus about 20 %, so a large accidental addition (a library, a duplicated file) fails.
const HOME_ASSET_BUDGET = 136 * 1024;

test('F2: the home page is light – below-the-fold images lazy-load, no Instagram before a reel is opened, JS+CSS within budget', async () => {
  const { page, requests, close } = await H.openPage(ctx, H.vp(390));
  try {
    await H.gotoSite(ctx, page, '/preview/');
    const eager = await page.evaluate(() => [...document.images].filter((img) => img.getBoundingClientRect().top > innerHeight && img.loading !== 'lazy')
      .map((img) => `${img.getAttribute('src')} (top ${Math.round(img.getBoundingClientRect().top)}px)`));
    assert.deepEqual(eager, [], `UX: images below the first screen load immediately instead of lazily:\n${list(eager)}`);
    const lazyCount = await page.evaluate(() => [...document.images].filter((i) => i.loading === 'lazy').length);

    assert.equal(await page.locator('iframe').count(), 0, 'UX: an iframe (Instagram embed) is on the page before any reel was opened');
    const insta = requests.filter((u) => /instagram\.com|cdninstagram|fbcdn/.test(u));
    assert.deepEqual(insta, [], 'UX: the home page contacted Instagram before a reel was opened (slower page, privacy)');

    const assets = await page.evaluate(() => performance.getEntriesByType('resource')
      .filter((e) => e.name.startsWith(location.origin) && /\.(js|css)(\?|$)/.test(new URL(e.name).pathname))
      .map((e) => ({ name: new URL(e.name).pathname.split('/').pop(), bytes: e.decodedBodySize, transfer: e.transferSize })));
    const total = assets.reduce((n, a) => n + a.bytes, 0);
    console.log(`# F2 measured: ${assets.length} JS/CSS files, ${(total / 1024).toFixed(1)} KB uncompressed (budget ${HOME_ASSET_BUDGET / 1024} KB); ${lazyCount} lazy images; ` +
      `largest: ${assets.sort((a, b) => b.bytes - a.bytes).slice(0, 3).map((a) => `${a.name} ${(a.bytes / 1024).toFixed(1)} KB`).join(', ')}`);
    assert.ok(assets.length >= 5, `could not measure the page's JS/CSS (found ${assets.length} files)`);
    assert.ok(total <= HOME_ASSET_BUDGET, `UX: home page JS+CSS is ${(total / 1024).toFixed(1)} KB, over the ${HOME_ASSET_BUDGET / 1024} KB budget:\n${list(assets.map((a) => `${a.name} ${a.bytes} B`))}`);

    // Opening a reel is what loads Instagram – and only then.
    await H.openReel(page);
    assert.equal(await page.locator('.reel-modal iframe[src*="instagram.com"]').count(), 1, 'UX: opening a reel did not load the Instagram player');
  } finally { await close(); }
});

/* ---------- F3. Robustness ---------- */
const OPTIONAL_DATA = ['reels', 'pricing', 'website', 'form'];
for (const file of OPTIONAL_DATA) {
  for (const [kind, reply] of [['missing (404)', { status: 404, contentType: 'text/plain', body: 'Not found' }], ['broken JSON', { status: 200, contentType: 'application/json', body: '{"enabled": true, "items": [' }]]) {
    test(`F3: the catalogue still works when data/${file}.json is ${kind}`, async () => {
      const route = (context) => context.route(new RegExp(`/data/${file}\\.json(\\?|$)`), (r) => r.fulfill(reply));
      const { page, errors, close } = await H.openPage(ctx, H.vp(390), { route });
      try {
        for (const path of ['/preview/', '/preview/products.html']) {
          await page.goto(ctx.app.base + path);
          await page.waitForFunction(() => window.Stationery && window.Stationery.ready, null, { timeout: 10000 })
            .catch(() => assert.fail(`UX: ${path} never finished loading when data/${file}.json is ${kind}`));
          await H.settle(page);
          const grid = path === '/preview/' ? '#featured-grid' : '#product-grid';
          const cards = await page.locator(`${grid} .card`).count();
          assert.ok(cards > 0, `UX: no products shown on ${path} when data/${file}.json is ${kind}`);
        }
        // The visitor can still add a product and sees an enquiry form with a name field.
        await H.addFirstProduct(page);
        await H.openDrawer(page);
        assert.ok(await page.locator('#enquiry-drawer [data-field-id="name"]:is(input)').isVisible(), `UX: the enquiry form is missing when data/${file}.json is ${kind}`);
        const pageErrors = errors.filter((e) => e.startsWith('pageerror'));
        assert.deepEqual(pageErrors, [], `UX: script crashed when data/${file}.json is ${kind}`);
      } finally { await close(); }
    });
  }
}

test('F3b: no console errors or script crashes on any customer page or dashboard tab', async () => {
  const problems = [];
  for (const v of [H.vp(390), H.vp(1280)]) {
    const { page, errors, close } = await H.openPage(ctx, v);
    try {
      for (const path of ['/preview/', '/preview/products.html', '/preview/404.html']) {
        errors.length = 0;
        await page.goto(ctx.app.base + path);
        await page.waitForLoadState('load');
        await H.settle(page);
        if (path === '/preview/') { await H.openProductModal(page); await H.closeOverlay(page); await H.openReel(page); await H.closeOverlay(page); await H.openDrawer(page); await H.closeOverlay(page); }
        problems.push(...realErrors(errors).map((e) => `${v.width}px ${path}: ${e}`));
      }
      errors.length = 0;
      await H.gotoDashboard(ctx, page);
      for (const { tab } of await H.dashboardTabs(page)) {
        errors.length = 0;
        await H.showTab(page, tab);
        problems.push(...realErrors(errors).map((e) => `${v.width}px dashboard #${tab}: ${e}`));
      }
    } finally { await close(); }
  }
  assert.deepEqual(problems, [], `UX: errors in the browser console:\n${list(problems)}`);
});

test('F3c: with "reduce motion" switched on, cards and buttons do not move and the carousel does not slide by itself', async () => {
  const { page, close } = await H.openPage(ctx, H.vp(1280), { reducedMotion: 'reduce' });
  try {
    await H.gotoSite(ctx, page, '/preview/');
    const moving = [];
    for (const sel of ['#featured-grid .card', '#category-grid .card', '#reels .reel-card', '#featured-grid .btn']) {
      const el = page.locator(sel).first();
      if (!(await el.count())) continue;
      await el.scrollIntoViewIfNeeded();
      await el.hover();
      await page.waitForTimeout(400);
      const t = await el.evaluate((e) => getComputedStyle(e).transform);
      if (t !== 'none' && t !== 'matrix(1, 0, 0, 1, 0, 0)') moving.push(`${sel} moves on hover (transform ${t})`);
    }
    const slide = () => page.evaluate(() => [...document.querySelectorAll('.slide')].findIndex((s) => s.classList.contains('active')));
    const first = await slide();
    await page.waitForTimeout(6600);
    if (first >= 0 && (await slide()) !== first) moving.push('the homepage carousel changes slide on its own');
    assert.deepEqual(moving, [], `UX: motion despite "prefers-reduced-motion: reduce":\n${list(moving)}`);
    // Sanity check that the test can see motion at all: without the setting the card does lift on hover.
    const { page: p2, close: c2 } = await H.openPage(ctx, H.vp(1280));
    try {
      await H.gotoSite(ctx, p2, '/preview/');
      const card = p2.locator('#featured-grid .card').first();
      await card.scrollIntoViewIfNeeded(); await card.hover(); await p2.waitForTimeout(400);
      assert.notEqual(await card.evaluate((e) => getComputedStyle(e).transform), 'none', 'self-check: the card hover lift could not be observed, so this test proves nothing');
    } finally { await c2(); }
  } finally { await close(); }
});

/* ---------- F4. Dashboard friendliness for a non-technical owner (phone) ---------- */
test('F4: on a phone the dashboard ☰ Menu opens and closes, every tab is reachable and each section explains itself with a heading and help text', async () => {
  const { page, close } = await H.openPage(ctx, H.vp(390));
  try {
    await H.gotoDashboard(ctx, page);
    const toggle = page.locator('#nav-toggle');
    assert.ok(await toggle.isVisible(), 'UX: no ☰ Menu button on a phone');
    const isOpen = () => page.evaluate(() => document.body.classList.contains('nav-open'));
    await toggle.click();
    assert.equal(await isOpen(), true, 'UX: ☰ Menu did not open');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true', 'UX: ☰ Menu does not tell screen readers it is open');
    assert.ok(await page.locator('#tabs [data-tab="enquiries"]').isVisible(), 'UX: tab list not visible with the menu open');
    await toggle.click();
    assert.equal(await isOpen(), false, 'UX: ☰ Menu did not close again');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');

    const problems = [];
    const tabs = await H.dashboardTabs(page);
    for (const { tab, label } of tabs) {
      await H.showTab(page, tab);
      if (await isOpen()) problems.push(`${label}: the menu stays open over the section after choosing it`);
      const info = await page.evaluate((tab) => {
        const panel = document.querySelector(`[data-panel="${tab}"]`);
        const shown = (e) => e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().height > 0;
        const heading = [...panel.querySelectorAll('h1, h2')].find(shown);
        const help = [...panel.querySelectorAll('p, small, .help, .muted')].filter(shown).map((e) => e.textContent.trim()).find((t) => t.length >= 25);
        return { visible: shown(panel), heading: heading?.textContent.trim(), help };
      }, tab);
      if (!info.visible) problems.push(`${label}: section not shown after choosing the tab`);
      if (!info.heading) problems.push(`${label}: no visible heading`);
      if (!info.help) problems.push(`${label}: no visible help/description text (≥ 25 characters)`);
    }
    assert.equal(tabs.length >= 15, true, `expected at least 15 dashboard tabs, found ${tabs.length}`);
    assert.deepEqual(problems, [], `UX: dashboard sections a non-technical owner may not understand:\n${list(problems)}`);
  } finally { await close(); }
});

test('F4b: dashboard buttons that delete or discard ask for confirmation first; publishing shows a status message', async () => {
  const { page, close } = await H.openPage(ctx, H.vp(1280));
  try {
    await H.gotoDashboard(ctx, page);
    const problems = [], refused = [];
    // Press a destructive button and cancel the browser confirm dialog; nothing must change.
    const mustConfirm = async (tab, locator, what) => {
      await H.showTab(page, tab);
      const btn = page.locator(locator).first();
      if (!(await btn.count())) { problems.push(`${what}: button not found (${locator})`); return; }
      let message = null;
      const onDialog = (d) => { message = d.message(); d.dismiss(); };
      page.on('dialog', onDialog);
      await btn.click();
      await page.waitForTimeout(300);
      page.off('dialog', onDialog);
      // A delete the dashboard refuses outright (a category that still has products) is just as safe, provided it explains why.
      const refusal = !message && await page.locator('#toast.show.err').count() ? (await page.textContent('#toast')).trim() : '';
      if (refusal) { if (refusal.length < 20) problems.push(`${what}: refused without a clear reason ("${refusal}")`); else refused.push(`${what}: "${refusal}"`); return; }
      if (!message) problems.push(`${what}: no confirmation was asked`);
      else if (message.length < 20) problems.push(`${what}: confirmation "${message}" does not explain what will happen`);
    };
    const dataBefore = (await ctx.app.admin('/api/data')).body;
    await mustConfirm('products', '#products-table button:has-text("Delete")', 'Products → Delete');
    await mustConfirm('categories', '#categories-table button:has-text("Delete")', 'Categories → Delete');
    await mustConfirm('carousel', '#carousel-table button:has-text("Delete")', 'Carousel → Delete');
    await mustConfirm('reels', '#reels-root button:has-text("Remove")', 'Reels → Remove reel');
    await mustConfirm('reels', '#reels-root button:has-text("Reset to default")', 'Reels → Reset to default');
    await mustConfirm('reels', '#reels-root button:has-text("Cancel changes")', 'Reels → Cancel changes');
    await mustConfirm('publish', '#cleanup-btn', 'Publish → Remove unused images');
    assert.deepEqual(problems, [], `UX: destructive actions without a confirmation:\n${list(problems)}`);
    if (refused.length) console.log(`# F4b: refused with an explanation instead of a confirm: ${refused.join('; ')}`);
    assert.deepEqual((await ctx.app.admin('/api/data')).body, dataBefore, 'cancelling the confirmation still deleted something');

    // Publish shows a status message in plain words (reels: publishing the unchanged collection is harmless).
    await H.showTab(page, 'reels');
    await page.locator('#reels-root button:has-text("Publish")').first().click();
    const status = page.locator('#reels-root .publish-status');
    await page.waitForFunction(() => /publish/i.test(document.querySelector('#reels-root .publish-status')?.textContent || '') && /ok/.test(document.querySelector('#reels-root .publish-status').className), null, { timeout: 8000 })
      .catch(async () => assert.fail(`UX: no success message after Publish. Status: "${await status.textContent()}"`));
    assert.ok(await status.isVisible(), 'UX: the publish status message is not visible');
    assert.equal(await status.getAttribute('role'), 'status', 'UX: the publish message is not announced to screen readers');
  } finally { await close(); }
});

/* ---------- F5. Theme safety ---------- */
test('F5: publishing a theme with unreadable text colour is refused with a plain-language explanation', async () => {
  const before = (await ctx.app.admin('/api/admin/docs/theme')).body.published;
  const { page, close } = await H.openPage(ctx, H.vp(1280));
  try {
    await H.gotoDashboard(ctx, page, 'theme');
    const hex = page.getByLabel('Body text', { exact: true });
    await hex.fill('#dddddd');
    await page.locator('#theme-root button:has-text("Publish")').first().click();
    const status = page.locator('#theme-root .publish-status');
    await page.waitForFunction(() => /err/.test(document.querySelector('#theme-root .publish-status')?.className || ''), null, { timeout: 8000 })
      .catch(async () => assert.fail(`UX: no error shown after publishing a low-contrast theme. Status: "${await status.textContent()}"`));
    const text = (await status.textContent()).trim();
    assert.ok(await status.isVisible(), 'UX: the refusal message is not visible');
    assert.match(text, /Body text/, `UX: the message does not say which colour is the problem: "${text}"`);
    assert.match(text, /contrast .*needs at least 4\.5:1/i, `UX: the message does not say what is needed: "${text}"`);
    assert.doesNotMatch(text, /\b(400|JSON|undefined|null|stack|Error:)\b/, `UX: the message contains technical jargon: "${text}"`);
    // The on-page contrast checklist also flags it before publishing.
    assert.ok(await page.locator('#theme-root .theme-check.fail').count() > 0, 'UX: the contrast checklist does not flag the unreadable colour');
    const after = (await ctx.app.admin('/api/admin/docs/theme')).body.published;
    assert.equal(after.textColor, before.textColor, 'the unreadable theme was published anyway');
  } finally { await close(); }
});
