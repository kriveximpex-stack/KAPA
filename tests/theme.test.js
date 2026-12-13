'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { testApp, ROOT } = require('./support/harness');
const theme = require('../dashboard/features/theme');

const D = theme.themeDefaults();
const failing = { ...D, textColor: '#bbbbbb' }; // light grey on white ≈ 1.9:1

test('theme validation: colours, fonts, styles, radius and logo', () => {
  const v = theme.validateTheme;
  assert.equal(v({ ...D, primaryColor: '#ABCDEF' }).primaryColor, '#abcdef');
  for (const bad of ['red', '#fff', '#12345g', '#1234567', 'rgb(0,0,0)', '#123456;}body{display:none', 12, true]) {
    assert.throws(() => v({ ...D, primaryColor: bad }), (e) => e.status === 400 && /colour code/.test(e.message), String(bad));
  }
  assert.throws(() => v({ ...D, bodyFont: 'Comic Sans' }), /fonts in the list/);
  assert.throws(() => v({ ...D, headingFont: 'inter"; } * { color: red' }), /fonts in the list/);
  assert.throws(() => v({ ...D, headingFont: 'constructor' }), /fonts in the list/);
  assert.throws(() => v({ ...D, headerStyle: 'neon' }), /header style/);
  assert.throws(() => v({ ...D, footerStyle: 'x' }), /footer style/);
  assert.throws(() => v({ ...D, cardStyle: 'glow' }), /card style/);
  for (const r of [-1, 25, 2.5, '30', 'abc', null]) if (r !== null) assert.throws(() => v({ ...D, borderRadius: r }), /0 to 24/, String(r));
  assert.equal(v({ ...D, borderRadius: '8' }).borderRadius, 8);
  assert.equal(v({ ...D, borderRadius: 0 }).borderRadius, 0);
  assert.equal(v({ ...D, logo: 'assets/images/uploads/logo-abc.png' }).logo, 'assets/images/uploads/logo-abc.png');
  for (const bad of ['../secret.png', 'assets/images/../../x.png', '/assets/images/x.png', 'https://evil.test/x.png', 'javascript:alert(1)', 'assets/images/x.png"onerror="x', 'assets/images/x.html', 'assets/images/.hidden.png']) {
    assert.throws(() => v({ ...D, logo: bad }), /logo/, bad);
  }
  assert.throws(() => v('x'), /Invalid theme/);
  // Unknown keys are dropped, missing ones get defaults.
  assert.deepEqual(v({ evil: '</style>' }), D);
});

test('defaults reproduce the original style.css look and pass contrast', async () => {
  const css = await fs.readFile(path.join(ROOT, 'site/assets/css/style.css'), 'utf8');
  for (const [name, value] of [['--primary', D.primaryColor], ['--accent', D.secondaryColor], ['--ink', D.headingColor], ['--text', D.textColor], ['--bg', D.backgroundColor], ['--bg-alt', D.sectionAltBackground], ['--radius', `${D.borderRadius}px`]]) {
    assert.match(css, new RegExp(`${name}: ${value};`), name);
  }
  assert.ok(theme.core.checks(D).every((c) => c.ok));
  assert.equal(theme.core.contrast('#000000', '#ffffff'), 21);
  assert.equal(theme.core.contrast('#ffffff', '#ffffff'), 1);
  assert.equal(theme.core.bestText('#1e3a8a'), '#ffffff');
  assert.equal(theme.core.bestText('#f59e0b'), '#0f172a');
});

