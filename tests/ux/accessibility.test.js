'use strict';
// UX accessibility checks A1–A6: automated WCAG scan (axe-core), form labelling and error handling,
// dialogs (focus in, Escape, focus back, background scroll locked) and keyboard use with a visible focus indicator.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');

const ctx = H.setup();

const report = (problems) => problems.map((p) => `  - ${p}`).join('\n');

/* ---------- In-page helpers ---------- */

// Accessible-name and visible-label audit of form fields in `scope`. Runs in the page.
async function fieldLabels(page, scope) {
  return page.evaluate((scope) => {
    const shown = (el) => el && el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && el.getBoundingClientRect().width > 1 && el.getBoundingClientRect().height > 1;
    const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
    const out = [];
    const root = document.querySelector(scope);
    if (!root) return [`scope ${scope} not found`];
    for (const el of root.querySelectorAll('input, select, textarea')) {
      if (el.matches('[type=hidden], [type=submit], [type=button], [type=reset]')) continue;
      if (el.closest('[aria-hidden="true"]') && el.tabIndex < 0) continue; // honeypot
      // File inputs are usually visually hidden behind a styled "Choose files" button; audit those whose wrapper shows.
      if (!shown(el) && !(el.type === 'file' && shown(el.closest('label, .file-field, .uf-pick, [role=group]')))) continue;
      const desc = `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${el.name ? `[name=${el.name}]` : ''}${el.type && el.tagName === 'INPUT' ? `[type=${el.type}]` : ''}`;
      const labels = [...(el.labels || [])];
      const byIds = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)).filter(Boolean);
      const name = (el.getAttribute('aria-label') || '').trim() || byIds.map(text).join(' ') || labels.map(text).join(' ') || (el.title || '').trim();
      if (!name) { out.push(`${desc} has no accessible name (no <label>, aria-label or aria-labelledby)`); continue; }
      const lower = name.toLowerCase();
      // Visible text that labels the field without a <label> element, accepted only when that text is part of the
      // accessible name (WCAG 2.5.3 "label in name"), so what sighted and screen-reader users get matches:
      //  - data grids: the visible column header (<th>) of the field's table cell (e.g. "Price per CTN", "Status");
      //  - a visible heading/label text in the same field group (up to 3 levels up), e.g. a colour picker next to its labelled hex box.
      const td = el.closest('td');
      const th = td && td.closest('table') && td.closest('table').querySelectorAll('thead th')[td.cellIndex];
      const columnHeader = th && shown(th) && text(th) && lower.includes(text(th).toLowerCase());
      let groupText = false;
      for (let p = el.parentElement, i = 0; p && i < 3 && !groupText; p = p.parentElement, i++) {
        for (const t of p.querySelectorAll('label, legend, h3, h4, strong, .label, span')) {
          const tt = text(t).toLowerCase();
          if (tt.length >= 3 && !t.contains(el) && shown(t) && lower.startsWith(tt.replace(/\s*\*$/, ''))) { groupText = true; break; }
        }
      }
      // Exemption (written justification): single-purpose search boxes and toolbar filters. A search box shows its purpose
      // in its visible placeholder plus the search field styling; a filter <select> always shows its current choice
      // ("All statuses", "All categories") which states what it filters. Both still need an accessible name (checked above).
      const toolbar = (el.type === 'search' && el.placeholder && shown(el)) || (el.tagName === 'SELECT' && /filter|which .* to show/i.test(name) && text(el.selectedOptions[0]));
      const visibleLabel = labels.some((l) => shown(l) && text(l)) || byIds.some((l) => shown(l) && text(l)) || columnHeader || groupText || toolbar;
      if (!visibleLabel) out.push(`${desc} ("${name.slice(0, 50)}") has no visible label – only a hidden name${el.placeholder ? ' and a placeholder' : ''}`);
    }
    return out;
  }, scope);
}

