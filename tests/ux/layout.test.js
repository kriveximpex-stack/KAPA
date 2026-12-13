'use strict';
// UX checks 1–3: no sideways scrolling, finger-sized tap targets and legible text at phone, tablet and laptop sizes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');

const ctx = H.setup();

/* ---------- 0. The checkers themselves catch problems (guards against a silently passing suite) ---------- */
test('UX 0: the overflow, tap-target and legibility checkers report a deliberately broken element', async () => {
  const { page, close } = await H.openPage(ctx, H.vp(360));
  try {
    await H.gotoSite(ctx, page, '/preview/');
    await page.evaluate(() => {
      const d = document.createElement('div'); d.id = 'ux-probe';
      d.innerHTML = '<div style="width:500px;height:20px;font-size:11px;line-height:1">too wide and tiny</div><button style="width:20px;height:20px;padding:0">x</button><input style="font-size:13px">';
      document.querySelector('main').prepend(d);
    });
    const o = await H.overflowReport(page);
    assert.ok(o.documentOverflow > 0 || o.sticking.length, 'overflow checker missed a 500px-wide box at 360px');
    assert.ok((await H.smallTargets(page, { scope: '#ux-probe' })).some((f) => f.startsWith('button')), 'tap-target checker missed a 20×20 button');
    const l = await H.legibility(page, { scope: '#ux-probe' });
    assert.ok(l.text.length && l.lines.length && l.inputs.length, `legibility checker missed tiny text / tight lines / 13px input: ${JSON.stringify(l)}`);
  } finally { await close(); }
});

/* ---------- 1. No horizontal overflow ---------- */
for (const v of H.VIEWPORTS) {
  test(`UX 1 (${v.name}): customer pages never scroll sideways – home, catalogue, enquiry drawer, product details, reel player`, async () => {
    const { page, close } = await H.openPage(ctx, v);
    try {
      await H.gotoSite(ctx, page, '/preview/');
      await H.assertNoOverflow(page, 'home page');
      await H.addFirstProduct(page);
      await H.openDrawer(page);
      await H.assertNoOverflow(page, 'home page with the enquiry drawer open');
      // Submitting empty shows errors and the summary – the longest version of the drawer.
      await page.click('#submit-enquiry');
      await H.assertNoOverflow(page, 'enquiry drawer showing validation errors');
      await H.closeOverlay(page);
      await H.openProductModal(page);
      await H.assertNoOverflow(page, 'product details pop-up');
      await H.closeOverlay(page);
      await H.openReel(page);
      await H.assertNoOverflow(page, 'reel video pop-up');
      await H.closeOverlay(page);
      await H.gotoSite(ctx, page, '/preview/products.html');
      await H.assertNoOverflow(page, 'product catalogue');
      if (v.mobile) {
        await page.click('.menu-btn');
        await H.assertNoOverflow(page, 'catalogue with the mobile menu open');
      }
    } finally { await close(); }
  });

  test(`UX 1 (${v.name}): every dashboard tab fits the screen without sideways scrolling`, async () => {
    const { page, close } = await H.openPage(ctx, v);
    try {
      await H.gotoDashboard(ctx, page);
      // Wide data tables are allowed to scroll inside their own box (the page itself must not).
      const allowScroll = ['.table-wrap', '.enq-table-wrap', '.qt-table-wrap', '.pr-table-wrap', '.changes', '#publish-log', '.att-table-wrap'];
      for (const { tab, label } of await H.dashboardTabs(page)) {
        await H.showTab(page, tab);
        const r = await H.overflowReport(page, { allowScroll });
        assert.ok(r.documentOverflow <= 1 && !r.sticking.length && !r.scrollers.length,
          `UX: dashboard tab "${label}" overflows at ${v.width}px: page scrolls sideways by ${r.documentOverflow}px.\n  Sticking out: ${r.sticking.join('; ') || 'none'}\n  Sideways scrollers: ${r.scrollers.join('; ') || 'none'}`);
      }
    } finally { await close(); }
  });
}

/* ---------- 2. Tap targets ---------- */
for (const v of H.MOBILE) {
  test(`UX 2 (${v.name}): every button and link on the customer site is at least 44×44 px`, async (t) => {
    const { page, close } = await H.openPage(ctx, v);
    try {
      const problems = [], exempted = [];
      // WCAG 2.5.8 exception: links inside a sentence of running text are exempt; they are listed (not hidden) below.
      const check = async (where, scope) => {
        const ex = [];
        for (const f of await H.smallTargets(page, { min: 44, scope, exempted: ex })) problems.push(`${where}: ${f}`);
        ex.forEach((e) => exempted.push(`${where}: ${e}`));
      };
      await H.gotoSite(ctx, page, '/preview/');
      await check('home', 'body');
      await page.click('.menu-btn');
      await check('home, menu open', '.header');
      await page.click('.menu-btn');
      await H.addFirstProduct(page);
      await H.openDrawer(page);
      await check('enquiry drawer', '#enquiry-drawer');
      await H.closeOverlay(page);
      await H.openProductModal(page);
      await check('product pop-up', '#product-modal');
      await H.closeOverlay(page);
      await H.openReel(page);
      await check('reel pop-up', '.reel-modal');
      await H.closeOverlay(page);
      await H.gotoSite(ctx, page, '/preview/products.html');
      await check('catalogue', 'main');
      await check('footer', '.footer');
      t.diagnostic(`Exempt inline text links (WCAG 2.5.8): ${exempted.length ? exempted.join('; ') : 'none'}`);
      assert.deepEqual(problems, [], `UX: tap targets smaller than 44×44 px at ${v.width}px (hard to hit with a thumb):\n  ${problems.join('\n  ')}`);
    } finally { await close(); }
  });

  test(`UX 2 (${v.name}): dashboard controls are at least 40×40 px on every tab`, async () => {
    const { page, close } = await H.openPage(ctx, v);
    try {
      await H.gotoDashboard(ctx, page);
      const problems = [];
      for (const f of await H.smallTargets(page, { min: 40, scope: '#nav-toggle' })) problems.push(`menu button: ${f}`);
      await page.click('#nav-toggle');
      for (const f of await H.smallTargets(page, { min: 40, scope: '#sidebar' })) problems.push(`menu: ${f}`);
      await page.click('#nav-toggle');
      for (const { tab, label } of await H.dashboardTabs(page)) {
        await H.showTab(page, tab);
        for (const f of await H.smallTargets(page, { min: 40, scope: '#main' })) problems.push(`${label}: ${f}`);
      }
      assert.deepEqual(problems, [], `UX: dashboard controls smaller than 40×40 px at ${v.width}px:\n  ${problems.join('\n  ')}`);
    } finally { await close(); }
  });
}