test('theme.css contains only validated tokens; default CSS maps the existing variables', () => {
  const css = theme.generateCss(D);
  assert.doesNotMatch(css, /@import/);
  for (const line of ['--primary: #1e3a8a;', '--primary-600: #1d4ed8;', '--accent: #f59e0b;', '--ink: #0f172a;', '--text: #334155;', '--bg: #ffffff;', '--bg-alt: #f8fafc;',
    '--radius: 14px;', '--radius-sm: 10px;', '--radius-lg: 18px;', '--button-color: #f59e0b;', '--button-text-color: #111827;', '--header-bg: rgba(255,255,255,0.95);',
    '--header-text: #0f172a;', '--footer-bg: #0b1220;', '--footer-text: #ffffff;', '--footer-muted: #94a3b8;', '--card-border: 1px solid #e2e8f0;', '--muted: #64748b;']) {
    assert.ok(css.includes(line), line);
  }
  assert.match(css, /--body-font: "Segoe UI", system-ui/);
  // Every declaration is a known variable with a safe value.
  for (const decl of css.match(/^\s+--[^\n]+$/gm)) assert.match(decl, /^\s+--[a-z0-9-]+: [#(),.%\w\s"+-]+;$/, decl);
  assert.throws(() => theme.generateCss({ ...D, primaryColor: '#000;}' }), /colour code/);
  // Header/footer text derived for contrast; card styles and radius change tokens.
  const dark = theme.generateCss({ ...D, headerStyle: 'dark', footerStyle: 'light', cardStyle: 'flat', borderRadius: 0 });
  assert.match(dark, /--header-bg: #0f172a;/); assert.match(dark, /--header-text: #ffffff;/);
  assert.match(dark, /--footer-bg: #f8fafc;/); assert.match(dark, /--footer-text: #0f172a;/);
  assert.match(dark, /--card-shadow: none;/); assert.match(dark, /--card-border: 1px solid transparent;/); assert.match(dark, /--radius: 0px;/);
  const brand = theme.generateCss({ ...D, primaryColor: '#fde047', headerStyle: 'brand' });
  assert.match(brand, /--header-text: #0f172a;/); assert.match(brand, /--primary-text: #0f172a;/);
});

test('Google Fonts are imported only when chosen', () => {
  assert.doesNotMatch(theme.generateCss({ ...D, bodyFont: 'georgia', headingFont: 'system' }), /@import|googleapis/);
  const one = theme.generateCss({ ...D, headingFont: 'playfair-display' });
  assert.match(one, /^@import url\("https:\/\/fonts\.googleapis\.com\/css2\?family=Playfair\+Display:wght@400;600;700&display=swap"\);$/m);
  assert.match(one, /--heading-font: "Playfair Display", Georgia/);
  const both = theme.generateCss({ ...D, headingFont: 'inter', bodyFont: 'inter' });
  assert.equal((both.match(/family=/g) || []).length, 1);
  assert.ok(both.indexOf('@import') < both.indexOf(':root'));
});

test('website settings validation', () => {
  const v = theme.validateWebsite;
  assert.deepEqual(v({}), theme.websiteDefaults());
  const ok = v({ sections: { reels: false }, announcement: { enabled: true, text: '  Diwali sale  ', link: 'products.html?cat=paper' }, seo: { title: 'Apex', description: 'Wholesale' }, cta: { heading: 'Hi', text: 'Line 1\nLine 2' }, catalogueIntro: 'Intro' });
  assert.equal(ok.sections.reels, false); assert.equal(ok.sections.about, true);
  assert.equal(ok.announcement.text, 'Diwali sale');
  for (const link of ['#contact', 'products.html', 'https://example.com/offer?x=1', '']) assert.equal(v({ announcement: { link } }).announcement.link, link);
  for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,x', 'http://example.com', '//evil.test', 'https://user:pw@example.com', 'https://localhost/x', 'a b', 'x"onclick="y', 'vbscript:x', 'mailto:a@b.c']) {
    assert.throws(() => v({ announcement: { link: bad } }), /Announcement link/, bad);
  }
  assert.throws(() => v({ announcement: { text: 'x'.repeat(141) } }), /maximum 140/);
  assert.throws(() => v({ seo: { title: 'x'.repeat(71) } }), /maximum 70/);
  assert.throws(() => v({ seo: { description: 'x'.repeat(161) } }), /maximum 160/);
  assert.throws(() => v({ seo: { title: 'a\nb' } }), /not allowed/);
  assert.throws(() => v({ cta: { heading: 'x'.repeat(81) } }), /maximum 80/);
  assert.throws(() => v({ cta: { text: 'x'.repeat(301) } }), /maximum 300/);
  assert.throws(() => v({ catalogueIntro: 'x'.repeat(301) }), /maximum 300/);
  assert.throws(() => v({ catalogueIntro: 'a\u0000b' }), /not allowed/);
  assert.throws(() => v({ sections: { about: 'no' } }), /on\/off/);
  assert.throws(() => v({ sections: [] }), /Invalid sections/);
  assert.throws(() => v({ announcement: { enabled: 'yes' } }), /on\/off/);
  // Enabled announcement without text: allowed in a draft, rejected on publish.
  assert.doesNotThrow(() => v({ announcement: { enabled: true } }, { draft: true }));
  assert.throws(() => v({ announcement: { enabled: true } }, { publish: true }), /announcement text/);
});

test('contrast: failing theme can be saved as a draft but not published', async (t) => {
  const app = await testApp(t);
  const draft = await app.admin('/api/admin/docs/theme/draft', { method: 'PUT', body: { value: failing } });
  assert.equal(draft.status, 200); assert.equal(draft.body.draft.textColor, '#bbbbbb');
  const check = await app.admin('/api/admin/theme/check', { method: 'POST', body: { value: failing } });
  assert.equal(check.status, 200); assert.equal(check.body.ok, false);
  assert.equal(check.body.checks.find((c) => c.id === 'text').ok, false);
  const pub = await app.admin('/api/admin/docs/theme/publish', { method: 'POST', body: {} });
  assert.equal(pub.status, 400);
  assert.match(pub.body.error, /Body text on the page background has contrast 1\.\d+:1 \(needs at least 4\.5:1\)/);
  for (const bad of [{ ...D, buttonTextColor: '#fbbf24' }, { ...D, headingColor: '#eeeeee' }, { ...D, sectionAltBackground: '#475569' }]) {
    assert.equal((await app.admin('/api/admin/docs/theme/publish', { method: 'POST', body: { value: bad } })).status, 400);
  }
  // Nothing was published and the draft is kept.
  const doc = await app.admin('/api/admin/docs/theme');
  assert.equal(doc.body.hasDraft, true); assert.equal(doc.body.published.textColor, D.textColor);
  assert.equal(JSON.parse(await fs.readFile(path.join(app.site, 'data/theme.json'), 'utf8')).textColor, D.textColor);
  assert.equal((await app.admin('/api/admin/docs/theme/draft', { method: 'PUT', body: { value: { ...D, primaryColor: 'blue' } } })).status, 400);
});

test('publishing theme + website writes site files, theme.css and Website_Settings rows; reset restores defaults', async (t) => {
  const app = await testApp(t);
  const custom = { ...D, primaryColor: '#7c2d12', secondaryColor: '#0ea5e9', headingFont: 'poppins', headerStyle: 'brand', borderRadius: 6, logo: 'assets/images/favicon.svg' };
  const pub = await app.admin('/api/admin/docs/theme/publish', { method: 'POST', body: { value: custom } });
  assert.equal(pub.status, 200, JSON.stringify(pub.body)); assert.equal(pub.body.sync.ok, true);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(app.site, 'data/theme.json'), 'utf8')), custom);
  const css = await fs.readFile(path.join(app.site, 'assets/css/theme.css'), 'utf8');
  assert.match(css, /--primary: #7c2d12;/); assert.match(css, /family=Poppins/); assert.match(css, /--radius: 6px;/);
  assert.equal((await app.request('/preview/assets/css/theme.css')).status, 200);

  const site = { sections: { featured: false }, announcement: { enabled: true, text: 'New stock arrived', link: 'products.html' }, seo: { title: 'Apex Wholesale' } };
  const wpub = await app.admin('/api/admin/docs/website/publish', { method: 'POST', body: { value: site } });
  assert.equal(wpub.status, 200, JSON.stringify(wpub.body));
  const pubSite = JSON.parse(await fs.readFile(path.join(app.site, 'data/website.json'), 'utf8'));
  assert.equal(pubSite.sections.featured, false); assert.equal(pubSite.announcement.text, 'New stock arrived'); assert.equal(pubSite.seo.title, 'Apex Wholesale');
  assert.equal((await app.admin('/api/admin/docs/website/publish', { method: 'POST', body: { value: { announcement: { link: 'javascript:alert(1)' } } } })).status, 400);

  const rows = app.gas.table('Website_Settings');
  const row = (key) => rows.find((r) => r['Setting Key'] === key);
  assert.equal(JSON.parse(row('theme')['Value JSON']).primaryColor, '#7c2d12');
  assert.equal(JSON.parse(row('website')['Value JSON']).sections.featured, false);
  assert.equal(row('theme')['Publication State'], 'Published');

  // Reset to default → draft of defaults → publish restores the original CSS.
  const reset = await app.admin('/api/admin/docs/theme/reset', { method: 'POST' });
  assert.deepEqual(reset.body.draft, D);
  assert.equal((await app.admin('/api/admin/docs/theme/publish', { method: 'POST', body: {} })).status, 200);
  assert.equal(await fs.readFile(path.join(app.site, 'assets/css/theme.css'), 'utf8'), theme.generateCss(D));
  assert.deepEqual((await app.admin('/api/admin/docs/website/reset', { method: 'POST' })).body.draft, theme.websiteDefaults());
});

test('theme and website settings are admin-only', async (t) => {
  const app = await testApp(t);
  assert.equal((await app.request('/api/admin/docs/theme/publish', { method: 'POST', headers: { Origin: app.base } })).status, 403);
  assert.equal((await app.request('/api/admin/docs/website/draft', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{"value":{}}' })).status, 403);
  assert.equal((await app.request('/api/admin/theme/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"value":{}}' })).status, 403);
  const google = await testApp(t, { env: { DASHBOARD_AUTH: 'google', GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret', ADMIN_EMAILS: 'admin@example.test' } });
  for (const [method, route] of [['GET', '/api/admin/docs/theme'], ['GET', '/api/admin/docs/website'], ['POST', '/api/admin/docs/theme/publish'], ['POST', '/api/admin/theme/check']]) {
    assert.equal((await google.request(route, { method })).status, 401, `${method} ${route}`);
  }
});

test('committed site files hold the default theme and website settings', async () => {
  const read = (p) => fs.readFile(path.join(ROOT, 'site', p), 'utf8');
  assert.deepEqual(JSON.parse(await read('data/theme.json')), D);
  assert.deepEqual(JSON.parse(await read('data/website.json')), theme.websiteDefaults());
  assert.equal(await read('assets/css/theme.css'), theme.generateCss(D));
  for (const page of ['index.html', 'products.html']) {
    const html = await read(page);
    assert.ok(html.indexOf('assets/css/theme.css') > html.indexOf('assets/css/style.css'), `${page} loads theme.css after style.css`);
    assert.match(html, /assets\/js\/site-settings\.js/);
  }
});
