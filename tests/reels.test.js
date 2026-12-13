'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { testApp, ROOT } = require('./support/harness');
const reels = require('../dashboard/features/reels');

const URL1 = 'https://www.instagram.com/reel/ABCde12345/';
const URL2 = 'https://www.instagram.com/reel/XYZ_-98765/';
const base = (items = []) => ({ ...reels.defaults(), enabled: true, items });

test('reel URLs are normalised to the canonical form', () => {
  const cases = [
    ['https://www.instagram.com/reel/ABCde12345/', 'ABCde12345'],
    ['https://instagram.com/reels/ABCde12345', 'ABCde12345'],
    ['https://www.instagram.com/p/ABCde12345/?igsh=abc123&utm_source=ig', 'ABCde12345'],
    ['  https://www.instagram.com/tv/ABCde12345/  ', 'ABCde12345'],
  ];
  for (const [input, code] of cases) assert.deepEqual(reels.normalizeReelUrl(input), { url: `https://www.instagram.com/reel/${code}/`, shortcode: code });
});

test('non-Instagram, unsafe and malformed reel URLs are rejected', () => {
  for (const bad of ['javascript:alert(1)', 'http://www.instagram.com/reel/ABCde12345/', 'https://evil.com/reel/ABCde12345/', 'https://www.instagram.com.evil.com/reel/ABCde12345/',
    'https://www.instagram.com/reel/abc/', 'https://www.instagram.com/reel/ABC<de>12345/', 'https://www.instagram.com/stories/ABCde12345/', 'https://user@www.instagram.com/reel/ABCde12345/',
    'https://www.instagram.com/reel/ABCde12345/#x', '', null, 42]) {
    assert.throws(() => reels.normalizeReelUrl(bad), (e) => e.status === 400 && /Instagram reel link/.test(e.message), String(bad));
  }
});

test('validation enforces bounds, duplicates, ids and thumbnails', () => {
  const v = reels.validate;
  assert.throws(() => v(base([{ url: URL1 }, { url: 'https://instagram.com/p/ABCde12345' }])), /duplicate/);
  assert.throws(() => v({ ...base(), visibleCount: 0 }), /1 to 24/);
  assert.throws(() => v({ ...base(), visibleCount: 25 }), /1 to 24/);
  assert.throws(() => v({ ...base(), visibleCount: 2.5 }), /1 to 24/);
  assert.throws(() => v({ ...base(), columns: { desktop: 7 } }), /Desktop/);
  assert.throws(() => v({ ...base(), columns: { desktop: 1 } }), /Desktop/);
  assert.throws(() => v({ ...base(), columns: { tablet: 5 } }), /Tablet/);
  assert.throws(() => v({ ...base(), columns: { mobile: 0 } }), /Mobile/);
  assert.throws(() => v({ ...base(), columns: { mobile: 4 } }), /Mobile/);
  assert.throws(() => v({ ...base(), heading: 'x'.repeat(81) }), /Heading/);
  assert.throws(() => v({ ...base(), description: 'x'.repeat(301) }), /Description/);
  assert.throws(() => v(base([{ url: URL1, caption: 'x'.repeat(151) }])), /caption/);
  assert.throws(() => v({ ...base(), enabled: 'yes' }), /on\/off/);
  assert.throws(() => v(base([{ id: '../../x', url: URL1 }])), /internal ID/);
  for (const thumb of ['javascript:alert(1)', '/etc/passwd', '../secret.png', 'a b.png', 'x"onerror=1.png', 'http://x.test/a.png', 'https://u:p@x.test/a.png', '.hidden/a.png'])
    assert.throws(() => v(base([{ url: URL1, thumbnail: thumb }])), /thumbnail/i, thumb);
  assert.throws(() => v(base(Array.from({ length: 61 }, (_, i) => ({ url: `https://www.instagram.com/reel/CODE${String(i).padStart(4, '0')}/` })))), /up to 60/);
  const ok = v({ ...base([{ url: URL1, thumbnail: 'assets/images/uploads/a.png' }, { url: URL2, thumbnail: 'https://cdn.example.test/b.jpg', active: false }]), visibleCount: '12', columns: { desktop: 6, tablet: 2, mobile: 1 } });
  assert.equal(ok.visibleCount, 12);
  assert.deepEqual(ok.columns, { desktop: 6, tablet: 2, mobile: 1 });
  assert.match(ok.items[0].id, /^r_[A-Za-z0-9]{14}$/);
  assert.notEqual(ok.items[0].id, ok.items[1].id);
  assert.equal(ok.items[1].active, false);
  assert.deepEqual(v({}), { ...reels.defaults(), heading: '', description: '' });
});

