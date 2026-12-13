'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { testApp } = require('./support/harness');
const quotations = require('../dashboard/features/quotations');

const company = { name: 'Apex Stationery Imports', address: 'Pune', phone: '+91 98765 43210', email: 'sales@example.com', gstin: '' };
const quote = (extra = {}) => ({
  customer: { name: 'Asha Rao', company: 'Asha Traders', address: 'MG Road, Pune', phone: '9876543210', email: 'asha@example.test', gstin: '' },
  company, quotationDate: '2026-12-11', validityDate: '2026-12-26', currency: 'INR', status: 'Draft',
  items: [{ productId: 'p-gel-pen', productName: 'Gel pen', quantity: 3, unit: 'CTN', unitPrice: 333.33 }],
  charges: [], taxes: [], notes: '', terms: '', ...extra,
});
const pdf = async (app, id) => { const { csrf } = await (await app.request('/api/auth/status')).json(); return app.request(`/api/admin/quotations/${id}/pdf`, { method: 'POST', headers: { Origin: app.base, 'X-CSRF-Token': csrf } }); };
const create = async (app, q = quote()) => { const r = await app.admin('/api/admin/quotations', { method: 'POST', body: { quotation: q } }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const addEnquiry = (app, id, status) => {
  const c = app.gas.context;
  c.append_(c.table_('Enquiries'), { 'Enquiry ID': id, 'Submission Date': new Date().toISOString(), 'Customer Name': 'Ravi Kumar', 'Company Name': 'Ravi Books', Email: 'ravi@example.test', 'Phone Number': '9876500000',
    City: 'Nagpur', State: 'Maharashtra', 'PIN Code': '440001', 'Enquiry Status': status, 'Submission State': 'Complete', 'Last Updated': '2026-01-01T00:00:00.000Z', Revision: 1,
    'Field Values JSON': JSON.stringify({ name: 'Ravi Kumar', company: 'Ravi Books', email: 'ravi@example.test', phone: '9876500000', city: 'Nagpur', state: 'Maharashtra', pincode: '440001' }) });
  c.append_(c.table_('Enquiry_Items'), { 'Enquiry ID': id, 'Item ID': `${id}-1`, 'Product ID': 'p-gel-pen', 'Product Name': '0.5 mm Gel Pen', Quantity: 12, 'Quantity Unit': 'CTN' });
  c.append_(c.table_('Enquiry_Items'), { 'Enquiry ID': id, 'Item ID': `${id}-2`, 'Product ID': 'p-stapler', 'Product Name': 'Stapler', Quantity: 4, 'Quantity Unit': 'CTN' });
};
const enquiryRow = (app, id) => app.gas.table('Enquiries').find((r) => r['Enquiry ID'] === id);

test('paise arithmetic: 3 × 333.33, charges, 18 % and 0 % taxes, round-half-up', () => {
  const t = quotations.computeTotals(quote({ charges: [{ label: 'Delivery', amount: 150.5 }], taxes: [{ label: 'GST', ratePercent: 18 }, { label: 'Cess', ratePercent: 0 }] }));
  assert.deepEqual(t.lines, [99999]);
  assert.equal(t.subtotal, 99999);
  assert.equal(t.charges, 15050);
  assert.deepEqual(t.taxes, [20709, 0]); // 115049 × 18 % = 20708.82 → 20709
  assert.equal(t.grand, 135758);
  // exactly half a paisa rounds up
  assert.deepEqual(quotations.computeTotals(quote({ items: [{ productName: 'x', quantity: 1, unitPrice: 0.25 }], taxes: [{ label: 'T', ratePercent: 2 }] })).taxes, [1]);
});

test('Node validation is strict and drops client totals', () => {
  const v = quotations.validateQuotation;
  const clean = v({ ...quote(), subtotal: 1, grandTotal: 2, items: [{ ...quote().items[0], lineTotal: 5 }] });
  assert.equal('subtotal' in clean || 'grandTotal' in clean || 'lineTotal' in clean.items[0], false);
  assert.throws(() => v(quote({ items: [{ productName: 'x', quantity: 2.5, unitPrice: 1 }] })), /whole number/);
  assert.throws(() => v(quote({ items: [{ productName: 'x', quantity: 0, unitPrice: 1 }] })), /whole number/);
  assert.throws(() => v(quote({ items: [{ productName: 'x', quantity: 1, unitPrice: 1.234 }] })), /2 decimals/);
  assert.throws(() => v(quote({ items: [{ productName: 'x', quantity: 1, unitPrice: 10000000.01 }] })), /unit price/);
  assert.throws(() => v(quote({ items: [] })), /at least one/);
  assert.throws(() => v(quote({ items: Array.from({ length: 101 }, () => ({ productName: 'x', quantity: 1, unitPrice: 1 })) })), /100/);
  assert.throws(() => v(quote({ validityDate: '2026-12-10' })), /cannot be before/);
  assert.throws(() => v(quote({ quotationDate: '2026-02-30' })), /valid date/);
  assert.throws(() => v(quote({ status: 'Paid' })), /Status/);
  assert.throws(() => v(quote({ currency: 'USD' })), /INR/);
  assert.throws(() => v(quote({ taxes: [{ label: 'GST', ratePercent: 101 }] })), /0 and 100/);
  assert.throws(() => v(quote({ customer: { ...quote().customer, name: ' ' } })), /Customer name is required/);
  assert.throws(() => v(quote({ customer: { ...quote().customer, email: 'nope' } })), /email/);
  assert.throws(() => v(quote({ notes: 'a\u0000b' })), /plain text/);
});

test('quotations are saved with server-recomputed totals and sequential numbers', async (t) => {
  const app = await testApp(t);
  const q = quote({ charges: [{ label: 'Delivery', amount: 150.5 }], taxes: [{ label: 'GST', ratePercent: 18 }, { label: 'Zero-rated', ratePercent: 0 }], subtotal: 1, tax: 1, grandTotal: 1 });
  const first = await create(app, q);
  assert.equal(first.quotationId, 'Q-2026-0001');
  assert.equal(first.revision, 1);
  assert.equal(first.subtotal, 999.99);
  assert.equal(first.chargesTotal, 150.5);
  assert.equal(first.tax, 207.09);
  assert.equal(first.grandTotal, 1357.58);
  assert.deepEqual(first.taxes, [{ label: 'GST', ratePercent: 18, amount: 207.09 }, { label: 'Zero-rated', ratePercent: 0, amount: 0 }]);
  assert.equal(first.items[0].lineTotal, 999.99);
  // Apps Script recomputes even when called directly with fake totals.
  const direct = app.gas.op('quotations.save', { quotation: { ...q, grandTotal: 5, items: [{ ...q.items[0], lineTotal: 1 }] } });
  assert.equal(direct.ok, true);
  assert.equal(direct.data.quotationId, 'Q-2026-0002');
  assert.equal(direct.data.grandTotal, 1357.58);
  const row = app.gas.table('Quotations')[0];
  assert.equal(row['Grand Total'], 1357.58);
  assert.equal(row.Currency, 'INR');
  assert.equal(row['Updated By'], 'admin@example.test');
  assert.deepEqual(JSON.parse(row['Additional Charges JSON']), [{ label: 'Delivery', amount: 150.5 }]);
  // Prefix from quotation settings.
  const s = await app.admin('/api/admin/docs/quotation-settings/publish', { method: 'POST', body: { value: { ...quotations.settingsDefaults(app.site), prefix: 'QT' } } });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal((await create(app)).quotationId, 'QT-2026-0001');
  assert.equal((await create(app, quote({ quotationDate: '2027-01-02', validityDate: '2027-01-02' }))).quotationId, 'QT-2027-0001');
  // List + filter + search.
  const list = await app.admin('/api/admin/quotations?q=asha&limit=2');
  assert.equal(list.status, 200);
  assert.equal(list.body.total, 4);
  assert.equal(list.body.quotations.length, 2);
  assert.equal(list.body.quotations[0].quotationId, 'QT-2027-0001', 'newest first');
  assert.equal((await app.admin('/api/admin/quotations?status=Sent')).body.total, 0);
  assert.equal((await app.admin('/api/admin/quotations?status=Paid')).status, 400);
  assert.equal((await app.admin('/api/admin/quotations/Q-2026-9999')).status, 404);
  // Validation errors come back as 400 with a plain message.
  const bad = await app.admin('/api/admin/quotations', { method: 'POST', body: { quotation: quote({ items: [{ productName: 'x', quantity: -1, unitPrice: 1 }] }) } });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /Line 1/);
});

test('updates use optimistic revisions and replace only this quotation’s item rows', async (t) => {
  const app = await testApp(t);
  const items = (n, name) => Array.from({ length: n }, (_, i) => ({ productId: '', productName: `${name} ${i + 1}`, quantity: i + 1, unitPrice: 10 }));
  const a = await create(app, quote({ items: items(3, 'A') }));
  const b = await create(app, quote({ items: items(2, 'B') }));
  const bRows = () => app.gas.table('Quotation_Items').filter((r) => r['Quotation ID'] === b.quotationId);
  const before = JSON.stringify(bRows());
  const upd = await app.admin(`/api/admin/quotations/${a.quotationId}`, { method: 'PUT', body: { quotation: { ...quote({ items: items(1, 'A-new') }), revision: 1 } } });
  assert.equal(upd.status, 200, JSON.stringify(upd.body));
  assert.equal(upd.body.revision, 2);
  assert.deepEqual(upd.body.items.map((i) => i.productName), ['A-new 1']);
  assert.equal(upd.body.subtotal, 10);
  const aRows = app.gas.table('Quotation_Items').filter((r) => r['Quotation ID'] === a.quotationId);
  assert.equal(aRows.length, 3, 'rows are never deleted');
  assert.deepEqual(aRows.map((r) => r['Item ID']), [`${a.quotationId}-1`, `${a.quotationId}-2`, `${a.quotationId}-3`]);
  assert.deepEqual(aRows.map((r) => r['Quantity Unit']), ['CTN', 'REMOVED', 'REMOVED']);
  assert.equal(aRows[1]['Product Name'], '');
  assert.equal(JSON.stringify(bRows()), before, 'other quotation untouched');
  // Stale revision.
  const stale = await app.admin(`/api/admin/quotations/${a.quotationId}`, { method: 'PUT', body: { quotation: { ...quote(), revision: 1 } } });
  assert.equal(stale.status, 409);
  assert.match(stale.body.error, /STALE|changed elsewhere/);
  assert.equal((await app.admin(`/api/admin/quotations/${a.quotationId}`, { method: 'PUT', body: { quotation: quote() } })).status, 400, 'revision required');
  // Growing again re-uses the deterministic rows.
  const grow = await app.admin(`/api/admin/quotations/${a.quotationId}`, { method: 'PUT', body: { quotation: { ...quote({ items: items(2, 'A2') }), revision: 2 } } });
  assert.equal(grow.status, 200);
  assert.equal(app.gas.table('Quotation_Items').filter((r) => r['Quotation ID'] === a.quotationId && r['Quantity Unit'] === 'CTN').length, 2);
  const got = await app.admin(`/api/admin/quotations/${a.quotationId}`);
  assert.deepEqual(got.body.items.map((i) => i.productName), ['A2 1', 'A2 2']);
});

test('status changes are validated and “Sent” marks a New/Contacted enquiry as Quotation Sent', async (t) => {
  const app = await testApp(t);
  addEnquiry(app, 'ENQ-new-1', 'New');
  addEnquiry(app, 'ENQ-closed-1', 'Closed');
  const q1 = await create(app, quote({ enquiryId: 'ENQ-new-1' }));
  const q2 = await create(app, quote({ enquiryId: 'ENQ-closed-1' }));
  const route = (id) => `/api/admin/quotations/${id}/status`;
  assert.equal((await app.admin(route(q1.quotationId), { method: 'POST', body: { status: 'Paid', revision: 1 } })).status, 400);
  assert.equal(app.gas.op('quotations.status', { quotationId: q1.quotationId, status: 'Paid', revision: 1 }).code, 'INVALID');
  assert.equal((await app.admin(route(q1.quotationId), { method: 'POST', body: { status: 'Sent', revision: 7 } })).status, 409);
  assert.equal(enquiryRow(app, 'ENQ-new-1')['Enquiry Status'], 'New');
  const sent = await app.admin(route(q1.quotationId), { method: 'POST', body: { status: 'Sent', revision: 1 } });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.deepEqual(sent.body, { quotationId: q1.quotationId, status: 'Sent', revision: 2, enquiryUpdated: true });
  const enq = enquiryRow(app, 'ENQ-new-1');
  assert.equal(enq['Enquiry Status'], 'Quotation Sent');
  assert.notEqual(enq['Last Updated'], '2026-01-01T00:00:00.000Z');
  assert.equal(enq['Customer Name'], 'Ravi Kumar', 'other cells untouched');
  const closed = await app.admin(route(q2.quotationId), { method: 'POST', body: { status: 'Sent', revision: 1 } });
  assert.equal(closed.body.enquiryUpdated, false);
  assert.equal(enquiryRow(app, 'ENQ-closed-1')['Enquiry Status'], 'Closed', 'only New/Contacted enquiries change');
  assert.equal((await app.admin(`/api/admin/quotations/${q1.quotationId}`)).body.status, 'Sent');
  // Saving with status Sent has the same side effect.
  addEnquiry(app, 'ENQ-contacted-1', 'Contacted');
  await create(app, quote({ enquiryId: 'ENQ-contacted-1', status: 'Sent' }));
  assert.equal(enquiryRow(app, 'ENQ-contacted-1')['Enquiry Status'], 'Quotation Sent');
});

test('customer text is stored formula-safe and returned unchanged', async (t) => {
  const app = await testApp(t);
  const evil = '=HYPERLINK("https://evil.test","x")';
  const saved = await create(app, quote({ customer: { ...quote().customer, name: evil, company: '+SUM(1)' }, notes: '-2+3', items: [{ productName: '@cmd', quantity: 1, unitPrice: 1 }] }));
  const row = app.gas.table('Quotations')[0];
  assert.equal(row.Notes, "'-2+3");
  assert.ok(!String(row['Customer Details']).startsWith('='));
  assert.equal(app.gas.table('Quotation_Items')[0]['Product Name'], "'@cmd");
  assert.equal(saved.customer.name, evil);
  assert.equal(saved.notes, '-2+3');
  assert.equal(saved.items[0].productName, '@cmd');
});

test('PDF route streams %PDF bytes with escaped content and stores a private Drive copy', async (t) => {
  const app = await testApp(t, { drive: true });
  const saved = await create(app, quote({ customer: { ...quote().customer, name: '<script>alert(1)</script>' }, taxes: [{ label: 'GST', ratePercent: 18 }] }));
  const r = await pdf(app, saved.quotationId);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  assert.equal(r.headers.get('content-disposition'), `attachment; filename="Quotation-${saved.quotationId}.pdf"`);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const buf = Buffer.from(await r.arrayBuffer());
  assert.equal(buf.subarray(0, 5).toString(), '%PDF-');
  const html = buf.toString('utf8');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;') && !html.includes('<script>'), 'every value is escaped');
  assert.ok(html.includes('1,179.99'), 'grand total in Indian format'); // 999.99 + 18 % (180.00)
  assert.equal(r.headers.get('x-saved-to-drive'), '1');
  const [file] = app.gas.drive.uploads();
  assert.equal(file.name, `Quotation-${saved.quotationId}.pdf`);
  assert.equal(file.data.subarray(0, 4).toString(), '%PDF');
  // Sheets may store a leading "'" text marker (formula safety) when an id starts with '-'.
  assert.equal(String(app.gas.table('Quotations')[0]['PDF File ID']).replace(/^'/, ''), file.id);
  assert.equal((await pdf(app, 'Q-2026-0999')).status, 404);
});

test('PDF embeds a PNG logo from quotation settings', async (t) => {
  const app = await testApp(t);
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
  await fs.mkdir(path.join(app.site, 'assets/images/uploads'), { recursive: true });
  await fs.writeFile(path.join(app.site, 'assets/images/uploads/logo-1.png'), png);
  const s = await app.admin('/api/admin/docs/quotation-settings/publish', { method: 'POST', body: { value: { ...quotations.settingsDefaults(app.site), logo: 'assets/images/uploads/logo-1.png' } } });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const saved = await create(app);
  const html = Buffer.from(await (await pdf(app, saved.quotationId)).arrayBuffer()).toString('utf8');
  assert.ok(html.includes(`src="data:image/png;base64,${png.toString('base64')}"`));
});

test('from-enquiry prefill uses private prices (never public) and the settings', async (t) => {
  const app = await testApp(t);
  addEnquiry(app, 'ENQ-prefill-1', 'New');
  // Pricing on, but the gel pen price is hidden from the website.
  const pub = await app.admin('/api/admin/docs/pricing/publish', { method: 'POST', body: { value: { enabled: true, publicVisible: true, showEstimate: true, currency: 'INR',
    items: { 'p-gel-pen': { pricePerCtn: 4321.75, moqCtn: 2, enabled: true, publicVisible: false } } } } });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  assert.ok(!(await fs.readFile(path.join(app.site, 'data/pricing.json'), 'utf8')).includes('4321'), 'hidden price is not public');
  await app.admin('/api/admin/docs/quotation-settings/publish', { method: 'POST', body: { value: { ...quotations.settingsDefaults(app.site), validityDays: 30, terms: 'Payment: 50 % advance.', taxes: [{ label: 'GST', ratePercent: 18 }] } } });
  const r = await app.admin('/api/admin/quotations/from-enquiry/ENQ-prefill-1', { method: 'POST' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const q = r.body.quotation;
  assert.equal(q.enquiryId, 'ENQ-prefill-1');
  assert.deepEqual(q.customer, { name: 'Ravi Kumar', company: 'Ravi Books', address: 'Nagpur, Maharashtra, 440001', phone: '9876500000', email: 'ravi@example.test', gstin: '' });
  assert.deepEqual(q.items, [
    { productId: 'p-gel-pen', productName: '0.5 mm Gel Pen', quantity: 12, unit: 'CTN', unitPrice: 4321.75 },
    { productId: 'p-stapler', productName: 'Stapler', quantity: 4, unit: 'CTN', unitPrice: 0 },
  ]);
  assert.deepEqual(r.body.missingPrices, ['Stapler']);
  assert.deepEqual(q.taxes, [], 'no tax is ever assumed');
  assert.equal(q.terms, 'Payment: 50 % advance.');
  assert.equal(q.company.name, 'Apex Stationery Imports');
  assert.equal((Date.parse(q.validityDate) - Date.parse(q.quotationDate)) / 86400000, 30);
  assert.equal(q.status, 'Draft');
  assert.equal(app.gas.table('Quotations').length, 0, 'prefill does not save');
  // The prefilled draft is directly saveable.
  assert.equal((await create(app, q)).grandTotal, 51861);
  assert.equal((await app.admin('/api/admin/quotations/from-enquiry/ENQ-missing', { method: 'POST' })).status, 404);
  assert.equal((await app.admin('/api/admin/quotations/from-enquiry/..%2Fx', { method: 'POST' })).status, 400);
});

test('quotation settings: defaults from site.json, strict validation, mirrored to Sheets', async (t) => {
  const app = await testApp(t);
  const doc = (await app.admin('/api/admin/docs/quotation-settings')).body;
  assert.deepEqual(doc.published, { company: { name: 'Apex Stationery Imports', address: 'Unit 12, Industrial Estate, Pune, Maharashtra 411001', phone: '+91 98765 43210', email: 'sales@example.com', gstin: '' },
    logo: '', validityDays: 15, currency: 'INR', taxes: [], terms: '', prefix: 'Q' });
  const save = (value) => app.admin('/api/admin/docs/quotation-settings/draft', { method: 'PUT', body: { value: { ...doc.published, ...value } } });
  for (const [value, msg] of [[{ prefix: 'q1' }, /prefix/], [{ validityDays: 0 }, /validity/], [{ taxes: [{ label: 'GST', ratePercent: -1 }] }, /rate/], [{ logo: '../../.env' }, /Logo/],
    [{ logo: 'javascript:alert(1)' }, /Logo/], [{ company: { ...doc.published.company, gstin: 'ABC' } }, /GSTIN/], [{ terms: 'x'.repeat(2001) }, /Terms/], [{ currency: 'USD' }, /INR/]]) {
    const r = await save(value);
    assert.equal(r.status, 400, JSON.stringify(value));
    assert.match(r.body.error, msg);
  }
  const ok = await app.admin('/api/admin/docs/quotation-settings/publish', { method: 'POST', body: { value: { ...doc.published, taxes: [{ label: 'IGST', ratePercent: 18 }, { label: 'CGST', ratePercent: 9 }], company: { ...doc.published.company, gstin: '27abcde1234f1z5' } } } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.published.company.gstin, '27ABCDE1234F1Z5');
  assert.equal(ok.body.sync.ok, true);
  const row = app.gas.table('Website_Settings').find((r) => r['Setting Key'] === 'quotation_settings');
  assert.equal(JSON.parse(row['Value JSON']).taxes.length, 2);
  await assert.rejects(fs.access(path.join(app.site, 'data/quotation-settings.json')), 'never written to the public site');
});

test('without Google Sheets the quotation API explains the print fallback', async (t) => {
  const app = await testApp(t, { gas: false });
  const r = await app.admin('/api/admin/quotations', { method: 'POST', body: { quotation: quote() } });
  assert.equal(r.status, 503);
  assert.match(r.body.error, /Print \/ Save as PDF/);
  assert.equal((await app.admin('/api/admin/quotations')).status, 503);
  assert.equal((await app.admin('/api/admin/docs/quotation-settings')).status, 200, 'settings still work locally');
});

test('quotation routes and Apps Script operations are admin-only', async (t) => {
  const app = await testApp(t);
  const saved = await create(app);
  assert.equal((await app.request('/api/admin/quotations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ quotation: quote() }) })).status, 403, 'CSRF required');
  assert.equal((await app.request(`/api/admin/quotations/${saved.quotationId}/status`, { method: 'POST', headers: { Origin: 'http://evil.test', 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
  for (const op of ['quotations.save', 'quotations.list', 'quotations.get', 'quotations.status', 'quotations.pdf', 'quotations.enquiry'])
    assert.equal(app.gas.op(op, { quotationId: saved.quotationId }, null).code, 'UNAUTHORIZED', op);
  const google = await testApp(t, { env: { DASHBOARD_AUTH: 'google', GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret', ADMIN_EMAILS: 'admin@example.test' } });
  for (const [method, route] of [['GET', '/api/admin/quotations'], ['POST', '/api/admin/quotations'], ['GET', '/api/admin/quotations/Q-2026-0001'], ['POST', '/api/admin/quotations/Q-2026-0001/pdf'],
    ['POST', '/api/admin/quotations/Q-2026-0001/status'], ['POST', '/api/admin/quotations/from-enquiry/ENQ-1'], ['GET', '/api/admin/docs/quotation-settings']])
    assert.equal((await google.request(route, { method })).status, 401, `${method} ${route}`);
});

test('R4: from-enquiry prefill finds custom "Address" and "GSTIN" fields by their label', async (t) => {
  const app = await testApp(t);
  addEnquiry(app, 'ENQ-custom-1', 'New');
  const c = app.gas.context, table = c.table_('Enquiries');
  const row = c.find_(table, 'Enquiry ID', 'ENQ-custom-1').n;
  const fields = { name: 'Ravi Kumar', company: 'Ravi Books', email: 'ravi@example.test', phone: '9876500000', city: 'Nagpur', state: 'Maharashtra', pincode: '440001',
    f_mail1234: 'other@example.test', f_addr1234: '12 Sitabuldi Main Road', f_gst12345: '27abcde1234f1z5' };
  const snapshot = { f_mail1234: { label: 'Alternate email address', type: 'email' }, f_addr1234: { label: 'Billing address', type: 'textarea' }, f_gst12345: { label: 'GSTIN', type: 'text' } };
  c.patch_(table, row, { 'Field Values JSON': JSON.stringify(fields), 'Field Snapshot JSON': JSON.stringify(snapshot) });
  const r = await app.admin('/api/admin/quotations/from-enquiry/ENQ-custom-1', { method: 'POST' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.quotation.customer.address, '12 Sitabuldi Main Road, Nagpur, Maharashtra, 440001');
  assert.equal(r.body.quotation.customer.gstin, '27ABCDE1234F1Z5');
  // Without a snapshot (older rows) the current form labels are used; core fields are never taken as the address.
  const d = quotations.draftFromEnquiry({ enquiryId: 'E1', fields: { ...fields, email: 'x@y.co' }, items: [] }, { company, terms: '', validityDays: 15 }, {}, [],
    [{ id: 'email', label: 'Email address' }, { id: 'f_addr1234', label: 'Delivery Address' }, { id: 'f_gst12345', label: 'GST No.' }]);
  assert.equal(d.quotation.customer.address, '12 Sitabuldi Main Road, Nagpur, Maharashtra, 440001');
  assert.equal(d.quotation.customer.gstin, '27ABCDE1234F1Z5');
});

test('R4: marking a quotation Sent follows the configured enquiry status list', async (t) => {
  const app = await testApp(t);
  const statuses = async (list) => { const r = await app.admin('/api/admin/docs/admin-settings/publish', { method: 'POST', body: { value: { enquiryStatuses: list } } }); assert.equal(r.status, 200, JSON.stringify(r.body)); };
  // "Contacted" renamed to "Called": a Called enquiry is still before "Quotation Sent", so it moves on.
  await statuses(['New', 'Called', 'Quotation Sent', 'Negotiation', 'Closed']);
  addEnquiry(app, 'ENQ-called-1', 'Called');
  addEnquiry(app, 'ENQ-nego-1', 'Negotiation');
  await create(app, quote({ enquiryId: 'ENQ-called-1', status: 'Sent' }));
  await create(app, quote({ enquiryId: 'ENQ-nego-1', status: 'Sent' }));
  assert.equal(enquiryRow(app, 'ENQ-called-1')['Enquiry Status'], 'Quotation Sent');
  assert.equal(enquiryRow(app, 'ENQ-nego-1')['Enquiry Status'], 'Negotiation', 'later stages are never moved back');
  // "Quotation Sent" renamed to "Quoted": the enquiry is left alone instead of getting a status that is not in the list.
  await statuses(['New', 'Called', 'Quoted', 'Closed']);
  addEnquiry(app, 'ENQ-new-2', 'New');
  const q = await create(app, quote({ enquiryId: 'ENQ-new-2' }));
  const sent = await app.admin(`/api/admin/quotations/${q.quotationId}/status`, { method: 'POST', body: { status: 'Sent', revision: 1 } });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(sent.body.enquiryUpdated, false);
  assert.equal(enquiryRow(app, 'ENQ-new-2')['Enquiry Status'], 'New');
  assert.equal(app.gas.op('quotations.status', { quotationId: q.quotationId, status: 'Draft', revision: 2, enquiryStatuses: 'New' }).code, 'INVALID');
});

test('R4: the products subtotal cap (1e13 paise) is checked by Node with a clear message, same as Apps Script', async (t) => {
  const app = await testApp(t);
  const lines = (n, unitPrice) => Array.from({ length: n }, (_, i) => ({ productId: '', productName: `Item ${i + 1}`, quantity: 1000000, unit: 'CTN', unitPrice }));
  const atCap = quote({ items: lines(10, 10000) }), over = quote({ items: lines(10, 10000.01) }), huge = quote({ items: lines(100, 10000000) });
  assert.equal(quotations.computeTotals(quotations.validateQuotation(atCap)).subtotal, 1e13);
  for (const q of [over, huge]) assert.throws(() => quotations.validateQuotation(q), (e) => e.status === 400 && /subtotal is too large/.test(e.message));
  // Apps Script agrees on both sides of the limit.
  assert.equal(app.gas.op('quotations.save', { quotation: over, prefix: 'Q' }).code, 'INVALID');
  const r = await app.admin('/api/admin/quotations', { method: 'POST', body: { quotation: over } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /subtotal is too large/);
  assert.equal((await app.admin('/api/admin/quotations', { method: 'POST', body: { quotation: atCap } })).status, 200);
});
