'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHmac, randomUUID } = require('node:crypto');
const { loadConfig } = require('../dashboard/lib/config');
const { createServer } = require('../dashboard/server');
const { freePort } = require('./support/harness');
const { validateEnquiry } = require('../dashboard/lib/validation');
const { createSheets } = require('../dashboard/lib/apps-script');
const { validateFile, MAX_FILE_BYTES } = require('../dashboard/lib/drive');
const origin = 'http://localhost:4000';
const secret = 'test-only-signing-secret-with-more-than-32-characters';
function config(extra = {}) {
  return loadConfig({ DASHBOARD_AUTH: 'google', APP_ORIGIN: origin, GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret', ADMIN_EMAILS: 'admin@example.test', APPS_SCRIPT_URL: 'https://script.google.com/macros/s/test-deployment/exec', APPS_SCRIPT_SECRET: secret, ENQUIRY_TOKEN_SECRET: secret, ...extra });
}
const payload = () => ({ submissionKey: randomUUID(), formVersion: 1, fields: { name: 'Test buyer', company: 'Buyer Co', email: 'buyer@example.test', phone: '', city: 'Pune', message: '=HYPERLINK("https://invalid.test")' }, items: [{ productId: 'p-gel-pen', quantity: 2 }, { productId: 'p-notebook', quantity: 3 }] });
async function app(t, options = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stationery-test-'));
  const site = path.join(dir, 'site');
  await fs.cp(path.join(__dirname, '../site'), site, { recursive: true });
  let authParams;
  const google = {
    generateAuthUrl: p => { authParams = p; return `https://accounts.google.com/test?state=${p.state}`; },
    getToken: async p => { assert.equal(typeof p.codeVerifier, 'string'); return { tokens: { id_token: 'test-only' } }; },
    verifyIdToken: async () => ({ getPayload: () => ({ sub: 'test-sub', email: 'admin@example.test', email_verified: true, nonce: authParams.nonce, ...options.identity }) }),
  };
  const calls = [];
  const sheets = { call: async (...args) => { calls.push(args); return options.onSheets ? options.onSheets(...args) : { enquiryId: 'ENQ-test', duplicate: calls.length > 1 }; } };
  const server = createServer({ config: options.config || config(), google, sheets, siteDir: site, backupDir: path.join(dir, 'backups') });
  // Use the harness port picker: it skips ports fetch() refuses ("bad port") and retries on a port race.
  for (let attempt = 0; ; attempt++) {
    const port = await freePort();
    try { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(); }); }); break; }
    catch (e) { if (e.code !== 'EADDRINUSE' || attempt >= 20) throw e; }
  }
  server.keepAliveTimeout = 120000;
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await fs.rm(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (route, options) => fetch(base + route, options);
  async function login() {
    const begin = await request('/auth/login', { redirect: 'manual' });
    assert.equal(begin.status, 302);
    const state = new URL(begin.headers.get('location')).searchParams.get('state');
    const callback = await request(`/auth/callback?code=test-code&state=${state}`, { redirect: 'manual', headers: { Cookie: begin.headers.get('set-cookie').split(';')[0] } });
    const cookie = callback.headers.getSetCookie().find(x => x.startsWith('stationery_session='))?.split(';')[0];
    return { callback, cookie };
  }
  return { request, login, calls, site };
}
function token(at = Date.now() - 3000) {
  const data = Buffer.from(JSON.stringify({ at, id: randomUUID() })).toString('base64url');
  return data + '.' + createHmac('sha256', secret).update(data).digest('base64url');
}
test('unconfigured installation fails closed while the existing storefront loads', async t => {
  const { request } = await app(t, { config: config({ GOOGLE_CLIENT_ID: '', APPS_SCRIPT_URL: '' }) });
  assert.equal((await request('/', { redirect: 'manual' })).headers.get('location'), '/login.html');
  assert.equal((await request('/login.html')).status, 200);
  const status = await (await request('/api/auth/status')).json();
  assert.equal(status.configured, false);
  assert.equal((await request('/auth/login')).status, 503);
  assert.equal((await request('/preview/index.html')).status, 200);
  assert.equal((await request('/preview/products.html')).status, 200);
  assert.equal((await request('/preview/assets/js/main.js')).status, 200);
  assert.equal((await (await request('/api/public/config')).json()).enquiriesEnabled, false);
  assert.equal((await request('/api/public/enquiries', { method: 'POST', headers: { Origin: origin } })).status, 503);
});
test('all existing and new administrative APIs reject anonymous requests', async t => {
  const { request } = await app(t);
  for (const [route, method] of [['/api/data','GET'],['/api/data/products','PUT'],['/api/upload','POST'],['/api/cleanup-images','POST'],['/api/git/status','GET'],['/api/git/publish','POST'],['/api/admin/enquiries','GET'],['/api/admin/integrations/check','POST'],['/api/auth/logout','POST']]) {
    assert.equal((await request(route, { method })).status, 401, `${method} ${route}`);
  }
});
test('OAuth allowlist, verified email and nonce checks reject unauthorized identities', async t => {
  for (const identity of [{ email: 'other@example.test' }, { email_verified: false }, { nonce: 'wrong' }, { sub: '' }]) {
    const { login } = await app(t, { identity });
    assert.equal((await login()).callback.status, 403);
  }
});
test('OAuth callback rejects missing browser binding and replayed state', async t => {
  const { request, login } = await app(t);
  const start = await request('/auth/login', { redirect: 'manual' });
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  assert.equal((await request(`/auth/callback?code=x&state=${state}`, { redirect: 'manual' })).status, 403);
  assert.equal((await request(`/auth/callback?code=x&state=${state}`, { redirect: 'manual', headers: { Cookie: start.headers.get('set-cookie').split(';')[0] } })).status, 403);
  assert.equal((await login()).callback.status, 302);
});
test('authenticated editing requires CSRF and origin, saves content, and logout revokes access', async t => {
  const { request, login, site } = await app(t);
  const { callback, cookie } = await login();
  assert.equal(callback.status, 302);
  assert.match(callback.headers.getSetCookie().join(';'), /HttpOnly/);
  const session = await (await request('/api/auth/status', { headers: { Cookie: cookie } })).json();
  const original = JSON.parse(await fs.readFile(path.join(site, 'data/site.json')));
  const body = JSON.stringify({ ...original, companyName: 'Updated test company' });
  const headers = { Cookie: cookie, 'Content-Type': 'application/json', Origin: origin };
  assert.equal((await request('/api/data/site', { method: 'PUT', headers, body })).status, 403);
  assert.equal((await request('/api/data/site', { method: 'PUT', headers: { ...headers, Origin: 'https://evil.test', 'X-CSRF-Token': session.csrf }, body })).status, 403);
  assert.equal((await request('/api/data/site', { method: 'PUT', headers: { ...headers, 'X-CSRF-Token': session.csrf }, body })).status, 200);
  assert.equal(JSON.parse(await fs.readFile(path.join(site, 'data/site.json'))).companyName, 'Updated test company');
  assert.equal((await request('/api/auth/logout', { method: 'POST', headers: { ...headers, 'X-CSRF-Token': session.csrf } })).status, 200);
  assert.equal((await request('/api/data', { headers: { Cookie: cookie } })).status, 401);
});
test('public catalogue omits hidden products and arbitrary/private fields', async t => {
  const { request, site } = await app(t);
  await fs.writeFile(path.join(site, 'data/products.json'), JSON.stringify([{ id: 'shown', name: 'Shown', price: 900, internalNote: 'private' }, { id: 'hidden', name: 'Hidden', active: false }]));
  for (const route of ['/api/public/products', '/preview/data/products.json', '/preview/data/%70roducts.json', '/preview/data%2fproducts.json']) {
    const products = await (await request(route)).json();
    assert.deepEqual(products, [{ id: 'shown', name: 'Shown' }]);
  }
  assert.equal((await request('/preview/%2eprivate')).status, 404);
});
test('submission uses canonical product data, forwards a stable retry key, and confirms Sheets result', async t => {
  const { request, calls } = await app(t);
  const body = payload(); body.items[0].productName = 'forged'; body.items[0].price = 1;
  const send = () => request('/api/public/enquiries', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, token: token(), website: '' }) });
  const first = await send(); assert.equal(first.status, 201);
  assert.equal((await first.json()).enquiryId, 'ENQ-test');
  assert.equal((await send()).status, 200);
  assert.equal(calls[0][0], 'enquiries.submit');
  assert.equal(calls[0][1].submissionKey, calls[1][1].submissionKey);
  assert.equal(calls[0][1].items[0].productName, '0.5 mm Gel Pen (Blue/Black/Red)');
  assert.equal(calls[0][1].items[0].quantity, 2);
  assert.equal(calls[0][1].items[1].quantity, 3);
  assert.equal(calls[0][1].items[0].unit, 'CTN');
  assert.equal(calls[0][1].items[0].price, undefined);
  assert.deepEqual(calls[0][1].fieldSnapshot.name, { label: 'Your name', type: 'text' });
  assert.equal(calls[0][1].fields.message, '=HYPERLINK("https://invalid.test")');
});
test('spam, forged/expired tokens, cross-origin and oversized submissions are rejected', async t => {
  const { request, calls } = await app(t);
  const post = (overrides = {}, requestOrigin = origin) => request('/api/public/enquiries', { method: 'POST', headers: { Origin: requestOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...payload(), token: token(), website: '', ...overrides }) });
  assert.equal((await post({ website: 'spam' })).status, 400);
  assert.equal((await post({ token: 'bad' })).status, 400);
  assert.equal((await post({ token: token(Date.now() - 3600000) })).status, 400);
  assert.equal((await post({ token: token(Date.now()) })).status, 400);
  assert.equal((await post({}, 'https://evil.test')).status, 403);
  assert.equal((await post({ unused: 'x'.repeat(70000) })).status, 413);
  assert.equal(calls.length, 0);
});
test('submission rate limits trigger without calling storage', async t => {
  const { request, calls } = await app(t);
  let response;
  for (let i = 0; i < 11; i++) response = await request('/api/public/enquiries', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'invalid' }) });
  assert.equal(response.status, 429); assert.equal(calls.length, 0);
});
test('validation rejects missing names/contact, invalid email/phone and invalid quantities', () => {
  const products = [{ id: 'p-gel-pen', name: 'Pen' }, { id: 'p-notebook', name: 'Book' }];
  for (const quantity of [0, -1, 1.5, '2', 1000001]) {
    const p = payload(); p.items[0].quantity = quantity;
    assert.throws(() => validateEnquiry(p, products), /Quantities/);
  }
  for (const fields of [{ name: '' }, { email: 'bad@domain' }, { phone: '12345' }, { email: '', phone: '' }]) {
    const p = payload(); Object.assign(p.fields, fields); assert.throws(() => validateEnquiry(p, products));
  }
  const dup = payload(); dup.items.push(dup.items[0]); assert.throws(() => validateEnquiry(dup, products), /duplicate/);
});
test('Apps Script client signs exact message and keeps upstream errors private', async () => {
  const client = createSheets(config(), async (url, options) => {
    const { message, signature } = JSON.parse(options.body);
    assert.equal(signature, createHmac('sha256', secret).update(message).digest('hex'));
    assert.equal(JSON.parse(message).operation, 'health');
    return { ok: true, json: async () => ({ ok: true, data: { connected: true } }) };
  });
  assert.deepEqual(await client.call('health'), { connected: true });
  const failed = createSheets(config(), async () => { throw new Error('sensitive upstream token'); });
  await assert.rejects(() => failed.call('health'), e => e.status === 503 && !e.message.includes('sensitive'));
});
test('private attachment groundwork checks type signatures and the 15 MiB boundary', () => {
  const fixtures = [['a.jpg','image/jpeg',Buffer.from([255,216,255])],['a.jpeg','image/jpeg',Buffer.from([255,216,255])],['a.png','image/png',Buffer.from([137,80,78,71,13,10,26,10])],['a.pdf','application/pdf',Buffer.from('%PDF-1.7')]];
  for (const [name,mime,header] of fixtures) {
    assert.doesNotThrow(() => validateFile(name,mime,MAX_FILE_BYTES,header));
    assert.throws(() => validateFile(name,mime,MAX_FILE_BYTES+1,header), /15 MiB/);
    assert.throws(() => validateFile(name,mime,100,Buffer.from('not a file')), /not supported/);
  }
  assert.throws(() => validateFile('script.svg','image/svg+xml',100,Buffer.from('<svg>')));
});