// Records the computed focus styling of the active element, then compares with the same element unfocused.
const FOCUS_PROBE = () => {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const pick = (s) => [s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 ? `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}` : 'none', s.boxShadow, s.borderColor, s.backgroundColor, s.textDecorationLine].join(' | ');
  const focused = pick(getComputedStyle(el));
  const id = el.id ? '#' + el.id : '';
  const label = (el.getAttribute('aria-label') || el.textContent || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const desc = `${el.tagName.toLowerCase()}${id}${typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/)[0] : ''} "${label}"`;
  const r = el.getBoundingClientRect();
  return { desc, focused, inView: r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth,
    attrs: { add: el.matches('[data-add]'), view: el.matches('[data-view]'), reel: el.matches('.reel-card'), enquiry: el.matches('[data-open-enquiry]'),
      products: el.matches('a[href*="products.html"]'), arrow: el.matches('.hero-arrow'), cat: el.matches('a.card.cat') } };
};
// Resolves once the page has stopped (smooth-)scrolling for 4 animation frames.
const SCROLL_SETTLED = () => new Promise((resolve) => {
  let last = -1, still = 0;
  const tick = () => { if (scrollY === last) { if (++still > 4) return resolve(); } else { still = 0; last = scrollY; } requestAnimationFrame(tick); };
  tick();
});
async function unfocusedStyle(page) {
  return page.evaluate(() => {
    const el = document.activeElement; el.blur();
    const s = getComputedStyle(el);
    return [s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 ? `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}` : 'none', s.boxShadow, s.borderColor, s.backgroundColor, s.textDecorationLine].join(' | ');
  });
}

// Behavioural scroll-lock check: the mouse wheel over the backdrop must not scroll the page behind an open dialog.
async function backgroundScrolls(page, x, y) {
  const before = await page.evaluate(() => window.scrollY);
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(250);
  const after = await page.evaluate(() => window.scrollY);
  return after !== before;
}
const activeDesc = (page) => page.evaluate(() => { const a = document.activeElement; return a ? `${a.tagName.toLowerCase()}${a.id ? '#' + a.id : ''} "${(a.getAttribute('aria-label') || a.textContent || '').trim().slice(0, 30)}"` : 'nothing'; });

/* ---------- A0. The checkers themselves ---------- */
test('A0: the axe scan, label audit and focus-indicator probe report deliberately broken markup', async () => {
  const { page, close } = await H.openPage(ctx, H.vp(1280));
  try {
    await H.gotoSite(ctx, page, '/preview/');
    await page.evaluate(() => {
      const d = document.createElement('div'); d.id = 'ux-probe';
      d.innerHTML = '<input id="ux-nolabel"><input id="ux-hidden" aria-label="Hidden name" placeholder="Name"><img src="x.png"><button id="ux-nofocus" style="outline:none">Go</button>';
      document.querySelector('main').prepend(d);
    });
    const v = await H.axe(page, { include: '#ux-probe' });
    assert.ok(v.some((s) => s.includes('label')) && v.some((s) => s.includes('image-alt')), `axe missed an unlabelled input / image without alt: ${v.join('\n')}`);
    const l = await fieldLabels(page, '#ux-probe');
    assert.ok(l.some((s) => s.includes('ux-nolabel') && s.includes('no accessible name')) && l.some((s) => s.includes('ux-hidden') && s.includes('no visible label')), `label audit missed problems: ${l}`);
    await page.focus('#ux-nofocus');
    const p = await page.evaluate(FOCUS_PROBE);
    assert.equal(p.focused, await unfocusedStyle(page), 'focus probe should see no difference on an outline:none button');
  } finally { await close(); }
});

/* ---------- A1. axe-core: customer site ---------- */
for (const width of [390, 1280]) {
  test(`A1 (${H.vp(width).name}): no serious/critical WCAG 2.1 AA problems (axe-core) on home, catalogue, enquiry drawer, product details and reel player`, async () => {
    const { page, close, errors } = await H.openPage(ctx, H.vp(width));
    const problems = [];
    const scan = async (label, include) => { for (const v of await H.axe(page, { include })) problems.push(`${label}: ${v}`); };
    try {
      await H.gotoSite(ctx, page, '/preview/');
      await scan('home page');
      await H.openProductModal(page);
      await scan('product details pop-up', '#product-modal');
      await H.closeOverlay(page);
      await H.openReel(page);
      await scan('reel player', '.reel-modal');
      await H.closeOverlay(page);
      await H.addFirstProduct(page);
      await H.openDrawer(page);
      await scan('enquiry drawer', '#enquiry-drawer');
      await page.click('#submit-enquiry');
      await page.waitForSelector('#enquiry-error-summary:not([hidden])');
      await scan('enquiry drawer showing validation errors', '#enquiry-drawer');
      await H.closeOverlay(page);
      await H.gotoSite(ctx, page, '/preview/products.html');
      await scan('catalogue page');
      assert.deepEqual(problems, [], `UX/a11y: axe found serious or critical problems:\n${report(problems)}`);
      assert.deepEqual(errors, [], `script errors while scanning: ${errors.join('; ')}`);
    } finally { await close(); }
  });
}

/* ---------- A2. axe-core: dashboard ---------- */
test('A2 (laptop 1280x800): no serious/critical WCAG 2.1 AA problems (axe-core) on every dashboard tab and its pop-ups', async () => {
  const { page, close } = await H.openPage(ctx, H.vp(1280));
  const problems = [];
  try {
    await H.gotoDashboard(ctx, page, 'overview');
    const tabs = await H.dashboardTabs(page);
    assert.ok(tabs.length >= 10, `expected the dashboard tab list, found ${tabs.length} tabs`);
    for (const { tab, label } of tabs) {
      await H.showTab(page, tab);
      // Preview iframes are separate documents with their own scan (A1); scan the dashboard's own UI.
      for (const v of await H.axe(page, { include: '.main, main' })) problems.push(`tab "${label}": ${v}`);
    }
    await H.showTab(page, 'products');
    await page.click('[data-new="products"]');
    await page.waitForSelector('#editor:not([hidden])');
    for (const v of await H.axe(page, { include: '#editor' })) problems.push(`product editor pop-up: ${v}`);
    await H.closeOverlay(page);
    await H.showTab(page, 'enquiries');
    await page.locator('.enq-actions button').first().click();
    await page.waitForSelector('.enq-modal:not([hidden])');
    for (const v of await H.axe(page, { include: '.enq-modal' })) problems.push(`enquiry details pop-up: ${v}`);
    await H.closeOverlay(page);
    assert.deepEqual(problems, [], `UX/a11y: axe found serious or critical problems in the dashboard:\n${report(problems)}`);
  } finally { await close(); }
});

/* ---------- A3. Forms: labels ---------- */
test('A3: every form field has an accessible name AND a visible label – enquiry form and every dashboard tab', async () => {
  const problems = [];
  let s = await H.openPage(ctx, H.vp(390));
  try {
    await H.gotoSite(ctx, s.page, '/preview/');
    await H.addFirstProduct(s.page);
    await H.openDrawer(s.page);
    // Exemption: the carton-quantity box in each enquiry row is labelled visually by the product name in the same row and
    // the "CTN" unit right next to it (a compact stepper − [qty] CTN +); its aria-label spells this out for screen readers.
    for (const p of await fieldLabels(s.page, '#enquiry-drawer')) if (!p.includes('("Quantity of')) problems.push(`enquiry drawer: ${p}`);
    for (const p of await fieldLabels(s.page, '.filters, body > header')) problems.push(`site header: ${p}`);
    await H.gotoSite(ctx, s.page, '/preview/products.html');
    for (const p of await fieldLabels(s.page, 'main')) problems.push(`catalogue: ${p}`);
  } finally { await s.close(); }
  s = await H.openPage(ctx, H.vp(1280));
  try {
    await H.gotoDashboard(ctx, s.page, 'overview');
    for (const { tab, label } of await H.dashboardTabs(s.page)) {
      await H.showTab(s.page, tab);
      for (const p of await fieldLabels(s.page, '.main, main')) problems.push(`dashboard tab "${label}": ${p}`);
    }
    await H.showTab(s.page, 'products');
    await s.page.click('[data-new="products"]');
    await s.page.waitForSelector('#editor:not([hidden])');
    for (const p of await fieldLabels(s.page, '#editor')) problems.push(`product editor: ${p}`);
  } finally { await s.close(); }
  assert.deepEqual(problems, [], `UX/a11y: form fields without a proper label:\n${report(problems)}`);
});

/* ---------- A4. Forms: error handling ---------- */
test('A4 (iPhone 390x844): an invalid enquiry shows inline errors (aria-invalid + aria-describedby), an error summary, focus on the first problem, and plain-language email/phone/PIN messages', async () => {
  const { page, close } = await H.openPage(ctx, H.vp(390));
  try {
    await H.gotoSite(ctx, page, '/preview/');
    await H.addFirstProduct(page);
    await H.openDrawer(page);
    await page.click('#submit-enquiry');
    await page.waitForSelector('#enquiry-error-summary:not([hidden])');
    const state = await page.evaluate(() => {
      const invalid = [...document.querySelectorAll('#enquiry-drawer [aria-invalid="true"]')];
      return {
        active: document.activeElement && (document.activeElement.id || document.activeElement.tagName),
        first: invalid[0] && invalid[0].id,
        summary: document.querySelector('#enquiry-error-summary').textContent.trim(),
        summaryLinks: document.querySelectorAll('#enquiry-error-summary a[href]').length,
        fields: invalid.map((el) => {
          const msgs = (el.getAttribute('aria-describedby') || '').split(/\s+/).map((id) => document.getElementById(id)).filter((m) => m && !m.hidden && m.checkVisibility() && m.textContent.trim());
          return { id: el.id, described: msgs.map((m) => m.textContent.trim()).join(' / ') };
        }),
      };
    });
    assert.ok(state.fields.length >= 1, 'UX: submitting an empty enquiry marked no field as invalid (aria-invalid)');
    for (const f of state.fields) assert.ok(f.described, `UX: invalid field #${f.id} has no visible error message linked with aria-describedby`);
    assert.match(state.summary, /Please fix \d+ problem/, 'UX: no error summary above the form');
    assert.equal(state.summaryLinks, state.fields.length, 'UX: the error summary should link to each problem');
    assert.equal(state.active, state.first, `UX: focus should move to the first invalid field (#${state.first}), but is on ${state.active}`);
    assert.ok(state.fields.some((f) => /name/i.test(f.described)), `UX: the required-name message should mention the name: ${JSON.stringify(state.fields)}`);

    // Wrong email / mobile / PIN: messages say what is wrong in plain words with an example – no codes or regex jargon.
    const cases = [['email', 'asha@', /email address.*e\.g\./i], ['phone', '12345', /10-digit.*mobile.*e\.g\./i], ['pincode', '12ab', /6-digit PIN code.*e\.g\./i]];
    for (const [id, value] of cases) await page.fill(`#ef-${id}`, value);
    await page.fill('#ef-name', 'Asha Rao');
    await page.click('#submit-enquiry');
    await page.waitForTimeout(150);
    for (const [id, value, expected] of cases) {
      const msg = await page.evaluate((id) => {
        const el = document.getElementById(`ef-${id}`);
        return el.getAttribute('aria-invalid') === 'true' ? (el.getAttribute('aria-describedby') || '').split(/\s+/).map((x) => document.getElementById(x)).filter((m) => m && !m.hidden).map((m) => m.textContent.trim()).join(' ') : null;
      }, id);
      assert.ok(msg, `UX: "${value}" in the ${id} field was not flagged as invalid`);
      assert.match(msg, expected, `UX: the ${id} message is not plain-language with an example: "${msg}"`);
      assert.doesNotMatch(msg, /pattern|regex|invalid format|undefined|null|NaN|\{|\[/i, `UX: the ${id} message contains technical jargon: "${msg}"`);
    }
    assert.equal(await page.evaluate(() => document.activeElement.id), 'ef-email', 'UX: focus should move to the first invalid field (email)');
    // Fixing a field clears its error immediately.
    await page.fill('#ef-email', 'asha@example.com');
    await page.waitForTimeout(100);
    assert.equal(await page.getAttribute('#ef-email', 'aria-invalid'), null, 'UX: the email error should clear as soon as the address is valid');
  } finally { await close(); }
});

/* ---------- A5. Dialogs ---------- */
for (const width of [390, 1280]) {
  test(`A5 (${H.vp(width).name}): enquiry drawer, product details and reel player – focus moves in, Escape closes, focus returns to the button, page behind does not scroll`, async () => {
    const { page, close } = await H.openPage(ctx, H.vp(width));
    const problems = [];
    // backdrop point: a spot on the dim overlay outside the dialog box (at phone width the drawer covers almost all of it).
    const dialogs = [
      { name: 'product details pop-up', trigger: '#featured-grid [data-view]', open: '#product-modal.open', inside: '#product-modal', backdrop: [4, 200] },
      { name: 'reel player', trigger: '#reels .reel-card', open: '.reel-modal:not([hidden])', inside: '.reel-modal .reel-dialog', backdrop: [4, 200] },
      { name: 'enquiry drawer', trigger: '[data-open-enquiry]:visible', open: '#enquiry-drawer.open', inside: '#enquiry-drawer .drawer-panel', backdrop: [4, 200], mobileMenu: true },
    ];
    try {
      await H.gotoSite(ctx, page, '/preview/');
      for (const d of dialogs) {
        await page.evaluate(() => window.scrollTo(0, 0));
        if (d.mobileMenu && !(await page.locator(d.trigger).count())) { await page.click('.menu-btn'); }
        const trigger = page.locator(d.trigger).first();
        await trigger.scrollIntoViewIfNeeded();
        await page.evaluate(() => window.scrollBy(0, -100)); // leave room so the page *could* scroll both ways
        await trigger.focus();
        const triggerId = await trigger.evaluate((el) => { el.dataset.uxTrigger = '1'; return el.outerHTML.slice(0, 80); });
        await page.keyboard.press('Enter');
        await page.waitForSelector(d.open);
        await page.waitForTimeout(400);
        const inside = await page.evaluate((sel) => document.querySelector(sel).contains(document.activeElement), d.inside);
        if (!inside) problems.push(`${d.name}: focus did not move into the dialog on open (focus is on ${await activeDesc(page)})`);
        if (await backgroundScrolls(page, ...d.backdrop)) problems.push(`${d.name}: the page behind scrolls while it is open (mouse wheel on the backdrop)`);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(400);
        if (await page.locator(d.open).count()) { problems.push(`${d.name}: Escape did not close it`); await page.reload(); await H.gotoSite(ctx, page, '/preview/'); continue; }
        // When the trigger itself is gone from view after closing (on phones the header "Enquiry list" button lives in the
        // ☰ menu, which closes when the drawer opens), focus goes to the ☰ Menu button that reveals it again – accepted.
        const back = await page.evaluate(() => {
          const a = document.activeElement, t = document.querySelector('[data-ux-trigger]');
          return !!a && (a === t || (t && !t.getClientRects().length && a.matches('.menu-btn')));
        });
        if (!back) problems.push(`${d.name}: focus did not return to the button that opened it (${triggerId}); it is on ${await activeDesc(page)}`);
        await page.evaluate(() => document.querySelectorAll('[data-ux-trigger]').forEach((el) => delete el.dataset.uxTrigger));
        if (await page.evaluate(() => getComputedStyle(document.documentElement).overflow === 'hidden' || getComputedStyle(document.body).position === 'fixed'))
          problems.push(`${d.name}: the page is still scroll-locked after closing`);
      }
      assert.deepEqual(problems, [], `UX/a11y: dialog problems:\n${report(problems)}`);
    } finally { await close(); }
  });
}

test('A5 dashboard (laptop 1280x800): product editor and enquiry details pop-ups – focus moves in, Escape closes, focus returns, page behind does not scroll', async () => {
  const { page, close } = await H.openPage(ctx, H.vp(1280));
  const problems = [];
  const dialogs = [
    { name: 'product editor', tab: 'products', trigger: '[data-new="products"]', open: '#editor:not([hidden])', inside: '#editor .modal-card' },
    { name: 'enquiry details', tab: 'enquiries', trigger: '.enq-actions button', open: '.enq-modal:not([hidden])', inside: '.enq-modal .modal-card' },
  ];
  try {
    await H.gotoDashboard(ctx, page, 'overview');
    for (const d of dialogs) {
      await H.showTab(page, d.tab);
      const trigger = page.locator(d.trigger).first();
      await trigger.focus();
      // Rows of the enquiry list are re-rendered while the pop-up is open, so the trigger is identified by row id + label.
      const key = await trigger.evaluate((el) => `${el.closest('[data-id]')?.dataset.id || ''}|${el.textContent.trim()}`);
      await page.keyboard.press('Enter');
      await page.waitForSelector(d.open);
      await page.waitForTimeout(150);
      const role = await page.evaluate((sel) => { const m = document.querySelector(sel); return { role: m.getAttribute('role'), modal: m.getAttribute('aria-modal'), name: m.getAttribute('aria-labelledby') || m.getAttribute('aria-label') }; }, d.open);
      if (role.role !== 'dialog' || role.modal !== 'true' || !role.name) problems.push(`${d.name}: not announced as a named modal dialog (role=${role.role}, aria-modal=${role.modal}, name=${role.name})`);
      if (!(await page.evaluate((sel) => document.querySelector(sel).contains(document.activeElement), d.inside))) problems.push(`${d.name}: focus did not move into the dialog (on ${await activeDesc(page)})`);
      const pageScrollable = await page.evaluate(() => document.documentElement.scrollHeight > innerHeight + 50);
      if (pageScrollable && await backgroundScrolls(page, 4, 400)) problems.push(`${d.name}: the page behind scrolls while it is open`);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
      if (await page.locator(d.open).count()) { problems.push(`${d.name}: Escape did not close it`); continue; }
      const now = await page.evaluate(() => { const el = document.activeElement; return el ? `${el.closest('[data-id]')?.dataset.id || ''}|${el.textContent.trim()}` : ''; });
      if (now !== key) problems.push(`${d.name}: focus did not return to the button that opened it ("${key}"); it is on ${await activeDesc(page)}`);
    }
    assert.deepEqual(problems, [], `UX/a11y: dashboard dialog problems:\n${report(problems)}`);
  } finally { await close(); }
});

/* ---------- A6. Keyboard ---------- */
test('A6 (laptop 1280x800): the main customer actions are reachable with Tab, work with Enter/Space, and every Tab stop shows a visible focus indicator', async (t) => {
  const { page, close } = await H.openPage(ctx, H.vp(1280));
  try {
    await H.gotoSite(ctx, page, '/preview/');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    const seen = new Set(), noIndicator = [], offscreen = [];
    const reached = { add: false, view: false, reel: false, enquiry: false, products: false, arrow: false, cat: false };
    let stops = 0;
    for (; stops < 200; stops++) {
      await page.keyboard.press('Tab');
      await page.evaluate(SCROLL_SETTLED); // the site scrolls smoothly to the focused element
      const p = await page.evaluate(FOCUS_PROBE);
      if (!p) { if (stops > 5) break; continue; } // focus left the page after the last Tab stop
      for (const k of Object.keys(reached)) if (p.attrs[k]) reached[k] = true;
      if (!p.inView) offscreen.push(p.desc);
      if (!seen.has(p.desc)) {
        seen.add(p.desc);
        const handle = await page.evaluateHandle(() => document.activeElement);
        const plain = await unfocusedStyle(page);
        if (plain === p.focused) noIndicator.push(p.desc);
        await handle.evaluate((el) => el.focus({ preventScroll: true })); // put focus back and continue the Tab sequence
        await handle.dispose();
      }
    }
    const missing = Object.entries(reached).filter(([, v]) => !v).map(([k]) => ({ add: '"+ Enquiry" button', view: '"Details" button', reel: 'reel video card', enquiry: 'header enquiry button', products: 'Products link', arrow: 'carousel arrow', cat: 'category card' }[k]));
    t.diagnostic(`${stops} Tab presses, ${seen.size} distinct Tab stops checked for a focus indicator`);
    assert.deepEqual(missing, [], `UX/keyboard: not reachable with the Tab key within ${stops} presses: ${missing.join(', ')}`);
    assert.deepEqual(noIndicator, [], `UX/keyboard: no visible focus indicator (outline/box-shadow/border/background unchanged when focused) on ${noIndicator.length} of ${seen.size} Tab stops:\n${report(noIndicator)}`);
    assert.deepEqual(offscreen, [], `UX/keyboard: focused element scrolled out of view: ${offscreen.join(', ')}`);

    // Enter / Space activate the main actions.
    await page.locator('#featured-grid [data-add]').first().focus();
    await page.keyboard.press('Space');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('enquiryList') || '[]').length > 0, null, { timeout: 2000 })
      .catch(() => assert.fail('UX/keyboard: Space on "+ Enquiry" did not add the product'));
    await page.locator('#reels .reel-card').first().focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('.reel-modal:not([hidden])', { timeout: 2000 }).catch(() => assert.fail('UX/keyboard: Enter on a reel card did not open the player'));
    await H.closeOverlay(page);
    await page.locator('[data-open-enquiry]:visible').first().focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('#enquiry-drawer.open', { timeout: 2000 }).catch(() => assert.fail('UX/keyboard: Enter on the enquiry button did not open the drawer'));
  } finally { await close(); }
});

test('A6 (iPhone 390x844): on a phone with a keyboard, the ☰ Menu opens with Enter and its links get focus with a visible indicator', async () => {
  const { page, close } = await H.openPage(ctx, H.vp(390));
  try {
    await H.gotoSite(ctx, page, '/preview/');
    await page.focus('.menu-btn');
    const p = await page.evaluate(FOCUS_PROBE);
    const plain = await unfocusedStyle(page);
    assert.notEqual(p.focused, plain, 'UX/keyboard: the ☰ Menu button shows no focus indicator');
    await page.focus('.menu-btn');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.body.classList.contains('nav-open'), null, { timeout: 2000 }).catch(() => assert.fail('UX/keyboard: Enter on ☰ Menu did not open the menu'));
    await page.keyboard.press('Tab');
    const link = await page.evaluate(FOCUS_PROBE);
    assert.ok(link && link.inView, `UX/keyboard: after opening the menu, Tab should land on a visible menu item (got ${link && link.desc})`);
  } finally { await close(); }
});