test('the real site/data/reels.json holds the default disabled config', async () => {
  const real = JSON.parse(await fs.readFile(path.join(ROOT, 'site/data/reels.json'), 'utf8'));
  assert.equal(real.enabled, false);
  assert.deepEqual(real.items, []);
  assert.deepEqual(reels.validate(real), reels.defaults());
});

test('drafts keep stable ids; publishing writes a public projection and Instagram_Reels rows', async (t) => {
  const app = await testApp(t);
  let r = await app.admin('/api/admin/docs/reels/draft', { method: 'PUT', body: { value: base([{ url: 'https://instagram.com/reels/ABCde12345?igsh=x', caption: 'Pens', thumbnail: 'assets/images/uploads/pen.png' }]) } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [first] = r.body.draft.items;
  assert.equal(first.url, URL1);
  // Edit + add + reorder: existing id is preserved, new reel gets its own id.
  const edited = { ...r.body.draft, items: [{ url: URL2, caption: 'Notebooks', active: true }, { ...first, caption: 'Gel pens' }] };
  r = await app.admin('/api/admin/docs/reels/draft', { method: 'PUT', body: { value: edited } });
  assert.equal(r.status, 200);
  assert.equal(r.body.draft.items[1].id, first.id);
  assert.equal(r.body.draft.items[1].caption, 'Gel pens');
  const second = r.body.draft.items[0];
  assert.notEqual(second.id, first.id);
  // Duplicates rejected over HTTP too.
  const dup = await app.admin('/api/admin/docs/reels/draft', { method: 'PUT', body: { value: { ...edited, items: [...r.body.draft.items, { url: 'https://www.instagram.com/p/ABCde12345/' }] } } });
  assert.equal(dup.status, 400);
  assert.match(dup.body.error, /duplicate/);

  // Hide the second reel, then publish the saved draft.
  r.body.draft.items[1].active = false;
  await app.admin('/api/admin/docs/reels/draft', { method: 'PUT', body: { value: r.body.draft } });
  const pub = await app.admin('/api/admin/docs/reels/publish', { method: 'POST' });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  assert.equal(pub.body.sync.ok, true, pub.body.sync.message);
  const pubFile = JSON.parse(await fs.readFile(path.join(app.site, 'data/reels.json'), 'utf8'));
  assert.deepEqual(Object.keys(pubFile).sort(), ['columns', 'description', 'enabled', 'heading', 'items', 'visibleCount']);
  assert.equal(pubFile.items.length, 1, 'hidden reels are not public');
  assert.deepEqual(Object.keys(pubFile.items[0]).sort(), ['caption', 'id', 'shortcode', 'thumbnail', 'url']);
  assert.equal(pubFile.items[0].id, second.id);

  let rows = app.gas.table('Instagram_Reels');
  assert.equal(rows.length, 2);
  const byId = Object.fromEntries(rows.map((row) => [row['Reel ID'], row]));
  assert.equal(byId[second.id]['Instagram Reel URL'], URL2);
  assert.equal(byId[second.id]['Display Order'], 1);
  assert.equal(byId[first.id]['Display Order'], 2);
  assert.equal(byId[first.id].Active, false);
  assert.equal(byId[first.id]['Custom Thumbnail Reference'], 'assets/images/uploads/pen.png');
  assert.equal(byId[first.id]['Publication State'], 'Published');
  assert.equal(byId[first.id].Version, 1);
  const settings = app.gas.table('Website_Settings').find((row) => row['Setting Key'] === 'reels');
  assert.ok(settings && !JSON.parse(settings['Value JSON']).items, 'section settings mirrored without the item list');

  // Remove the first reel and publish again: its row is kept and marked Removed.
  const doc = (await app.admin('/api/admin/docs/reels')).body;
  const again = await app.admin('/api/admin/docs/reels/publish', { method: 'POST', body: { value: { ...doc.published, items: doc.published.items.filter((i) => i.id !== first.id) } } });
  assert.equal(again.status, 200);
  rows = app.gas.table('Instagram_Reels');
  assert.equal(rows.length, 2, 'rows are never deleted');
  const removed = rows.find((row) => row['Reel ID'] === first.id);
  assert.equal(removed['Publication State'], 'Removed');
  assert.equal(removed.Version, 2);
  assert.equal(rows.find((row) => row['Reel ID'] === second.id).Version, 1, 'unchanged rows keep their version');
});

test('reels.sync in Apps Script validates input and requires an administrator', async (t) => {
  const app = await testApp(t);
  const good = { items: [{ id: 'r_abcdefghij12', url: URL1, thumbnail: '', caption: '=HYPERLINK("x")', active: true }] };
  assert.equal(app.gas.op('reels.sync', good, null).ok, false);
  assert.equal(app.gas.op('reels.sync', { items: [{ ...good.items[0], url: 'https://evil.test/reel/ABCde12345/' }] }).code, 'INVALID');
  assert.equal(app.gas.op('reels.sync', { items: [good.items[0], { ...good.items[0], id: 'r_otherid12345' }] }).code, 'INVALID');
  assert.equal(app.gas.op('reels.sync', { items: [{ ...good.items[0], thumbnail: 'javascript:alert(1)' }] }).code, 'INVALID');
  const ok = app.gas.op('reels.sync', good);
  assert.equal(ok.ok, true);
  assert.equal(app.gas.table('Instagram_Reels')[0].Caption, '\'=HYPERLINK("x")', 'formula-safe caption');
  assert.equal(app.gas.op('reels.sync', good).data.changed, 0, 'idempotent');
});

test('oembed lookup is disabled without a token and never leaks it', async (t) => {
  const app = await testApp(t);
  let r = await app.admin('/api/admin/reels/capabilities');
  assert.deepEqual(r.body, { oembed: false });
  r = await app.admin('/api/admin/reels/oembed', { method: 'POST', body: { url: URL1 } });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, false);
  assert.match(r.body.message, /upload a custom thumbnail/);
  r = await app.admin('/api/admin/reels/oembed', { method: 'POST', body: { url: 'https://evil.test/x' } });
  assert.equal(r.status, 400);

  const TOKEN = 'secret-meta-token-123|abc';
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(String(url));
    if (String(url).startsWith('https://graph.facebook.com/')) return new Response(JSON.stringify({ html: '<blockquote></blockquote>' }), { status: 200 });
    throw new Error(`unexpected fetch ${url} ${TOKEN}`);
  };
  const withToken = await testApp(t, { serverOptions: { metaOembedToken: TOKEN, fetch: fakeFetch } });
  assert.deepEqual((await withToken.admin('/api/admin/reels/capabilities')).body, { oembed: true });
  r = await withToken.admin('/api/admin/reels/oembed', { method: 'POST', body: { url: 'https://instagram.com/p/ABCde12345/' } });
  assert.equal(r.body.ok, false, 'no thumbnail_url → not used');
  assert.match(r.body.message, /upload a custom thumbnail/);
  assert.ok(!JSON.stringify(r.body).includes('secret-meta-token'));
  assert.equal(calls.length, 1);
  const called = new URL(calls[0]);
  assert.equal(called.pathname, '/instagram_oembed');
  assert.equal(called.searchParams.get('url'), URL1);

  // Upstream failures are swallowed without echoing the token.
  const failing = await testApp(t, { serverOptions: { metaOembedToken: TOKEN, fetch: async (u) => { throw new Error(`boom ${u}`); } } });
  r = await failing.admin('/api/admin/reels/oembed', { method: 'POST', body: { url: URL1 } });
  assert.equal(r.status, 200);
  assert.ok(!JSON.stringify(r.body).includes('secret-meta-token'));

  // A valid CDN thumbnail is stored locally as a site-relative upload.
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const good = await testApp(t, { serverOptions: { metaOembedToken: TOKEN, fetch: async (u) => String(u).startsWith('https://graph.facebook.com/')
    ? new Response(JSON.stringify({ thumbnail_url: 'https://scontent.cdninstagram.com/v/t51/abc.jpg' }), { status: 200 })
    : new Response(png, { status: 200, headers: { 'content-type': 'image/png' } }) } });
  r = await good.admin('/api/admin/reels/oembed', { method: 'POST', body: { url: URL1 } });
  assert.equal(r.body.ok, true, JSON.stringify(r.body));
  assert.match(r.body.thumbnail, /^assets\/images\/uploads\/reel-abcde12345-[a-z0-9]+\.png$/);
  assert.deepEqual(await fs.readFile(path.join(good.site, r.body.thumbnail)), png);
});

test('reel admin routes are admin-only (CSRF in sign-in-off mode, session in Google mode)', async (t) => {
  const app = await testApp(t);
  assert.equal((await app.request('/api/admin/reels/oembed', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: URL1 }) })).status, 403);
  assert.equal((await app.request('/api/admin/docs/reels/publish', { method: 'POST', headers: { Origin: app.base } })).status, 403);
  const google = await testApp(t, { env: { DASHBOARD_AUTH: 'google', GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret', ADMIN_EMAILS: 'admin@example.test' } });
  for (const [method, route] of [['GET', '/api/admin/reels/capabilities'], ['POST', '/api/admin/reels/oembed'], ['GET', '/api/admin/docs/reels'], ['POST', '/api/admin/docs/reels/publish']])
    assert.equal((await google.request(route, { method })).status, 401, `${method} ${route}`);
});
