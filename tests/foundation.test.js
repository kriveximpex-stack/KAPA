'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { testApp } = require('./support/harness');

test('"Remove unused images" keeps images used only by dashboard documents (theme logo, drafts)', async t => {
  const app = await testApp(t, { gas: false });
  const uploads = path.join(app.site, 'assets/images/uploads');
  await fs.mkdir(uploads, { recursive: true });
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  for (const f of ['logo-a.png', 'thumb-b.png', 'unused-c.png']) await fs.writeFile(path.join(uploads, f), png);
  const theme = (await app.admin('/api/admin/docs/theme')).body.published;
  assert.equal((await app.admin('/api/admin/docs/theme/publish', { method: 'POST', body: { value: { ...theme, logo: 'assets/images/uploads/logo-a.png' } } })).status, 200);
  const reels = (await app.admin('/api/admin/docs/reels')).body.published;
  const draft = { ...reels, items: [{ url: 'https://www.instagram.com/reel/ABCDE12345/', thumbnail: 'assets/images/uploads/thumb-b.png', caption: '', active: true }] };
  assert.equal((await app.admin('/api/admin/docs/reels/draft', { method: 'PUT', body: { value: draft } })).status, 200);
  const r = await app.admin('/api/cleanup-images', { method: 'POST' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.removed, ['unused-c.png']);
  assert.deepEqual((await fs.readdir(uploads)).filter(f => !f.startsWith('.')).sort(), ['logo-a.png', 'thumb-b.png']);
});

test('the demo-only harness never writes into the real site/data folder', async t => {
  const real = path.join(__dirname, '../site/data/theme.json');
  const before = await fs.readFile(real, 'utf8');
  const app = await testApp(t, { gas: false });
  const theme = (await app.admin('/api/admin/docs/theme')).body.published;
  await app.admin('/api/admin/docs/theme/publish', { method: 'POST', body: { value: { ...theme, borderRadius: 4 } } });
  assert.equal(await fs.readFile(real, 'utf8'), before);
});
