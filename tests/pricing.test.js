'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { testApp, ROOT } = require('./support/harness');
const pricing = require('../dashboard/features/pricing');

const PRODUCTS = [{ id: 'p-gel-pen', name: 'Gel pen' }, { id: 'p-notebook', name: 'Notebook' }, { id: 'p-old', name: 'Old', active: false }];
const item = (extra = {}) => ({ pricePerCtn: 1250, moqCtn: 5, enabled: true, publicVisible: true, ...extra });
const doc = (items = {}, extra = {}) => ({ enabled: true, publicVisible: true, showEstimate: true, currency: 'INR', items, ...extra });

test('pricing validation: bounds, decimals, MOQ, switches, currency and stale products', () => {
  const v = (value) => pricing.validatePricing(value, PRODUCTS);
  assert.deepEqual(v({}), pricing.defaults());
  for (const price of [0, -1, 10000000.01, 12.345, '1250', NaN, Infinity, null]) assert.throws(() => v(doc({ 'p-gel-pen': item({ pricePerCtn: price }) })), /price per CTN/, String(price));
  for (const moq of [0, 1.5, -2, '5', 1000001]) assert.throws(() => v(doc({ 'p-gel-pen': item({ moqCtn: moq }) })), /MOQ/, String(moq));
  assert.throws(() => v(doc({ 'p-gel-pen': item({ enabled: 'yes' }) })), /invalid value/);
  assert.throws(() => v(doc({}, { publicVisible: 1 })), /Show prices publicly/);
  assert.throws(() => v(doc({}, { currency: 'USD' })), /INR/);
  assert.throws(() => v(doc([])), /price list/);
  const ok = v(doc({ 'p-gel-pen': item({ pricePerCtn: 10000000 }), 'p-notebook': { pricePerCtn: 99.5 }, 'p-deleted': item() }));
  assert.deepEqual(Object.keys(ok.items), ['p-gel-pen', 'p-notebook'], 'stale product ids are dropped');
  assert.deepEqual(ok.items['p-notebook'], { pricePerCtn: 99.5, moqCtn: 1, enabled: true, publicVisible: true }, 'defaults');
});

test('public projection never contains hidden or switched-off prices', () => {
  const items = { 'p-gel-pen': item(), 'p-notebook': item({ pricePerCtn: 777.77, publicVisible: false }), 'p-old': item({ pricePerCtn: 555 }) };
  const clean = pricing.validatePricing(doc(items), PRODUCTS);
  assert.deepEqual(pricing.projectPricing(clean, PRODUCTS), { enabled: true, currency: 'INR', showEstimate: true, items: { 'p-gel-pen': { pricePerCtn: 1250, moqCtn: 5 } } });
  assert.deepEqual(pricing.projectPricing({ ...clean, enabled: false }, PRODUCTS), { enabled: false });
  assert.deepEqual(pricing.projectPricing({ ...clean, publicVisible: false }, PRODUCTS), { enabled: false });
  assert.deepEqual(pricing.projectPricing(pricing.validatePricing(doc({ 'p-gel-pen': item({ enabled: false }) }), PRODUCTS), PRODUCTS).items, {});
  assert.deepEqual(pricing.privatePrices(clean)['p-notebook'], { pricePerCtn: 777.77, moqCtn: 5 }, 'private lookup keeps hidden prices');
});

test('the real site/data/pricing.json is the disabled default', async () => {
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(ROOT, 'site/data/pricing.json'), 'utf8')), { enabled: false });
});

