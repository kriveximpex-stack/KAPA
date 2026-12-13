'use strict';
// Regression tests for review findings (R1 access).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { testApp } = require('./support/harness');
const { createAbuse, ipKey } = require('../dashboard/lib/abuse');

const company = { name: 'Test Stationery', address: 'Pune', phone: '9800000000', email: 'sales@example.test', gstin: '' };
const quote = () => ({
  customer: { name: 'Asha Rao', company: 'Asha Traders', address: 'MG Road, Pune', phone: '9876543210', email: 'asha@example.test', gstin: '' },
  company, quotationDate: '2026-12-11', validityDate: '2026-12-26', currency: 'INR', status: 'Draft',
  items: [{ productId: 'p-gel-pen', productName: 'Gel pen', quantity: 3, unit: 'CTN', unitPrice: 333.33 }],
  charges: [], taxes: [], notes: '', terms: '',
});

test('R1: cross-site requests cannot reach admin GETs; quotation PDF (writes to Drive) needs POST + CSRF', async (t) => {
  const app = await testApp(t, { drive: true });
  const created = await app.admin('/api/admin/quotations', { method: 'POST', body: { quotation: quote() } });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const id = created.body.quotationId;
  const crossSite = { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors' };
  for (const route of [`/api/admin/quotations/${id}/pdf`, '/api/admin/enquiries/export.csv', '/api/admin/quotations'])
    assert.equal((await app.request(route, { headers: crossSite })).status, 403, route);
  // <img src> style request: no Origin header, only Sec-Fetch-Site (also same-site = another localhost port).
  for (const site of ['cross-site', 'same-site'])
    assert.equal((await app.request('/api/admin/quotations', { headers: { 'Sec-Fetch-Site': site } })).status, 403, site);
  // A foreign Origin alone (older browsers without Sec-Fetch-*) is refused too.
  assert.equal((await app.request('/api/admin/quotations', { headers: { Origin: 'https://evil.example' } })).status, 403);
  // GET never generates the PDF any more (it would write a Drive file and patch the sheet).
  assert.equal((await app.request(`/api/admin/quotations/${id}/pdf`)).status, 405);
  // POST without the CSRF token is refused.
  assert.equal((await app.request(`/api/admin/quotations/${id}/pdf`, { method: 'POST', headers: { Origin: app.base } })).status, 403);
  assert.equal(app.gas.drive.uploads().length, 0, 'no Drive file was created by refused requests');
  // The dashboard itself still works: same-origin GET and the CSRF-protected POST.
  assert.equal((await app.request('/api/admin/quotations', { headers: { 'Sec-Fetch-Site': 'same-origin' } })).status, 200);
  assert.equal((await app.request('/api/admin/quotations', { headers: { 'Sec-Fetch-Site': 'none' } })).status, 200);
  const r = await app.admin(`/api/admin/quotations/${id}/pdf`, { method: 'POST', headers: { 'Sec-Fetch-Site': 'same-origin' } });
  assert.equal(r.status, 200);
  assert.equal(r.response.headers.get('content-type'), 'application/pdf');
  assert.equal(app.gas.drive.uploads().length, 1);
});

test('R1: rate-limit buckets are per key family with eviction and keyed on the IPv6 /64', () => {
  const abuse = createAbuse('x'.repeat(32));
  for (let i = 0; i < 12000; i++) abuse.limit(`public:${ipKey(`2001:db8:${i.toString(16)}::1`)}`, 120, 60000);
  // Flooding public buckets must not block new clients, login or global buckets.
  assert.doesNotThrow(() => abuse.limit('public:203.0.113.9', 120, 60000));
  assert.doesNotThrow(() => abuse.limit('login:127.0.0.1', 20, 60000));
  assert.doesNotThrow(() => abuse.limit('submit:global', 300, 3600000));
  // Addresses in the same IPv6 /64 share one budget; IPv4-mapped addresses equal plain IPv4.
  assert.equal(ipKey('2001:db8:1:2:aaaa::1'), ipKey('2001:db8:1:2:ffff:1:2:3'));
  assert.notEqual(ipKey('2001:db8:1:2::1'), ipKey('2001:db8:1:3::1'));
  assert.equal(ipKey('::ffff:198.51.100.7'), '198.51.100.7');
  assert.equal(ipKey('2001:db8::1'), ipKey('2001:0db8:0000:0000:1::'));
  const b = createAbuse('x'.repeat(32));
  for (let i = 1; i <= 10; i++) b.limit(`submit:${ipKey(`2001:db8:5:5::${i.toString(16)}`)}`, 10, 60000);
  assert.throws(() => b.limit(`submit:${ipKey('2001:db8:5:5::99')}`, 10, 60000), /Too many/);
});

test('R1: PUT /api/data/products drops keys that are not public product fields before writing site/data', async (t) => {
  const app = await testApp(t, { gas: false });
  const products = JSON.parse(await fs.readFile(path.join(app.site, 'data/products.json'), 'utf8'));
  products[0] = { ...products[0], costPrice: 12.5, supplierNote: 'private' };
  products[1] = { ...products[1], active: false };
  const r = await app.admin('/api/data/products', { method: 'PUT', body: products });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const disk = JSON.parse(await fs.readFile(path.join(app.site, 'data/products.json'), 'utf8'));
  assert.equal(disk.length, products.length, 'inactive products are kept (hidden, but still in the published file)');
  assert.ok(!('costPrice' in disk[0]) && !('supplierNote' in disk[0]));
  assert.equal(disk[0].name, products[0].name);
  assert.equal(disk[1].active, false);
});

/* ---------------- R3 injection ---------------- */
const { randomUUID: r3Uuid, createHmac: r3Hmac } = require('node:crypto');
const { checkField } = require('../dashboard/lib/validation');
const { TEST_SECRET: R3_SECRET } = require('./support/harness');
// URL query/fragment characters in an "email" would turn mailto:<email> into mailto:a?cc=…&subject=…&body=….
const R3_BAD_EMAILS = ['a?cc=attacker%40evil.com&subject=payment%20changed&body=pay%20to%20iban@b.co', 'a&cc=x@b.co', 'a%3fcc=x@b.co', 'a#x@b.co', 'a@b.co?cc=x', 'a@b.co&cc=x', 'a@b.co#x'];
const R3_GOOD_EMAILS = ['asha@example.test', 'first.last+tag@sub.example.co.in', "o'neil_x-y@b.co"];

test('R3: email checks (gateway, Apps Script, site form) refuse ? & % # so an address cannot add mailto: fields', async (t) => {
  for (const v of R3_BAD_EMAILS) assert.throws(() => checkField({ id: 'email', label: 'Email', type: 'email' }, v), /valid email/, v);
  for (const v of R3_GOOD_EMAILS) assert.equal(checkField({ id: 'email', label: 'Email', type: 'email' }, v), v.toLowerCase(), v);

  const app = await testApp(t);
  const sub = (email) => ({ submissionKey: r3Uuid(), formVersion: 1, fields: { name: 'Asha Rao', email }, fieldSnapshot: { name: { label: 'Name', type: 'text' }, email: { label: 'Email', type: 'email' } },
    items: [{ productId: 'p-gel-pen', productName: 'Gel pen', quantity: 2, unit: 'CTN', notes: '' }], attachmentCount: 0 });
  for (const v of R3_BAD_EMAILS) assert.equal(app.gas.op('enquiries.submit', sub(v), null).code, 'INVALID', `Apps Script accepted ${v}`);
  for (const v of R3_GOOD_EMAILS) assert.equal(app.gas.op('enquiries.submit', sub(v.toLowerCase()), null).ok, true, v);

  // Public endpoint end-to-end.
  const token = () => { const data = Buffer.from(JSON.stringify({ at: Date.now() - 3000, id: r3Uuid() })).toString('base64url'); return `${data}.${r3Hmac('sha256', R3_SECRET).update(data).digest('base64url')}`; };
  const r = await app.request('/api/public/enquiries', { method: 'POST', headers: { Origin: app.base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ submissionKey: r3Uuid(), formVersion: 1, fields: { name: 'Asha Rao', email: R3_BAD_EMAILS[0] }, items: [{ productId: 'p-gel-pen', quantity: 2 }], token: token(), website: '' }) });
  assert.equal(r.status, 400, JSON.stringify(r.body));

  // The site's own form check (same rules as the server) in a real browser.
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('https://**', (rt) => rt.abort());
  await page.goto(app.base + '/preview/');
  await page.waitForFunction(() => window.StationeryEnquiryForm);
  const site = await page.evaluate(([bad, good]) => {
    const P = window.StationeryEnquiryForm.PATTERNS.email;
    return { bad: bad.filter((v) => P.test(v.toLowerCase())), good: good.filter((v) => !P.test(v.toLowerCase())) };
  }, [R3_BAD_EMAILS, R3_GOOD_EMAILS]);
  assert.deepEqual(site.bad, [], 'site form accepts these addresses');
  assert.deepEqual(site.good, [], 'site form refuses these valid addresses');
});