/* ---------- 3. Legibility ---------- */
for (const v of H.MOBILE) {
  test(`UX 3 (${v.name}): customer text is at least 14px with line-height ≥ 1.3, and form fields are 16px (no iOS zoom)`, async () => {
    const { page, close } = await H.openPage(ctx, v);
    try {
      const problems = [];
      const check = async (where, scope) => {
        const r = await H.legibility(page, { scope });
        r.text.forEach((x) => problems.push(`${where}: text too small – ${x}`));
        r.lines.forEach((x) => problems.push(`${where}: lines too tight – ${x}`));
        r.inputs.forEach((x) => problems.push(`${where}: form field below 16px (iOS zooms in) – ${x}`));
      };
      await H.gotoSite(ctx, page, '/preview/');
      await check('home', 'body');
      await H.addFirstProduct(page);
      await H.openDrawer(page);
      await page.click('#submit-enquiry');
      await check('enquiry drawer', '#enquiry-drawer');
      await H.closeOverlay(page);
      await H.openProductModal(page);
      await check('product pop-up', '#product-modal');
      await H.closeOverlay(page);
      await H.gotoSite(ctx, page, '/preview/products.html');
      await check('catalogue', 'main');
      assert.deepEqual(problems, [], `UX: hard-to-read text at ${v.width}px:\n  ${problems.join('\n  ')}`);
    } finally { await close(); }
  });

  test(`UX 3 (${v.name}): dashboard form fields are 16px on phones (no iOS zoom while typing)`, async () => {
    const { page, close } = await H.openPage(ctx, v);
    try {
      await H.gotoDashboard(ctx, page);
      const problems = [];
      for (const { tab, label } of await H.dashboardTabs(page)) {
        await H.showTab(page, tab);
        const r = await H.legibility(page, { scope: '#main', checkText: false });
        r.inputs.forEach((x) => problems.push(`${label}: ${x}`));
      }
      assert.deepEqual(problems, [], `UX: dashboard fields below 16px at ${v.width}px:\n  ${problems.join('\n  ')}`);
    } finally { await close(); }
  });
}

/* ---------- 4. A custom theme keeps the phone layout intact ---------- */
// Runs last in this file because it publishes a theme into the temporary site; it restores the default afterwards.
// Known gap: Google Fonts requests are blocked in tests, so the browser uses the fallback font stack, not Poppins'
// real (wider) metrics.
test('UX 4 (small Android 360x740): a custom theme with the largest corner radius and Google fonts still fits a 360px phone', async () => {
  const original = (await ctx.app.admin('/api/admin/docs/theme')).body.published;
  const custom = { ...original, primaryColor: '#7c2d12', secondaryColor: '#facc15', textColor: '#1f2937', headingColor: '#111827',
    buttonColor: '#7c2d12', buttonTextColor: '#ffffff', headingFont: 'playfair-display', bodyFont: 'poppins',
    headerStyle: 'brand', footerStyle: 'light', cardStyle: 'border', borderRadius: 24 };
  const res = await ctx.app.admin('/api/admin/docs/theme/publish', { method: 'POST', body: { value: custom } });
  assert.equal(res.status, 200, `publishing the custom theme failed: ${JSON.stringify(res.body)}`);
  const { page, close } = await H.openPage(ctx, H.vp(360));
  try {
    await H.gotoSite(ctx, page, '/preview/');
    const applied = await page.evaluate(() => ({ radius: getComputedStyle(document.documentElement).getPropertyValue('--radius').trim(),
      body: getComputedStyle(document.body).fontFamily }));
    assert.equal(applied.radius, '24px', 'the published theme radius should reach the site');
    assert.match(applied.body, /Poppins/, 'the published body font should reach the site');
    await H.assertNoOverflow(page, 'home page with a custom theme');
    await H.addFirstProduct(page);
    await H.openDrawer(page);
    await page.click('#submit-enquiry');
    await H.assertNoOverflow(page, 'enquiry drawer with a custom theme');
    await H.closeOverlay(page);
    await H.openProductModal(page);
    await H.assertNoOverflow(page, 'product details pop-up with a custom theme');
    await H.closeOverlay(page);
    await H.gotoSite(ctx, page, '/preview/products.html');
    await H.assertNoOverflow(page, 'product catalogue with a custom theme');
    await page.click('.menu-btn');
    await H.assertNoOverflow(page, 'catalogue menu with a custom theme');
  } finally {
    await close();
    await ctx.app.admin('/api/admin/docs/theme/publish', { method: 'POST', body: { value: original } });
  }
});