test('publishing writes only the public projection and mirrors every price to Product_Pricing', async (t) => {
  const app = await testApp(t);
  const value = doc({ 'p-gel-pen': item(), 'p-notebook': item({ pricePerCtn: 777.77, publicVisible: false }), 'p-stapler': item({ pricePerCtn: 888.88, enabled: false }), 'p-gone': item() });
  let r = await app.admin('/api/admin/docs/pricing/draft', { method: 'PUT', body: { value } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.draft.items['p-gone'], undefined);
  const publicFile = async () => fs.readFile(path.join(app.site, 'data/pricing.json'), 'utf8');
  assert.deepEqual(JSON.parse(await publicFile()), { enabled: false }, 'drafts do not change the website');
  r = await app.admin('/api/admin/docs/pricing/publish', { method: 'POST' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.sync.ok, true, r.body.sync.message);
  const pub = await publicFile();
  assert.deepEqual(JSON.parse(pub), { enabled: true, currency: 'INR', showEstimate: true, items: { 'p-gel-pen': { pricePerCtn: 1250, moqCtn: 5 } } });
  for (const route of ['/preview/data/pricing.json', '/preview/data/products.json', '/api/public/products', '/preview/data/%70ricing.json']) {
    const text = await (await app.request(route)).text();
    assert.ok(!text.includes('777.77') && !text.includes('888.88'), `${route} leaks a hidden price`);
  }
  assert.ok(!(await (await app.request('/preview/data/products.json')).text()).includes('1250'), 'products.json has no prices');
  // The private full copy keeps everything.
  const priv = JSON.parse(await fs.readFile(path.join(app.privateDir, 'published/pricing.json'), 'utf8'));
  assert.equal(priv.items['p-notebook'].pricePerCtn, 777.77);
  const rows = Object.fromEntries(app.gas.table('Product_Pricing').map((row) => [row['Product ID'], row]));
  assert.deepEqual(Object.keys(rows).sort(), ['p-gel-pen', 'p-notebook', 'p-stapler']);
  assert.equal(rows['p-notebook']['Price per CTN'], 777.77);
  assert.equal(rows['p-notebook']['Publicly Visible'], false);
  assert.equal(rows['p-stapler']['Pricing Enabled'], false);
  assert.equal(rows['p-gel-pen']['Minimum Order Quantity'], 5);
  assert.equal(rows['p-gel-pen'].Currency, 'INR');
  const settings = app.gas.table('Website_Settings').find((row) => row['Setting Key'] === 'pricing_settings');
  assert.deepEqual(JSON.parse(settings['Value JSON']), { enabled: true, publicVisible: true, showEstimate: true, currency: 'INR' });

  // Turning "Show prices publicly" off removes every price from the public file; removed items stay in Sheets as disabled.
  r = await app.admin('/api/admin/docs/pricing/publish', { method: 'POST', body: { value: { ...priv, publicVisible: false, items: { 'p-gel-pen': priv.items['p-gel-pen'] } } } });
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(await publicFile()), { enabled: false });
  const after = Object.fromEntries(app.gas.table('Product_Pricing').map((row) => [row['Product ID'], row]));
  assert.equal(app.gas.table('Product_Pricing').length, 3, 'rows are never deleted');
  assert.equal(after['p-notebook']['Pricing Enabled'], false);
  assert.equal(after['p-notebook']['Publicly Visible'], false);
  assert.equal(after['p-gel-pen']['Pricing Enabled'], true);
});

test('pricing.sync validates input, is formula-safe and requires an administrator', async (t) => {
  const app = await testApp(t);
  const row = { productId: 'p-gel-pen', productName: '=HYPERLINK("x")', pricePerCtn: 10.5, moqCtn: 1, enabled: true, publicVisible: true };
  assert.equal(app.gas.op('pricing.sync', { currency: 'INR', items: [row] }, null).code, 'UNAUTHORIZED');
  for (const bad of [{ pricePerCtn: 0 }, { pricePerCtn: 1.234 }, { pricePerCtn: 10000001 }, { moqCtn: 0 }, { moqCtn: 1.5 }, { enabled: 'yes' }, { productId: '../x' }])
    assert.equal(app.gas.op('pricing.sync', { currency: 'INR', items: [{ ...row, ...bad }] }).code, 'INVALID', JSON.stringify(bad));
  assert.equal(app.gas.op('pricing.sync', { currency: 'USD', items: [row] }).code, 'INVALID');
  assert.equal(app.gas.op('pricing.sync', { currency: 'INR', items: [row, row] }).code, 'INVALID', 'duplicate ids');
  assert.equal(app.gas.op('pricing.sync', { currency: 'INR', items: [row] }).ok, true);
  assert.equal(app.gas.table('Product_Pricing')[0]['Product Name'], '\'=HYPERLINK("x")');
});

test('pricing document and public fallbacks', async (t) => {
  const app = await testApp(t);
  const r = await app.admin('/api/admin/docs/pricing');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.published, pricing.defaults());
  // Admin-only (CSRF in sign-in-off mode, session in Google mode).
  assert.equal((await app.request('/api/admin/docs/pricing/publish', { method: 'POST', headers: { Origin: app.base } })).status, 403);
  const google = await testApp(t, { env: { DASHBOARD_AUTH: 'google', GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret', ADMIN_EMAILS: 'admin@example.test' } });
  assert.equal((await google.request('/api/admin/docs/pricing')).status, 401);
  // Without Sheets, publishing still updates the website files and says so.
  const local = await testApp(t, { gas: false });
  const p = await local.admin('/api/admin/docs/pricing/publish', { method: 'POST', body: { value: doc({ 'p-gel-pen': item() }) } });
  assert.equal(p.status, 200);
  assert.equal(p.body.sync.skipped, true);
  assert.equal(JSON.parse(await fs.readFile(path.join(local.site, 'data/pricing.json'), 'utf8')).items['p-gel-pen'].pricePerCtn, 1250);
});

test('R4: hiding or deleting a priced product removes its price from the public pricing.json at once', async (t) => {
  const app = await testApp(t);
  let r = await app.admin('/api/admin/docs/pricing/publish', { method: 'POST', body: { value: doc({ 'p-gel-pen': item(), 'p-notebook': item({ pricePerCtn: 640 }) }) } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const publicPrices = async () => JSON.parse(await fs.readFile(path.join(app.site, 'data/pricing.json'), 'utf8')).items;
  assert.deepEqual(Object.keys(await publicPrices()).sort(), ['p-gel-pen', 'p-notebook']);
  const products = JSON.parse(await fs.readFile(path.join(app.site, 'data/products.json'), 'utf8'));
  // Hide the gel pen.
  r = await app.admin('/api/data/products', { method: 'PUT', body: products.map((p) => (p.id === 'p-gel-pen' ? { ...p, active: false } : p)) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(Object.keys(await publicPrices()), ['p-notebook'], 'hidden product price left the public file');
  assert.ok(!(await (await app.request('/preview/data/pricing.json')).text()).includes('p-gel-pen'));
  // Delete the notebook (and show the gel pen again: its private price comes back).
  r = await app.admin('/api/data/products', { method: 'PUT', body: products.filter((p) => p.id !== 'p-notebook') });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(await publicPrices(), { 'p-gel-pen': { pricePerCtn: 1250, moqCtn: 5 } });
});

test('R4: product edits do not create pricing.json when none was ever there', async (t) => {
  const app = await testApp(t, { gas: false });
  await fs.rm(path.join(app.site, 'data/pricing.json'));
  const products = JSON.parse(await fs.readFile(path.join(app.site, 'data/products.json'), 'utf8'));
  assert.equal((await app.admin('/api/data/products', { method: 'PUT', body: products })).status, 200);
  await assert.rejects(fs.access(path.join(app.site, 'data/pricing.json')));
});