test('R3: the dashboard reply link encodes a stored address, so an old row cannot add cc/subject/body to mailto:', async (t) => {
  const app = await testApp(t);
  const ok = app.gas.op('enquiries.submit', { submissionKey: r3Uuid(), formVersion: 1, fields: { name: 'Asha Rao', email: 'asha@example.test' },
    fieldSnapshot: { name: { label: 'Name', type: 'text' }, email: { label: 'Email', type: 'email' } },
    items: [{ productId: 'p-gel-pen', productName: 'Gel pen', quantity: 2, unit: 'CTN', notes: '' }], attachmentCount: 0 }, null);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  // A row saved before the stricter check (or edited straight in the Sheet).
  const evil = 'a?cc=attacker%40evil.com&subject=payment%20changed&body=pay%20to%20iban@b.co';
  const sheet = app.gas.sheets.get('Enquiries');
  const head = sheet.rows[0];
  sheet.rows[1][head.indexOf('Email')] = evil;
  const fv = head.indexOf('Field Values JSON');
  sheet.rows[1][fv] = JSON.stringify({ ...JSON.parse(sheet.rows[1][fv]), email: evil });

  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.route('https://**', (rt) => rt.abort());
  await page.goto(app.base + '/#enquiries');
  const link = page.locator('a[href^="mailto:"]').filter({ hasText: 'iban' }).first();
  await link.waitFor({ state: 'attached' });
  assert.equal(await link.textContent(), evil, 'the address is still shown as stored');
  const u = new URL(await link.getAttribute('href'));
  assert.equal(u.search, '', `mailto link has extra fields: ${u.href}`);
  assert.equal(decodeURIComponent(u.pathname), evil, 'the whole stored value is the single recipient');
  // A normal address keeps a plain, readable link.
  sheet.rows[1][head.indexOf('Email')] = 'first.last+tag@b.co';
  sheet.rows[1][fv] = JSON.stringify({ ...JSON.parse(sheet.rows[1][fv]), email: 'first.last+tag@b.co' });
  await page.reload();
  const plain = page.locator('a[href^="mailto:"]').filter({ hasText: 'first.last' }).first();
  await plain.waitFor({ state: 'attached' });
  assert.equal(decodeURIComponent((await plain.getAttribute('href')).slice(7)), 'first.last+tag@b.co');
  assert.match(await plain.getAttribute('href'), /^mailto:first\.last%2Btag@b\.co$/);
});
