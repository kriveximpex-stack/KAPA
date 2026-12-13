'use strict';
// Dynamic enquiry form (Dashboard → Enquiry Form Settings) + CTN quantities, end to end through the real gateway and .gs code.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');
const { createHmac, randomUUID } = require('node:crypto');
const { testApp, TEST_SECRET, ROOT } = require('./support/harness');
const { validateForm, defaultForm, project } = require('../dashboard/features/enquiry-form');
const { validateEnquiry } = require('../dashboard/lib/validation');

const token = (at = Date.now() - 3000) => { const data = Buffer.from(JSON.stringify({ at, id: randomUUID() })).toString('base64url'); return `${data}.${createHmac('sha256', TEST_SECRET).update(data).digest('base64url')}`; };
const PRODUCTS = [{ id: 'p-gel-pen', name: 'Pen' }, { id: 'p-notebook', name: 'Book' }];
const body = (fields = {}, extra = {}) => ({ submissionKey: randomUUID(), formVersion: 1, fields: { name: 'Asha Rao', email: 'asha@example.test', ...fields }, items: [{ productId: 'p-gel-pen', quantity: 5 }], ...extra });
const submit = (app, payload) => app.request('/api/public/enquiries', { method: 'POST', headers: { Origin: app.base, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...payload, token: token(), website: '' }) });
const docValue = async (app) => { const r = await app.admin('/api/admin/docs/form'); return r.body.hasDraft ? r.body.draft : r.body.published; };
const custom = (over = {}) => ({ id: '', label: 'GST number', type: 'text', required: false, validation: '', active: true, options: [], placeholder: '', help: '', ...over });

test('form document: core rules, server-chosen stable ids, archive on remove and version increments', async (t) => {
  const app = await testApp(t);
  const base = await docValue(app);
  assert.equal(base.version, 1);
  assert.deepEqual(base.fields.map((f) => f.id), ['name', 'company', 'email', 'phone', 'pincode', 'city', 'state', 'message', 'attachments']);
  // A new field gets a server id regardless of what the browser proposes.
  const draft = (await app.admin('/api/admin/docs/form/draft', { method: 'PUT', body: { value: { ...base, fields: [...base.fields, custom({ id: 'name2' })] } } })).body.draft;
  const added = draft.fields.find((f) => f.label === 'GST number');
  assert.match(added.id, /^f_[a-z0-9]{8}$/);
  // Re-saving keeps the id (stable).
  const again = (await app.admin('/api/admin/docs/form/draft', { method: 'PUT', body: { value: draft } })).body.draft;
  assert.equal(again.fields.find((f) => f.label === 'GST number').id, added.id);

  const bad = async (mutate, pattern) => {
    const v = structuredClone(base); mutate(v);
    const r = await app.admin('/api/admin/docs/form/draft', { method: 'PUT', body: { value: v } });
    assert.equal(r.status, 400, JSON.stringify(r.body)); if (pattern) assert.match(r.body.error, pattern);
  };
  await bad((v) => { v.fields = v.fields.filter((f) => f.id !== 'email'); }, /built-in/);
  await bad((v) => { v.fields.find((f) => f.id === 'name').active = false; }, /Your name/);
  await bad((v) => { v.fields.find((f) => f.id === 'name').required = false; }, /Your name/);
  await bad((v) => { v.fields.find((f) => f.id === 'email').type = 'number'; }, /built-in/);
  await bad((v) => { v.fields.find((f) => f.id === 'city').validation = 'indian_pincode'; });
  await bad((v) => { v.fields.push(custom({ type: 'file' })); }, /file/);
  await bad((v) => { v.fields.push(custom({ label: '' })); }, /label/);
  await bad((v) => { v.fields.push(custom({ label: 'x'.repeat(81) })); });
  await bad((v) => { v.fields.push(custom({ type: 'dropdown', options: [] })); }, /options/);
  await bad((v) => { v.fields.push(custom({ type: 'dropdown', options: Array.from({ length: 101 }, (_, i) => `o${i}`) })); });
  await bad((v) => { v.fields.push(custom({ maxLength: 5000 })); });
  await bad((v) => { v.fields.push(custom({ type: 'number', min: 10, max: 1 })); });
  await bad((v) => { v.fields.push(custom({ type: 'colour' })); }, /type/);
  await bad((v) => { v.fields.push(structuredClone(v.fields[1])); }, /once/);
  await bad((v) => { v.fields.find((f) => f.id === 'email').active = false; v.fields.find((f) => f.id === 'phone').active = false; }, /email or mobile/);

  // Publish → version 2; remove the published custom field → archived (kept, inactive), version 3.
  const pub = (await app.admin('/api/admin/docs/form/publish', { method: 'POST', body: {} })).body.published;
  assert.equal(pub.version, 2);
  const withoutCustom = { ...pub, fields: pub.fields.filter((f) => f.id !== added.id) };
  const pub3 = (await app.admin('/api/admin/docs/form/publish', { method: 'POST', body: { value: withoutCustom } })).body.published;
  assert.equal(pub3.version, 3);
  const archived = pub3.fields.find((f) => f.id === added.id);
  assert.equal(archived.archived, true); assert.equal(archived.active, false); assert.equal(archived.label, 'GST number');
  // A never-published field marked removed really disappears.
  const temp = (await app.admin('/api/admin/docs/form/draft', { method: 'PUT', body: { value: { ...pub3, fields: [...pub3.fields, custom({ label: 'Temp' })] } } })).body.draft;
  const tempField = temp.fields.find((f) => f.label === 'Temp');
  tempField.archived = true;
  const cleaned = (await app.admin('/api/admin/docs/form/draft', { method: 'PUT', body: { value: temp } })).body.draft;
  assert.equal(cleaned.fields.some((f) => f.label === 'Temp'), false);
  // Core fields can be deactivated.
  const off = structuredClone(pub3); off.fields.find((f) => f.id === 'company').active = false;
  assert.equal((await app.admin('/api/admin/docs/form/draft', { method: 'PUT', body: { value: off } })).status, 200);
});

test('publish writes the public projection to site/data/form.json and Enquiry_Fields rows', async (t) => {
  const app = await testApp(t);
  const v = await docValue(app);
  v.fields.find((f) => f.id === 'company').active = false;
  v.fields.push(custom({ label: 'Order size', type: 'dropdown', options: ['Small', '=Large'], required: true }));
  const r = await app.admin('/api/admin/docs/form/publish', { method: 'POST', body: { value: v } });
  assert.equal(r.status, 200); assert.equal(r.body.sync.ok, true, r.body.sync.message);
  const pub = JSON.parse(await fs.readFile(path.join(app.site, 'data/form.json'), 'utf8'));
  assert.equal(pub.version, 2);
  assert.equal(pub.fields.some((f) => f.id === 'company'), false, 'inactive fields are not public');
  assert.ok(pub.fields.every((f) => !('core' in f) && !('active' in f) && !('archived' in f) && !('order' in f)));
  const size = pub.fields.find((f) => f.label === 'Order size');
  assert.deepEqual(size.options, ['Small', '=Large']);
  const rows = app.gas.table('Enquiry_Fields');
  const company = rows.find((x) => x['Field ID'] === 'company');
  assert.equal(company.Active, false); assert.equal(company.Version, 2);
  const row = rows.find((x) => x['Field ID'] === size.id);
  assert.equal(row['Field Name'], 'Order size'); assert.equal(row['Field Type'], 'dropdown'); assert.equal(row.Mandatory, true);
  assert.equal(row['Dropdown Options'], '["Small","=Large"]'); assert.equal(row['Publication State'], 'Published');
  assert.equal(new Set(rows.map((x) => x['Field ID'])).size, rows.length, 'one row per field id');
  // Removing the field later marks the row inactive; it is never deleted.
  const next = r.body.published; next.fields = next.fields.filter((f) => f.id !== size.id);
  await app.admin('/api/admin/docs/form/publish', { method: 'POST', body: { value: next } });
  const after = app.gas.table('Enquiry_Fields').find((x) => x['Field ID'] === size.id);
  assert.equal(after.Active, false); assert.equal(app.gas.table('Enquiry_Fields').length, rows.length);
  // Public config exposes the published version and CTN unit.
  const config = await (await app.request('/api/public/config')).json();
  assert.equal(config.formVersion, 3); assert.equal(config.quantityUnit, 'CTN'); assert.equal(config.uploads.enabled, false);
  assert.equal(config.form.version, 3);
});

test('site fallback form matches the dashboard defaults so an unpublished site never breaks', async () => {
  const src = await fs.readFile(path.join(ROOT, 'site/assets/js/enquiry.js'), 'utf8');
  const ctx = vm.createContext({ window: {}, document: {}, console });
  vm.runInContext(src, ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.window.StationeryEnquiryForm.DEFAULT_FORM)), project(defaultForm()));
  // Client checks agree with the server on the shared rules.
  const check = ctx.window.StationeryEnquiryForm.check;
  for (const [field, value, ok] of [
    [{ label: 'P', type: 'phone', validation: 'indian_mobile' }, '+91 98765-43210', true], [{ label: 'P', type: 'phone', validation: 'indian_mobile' }, '58765 43210', false],
    [{ label: 'P', type: 'phone', validation: 'international_phone' }, '+14155550123', true], [{ label: 'P', type: 'phone', validation: 'international_phone' }, '4155550123', false],
    [{ label: 'PIN', type: 'text', validation: 'indian_pincode' }, ' 400 001', true], [{ label: 'PIN', type: 'text', validation: 'indian_pincode' }, '012345', false],
    [{ label: 'E', type: 'email', validation: 'email' }, 'a@b.co', true], [{ label: 'E', type: 'email', validation: 'email' }, 'a@b', false],
    [{ label: 'N', type: 'number', min: 1, max: 10 }, '11', false], [{ label: 'N', type: 'number' }, '1e3', false],
  ]) {
    assert.equal(!check(field, value).error, ok, `client ${value}`);
    let serverOk = true; try { require('../dashboard/lib/validation').checkField(field, value); } catch { serverOk = false; }
    assert.equal(serverOk, ok, `server ${value}`);
  }
});

test('submission validation follows the published form', () => {
  const form = validateForm({ ...defaultForm(), fields: [...defaultForm().fields,
    { id: 'f_qty00001', label: 'Boxes', type: 'number', required: true, min: 1, max: 50, active: true },
    { id: 'f_size0001', label: 'Size', type: 'dropdown', options: ['A4', 'A5'], active: true },
    { id: 'f_note0001', label: 'Reference', type: 'text', minLength: 3, maxLength: 10, active: true },
    { id: 'f_agree001', label: 'Agree', type: 'checkbox', required: true, active: true }] }, { fromPublic: true });
  form.version = 1;
  const ok = { f_qty00001: '5', f_agree001: true };
  const rejects = (fields, pattern, extra) => assert.throws(() => validateEnquiry(body({ ...ok, ...fields }, extra), PRODUCTS, form), (e) => e.status === 400 && (!pattern || pattern.test(e.message)));
  const good = validateEnquiry(body({ ...ok, phone: '098765 43210', pincode: '560 001', f_size0001: 'A5' }), PRODUCTS, form);
  assert.equal(good.fields.f_qty00001, 5); assert.equal(good.fields.phone, '09876543210'); assert.equal(good.fields.pincode, '560001');
  assert.deepEqual(good.fieldSnapshot.f_size0001, { label: 'Size', type: 'dropdown' });
  assert.equal(good.fieldSnapshot.company, undefined, 'only submitted fields are snapshotted');
  rejects({ name: '' }, /name/i);
  rejects({ email: 'bad@domain' }, /email/i);
  rejects({ phone: '12345' }, /mobile/i);
  rejects({ pincode: '01234' }, /PIN/);
  rejects({ email: '', phone: '' }, /email address or mobile/);
  rejects({ f_qty00001: '' }, /required/);
  rejects({ f_qty00001: '51' }, /at most 50/);
  rejects({ f_qty00001: 'ten' }, /number/);
  rejects({ f_note0001: 'ab' }, /at least 3/);
  rejects({ f_note0001: 'abcdefghijk' }, /at most 10/);
  rejects({ f_size0001: 'A3' }, /valid option/);
  rejects({ f_agree001: false }, /ticked/);
  rejects({ f_agree001: 'yes' });
  rejects({ f_unknown1: 'x' }, /unknown field/);
  rejects({ attachments: 'x' }, /unknown field/);
  rejects({}, /uploads are not available/, { attachments: ['up_1'] });
  assert.throws(() => validateEnquiry(body(ok, { formVersion: 2 }), PRODUCTS, form), (e) => e.status === 409 && e.code === 'FORM_OUTDATED');
  for (const quantity of [0, -1, 2.5, '3', 1000001]) rejects({}, /Quantities/, { items: [{ productId: 'p-gel-pen', quantity }] });
  // Inactive fields are rejected as unknown.
  const off = structuredClone(form); off.fields.find((f) => f.id === 'company').active = false;
  assert.throws(() => validateEnquiry(body({ ...ok, company: 'X' }), PRODUCTS, off), /unknown field/);
});

test('end to end: multi-product CTN enquiry through the gateway into Enquiries and Enquiry_Items', async (t) => {
  const app = await testApp(t);
  const payload = body({ company: '=CMD()', phone: '+91 98765 43210', pincode: '400001', city: 'Mumbai', state: 'Maharashtra', message: 'Need logo printing' },
    { items: [{ productId: 'p-gel-pen', quantity: 12 }, { productId: 'p-notebook', quantity: 1000000, productName: 'forged', price: 1 }] });
  const r = await submit(app, payload);
  assert.equal(r.status, 201, await r.clone().text());
  const { enquiryId } = await r.json();
  assert.equal((await submit(app, payload)).status, 200, 'retry with the same key is idempotent');
  const [row] = app.gas.table('Enquiries');
  assert.equal(row['Enquiry ID'], enquiryId);
  assert.equal(row['Company Name'], "'=CMD()", 'formula-safe');
  assert.equal(row['Phone Number'], "'+919876543210");
  assert.equal(row['PIN Code'], '400001'); assert.equal(row.State, 'Maharashtra'); assert.equal(row['Customer Message'], 'Need logo printing');
  assert.equal(row['Form Version'], 1); assert.equal(row['Submission State'], 'Complete');
  assert.equal(JSON.parse(row['Field Snapshot JSON']).pincode.label, 'PIN code');
  const items = app.gas.table('Enquiry_Items');
  assert.deepEqual(items.map((i) => [i['Product ID'], i.Quantity, i['Quantity Unit']]), [['p-gel-pen', 12, 'CTN'], ['p-notebook', 1000000, 'CTN']]);
  assert.equal(items[1]['Product Name'], require('../site/data/products.json').find((p) => p.id === 'p-notebook').name, 'canonical product name, never the client value');
  // Invalid data never reaches Sheets.
  for (const bad of [{ email: 'nope' }, { phone: '123' }, { pincode: '000000' }, { surprise: 'x' }]) assert.equal((await submit(app, body(bad))).status, 400);
  assert.equal(app.gas.table('Enquiries').length, 1);
});

test('stale form version returns 409; renamed field keeps the old enquiry snapshot label', async (t) => {
  const app = await testApp(t);
  const v = await docValue(app);
  v.fields.push(custom({ label: 'GST number', maxLength: 15 }));
  const pub = (await app.admin('/api/admin/docs/form/publish', { method: 'POST', body: { value: v } })).body.published;
  const gst = pub.fields.find((f) => f.label === 'GST number');
  const stale = await submit(app, body({ [gst.id]: '27AAAAA0000A1Z5' }, { formVersion: 1 }));
  assert.equal(stale.status, 409);
  const staleBody = await stale.json();
  assert.equal(staleBody.code, 'FORM_OUTDATED'); assert.equal(staleBody.formVersion, 2); assert.match(staleBody.error, /updated/);
  assert.equal((await submit(app, body({ [gst.id]: '27AAAAA0000A1Z5' }, { formVersion: 2 }))).status, 201);
  // Rename and republish: the old enquiry keeps the label it was sent with.
  pub.fields.find((f) => f.id === gst.id).label = 'GSTIN';
  const renamed = (await app.admin('/api/admin/docs/form/publish', { method: 'POST', body: { value: pub } })).body.published;
  assert.equal(renamed.fields.find((f) => f.id === gst.id).label, 'GSTIN');
  assert.equal(app.gas.table('Enquiry_Fields').find((x) => x['Field ID'] === gst.id)['Field Name'], 'GSTIN');
  const [row] = app.gas.table('Enquiries');
  assert.equal(JSON.parse(row['Field Snapshot JSON'])[gst.id].label, 'GST number');
  assert.equal(JSON.parse(row['Field Values JSON'])[gst.id], '27AAAAA0000A1Z5');
  const list = app.gas.op('enquiries.list', { offset: 0, limit: 25 });
  assert.equal(list.data.enquiries[0].fieldSnapshot[gst.id].label, 'GST number');
});

test('Apps Script independently rejects malformed dynamic payloads', async (t) => {
  const app = await testApp(t);
  const ok = () => ({ submissionKey: randomUUID(), formVersion: 2, fields: { name: 'A', f_abcdefgh: 'x' }, fieldSnapshot: { name: { label: 'Name', type: 'text' }, f_abcdefgh: { label: 'Extra', type: 'text' } }, attachmentCount: 0, items: [{ productId: 'p', productName: 'P', quantity: 1, unit: 'CTN', notes: '' }] });
  assert.equal(app.gas.op('enquiries.submit', ok(), null).ok, true);
  const bad = [
    (p) => { p.fields.f_zzzzzzzz = 'not in snapshot'; },
    (p) => { p.fields.name = ''; },
    (p) => { p.fields.f_abcdefgh = { nested: true }; },
    (p) => { p.fields.f_abcdefgh = 'x'.repeat(4001); },
    (p) => { p.fieldSnapshot.f_abcdefgh.label = 'x'.repeat(81); },
    (p) => { p.fieldSnapshot.f_abcdefgh.type = 'script'; },
    (p) => { p.fields.email = 'bad'; p.fieldSnapshot.email = { label: 'Email', type: 'email' }; },
    (p) => { p.fields.phone = '12345'; p.fieldSnapshot.phone = { label: 'Phone', type: 'phone' }; },
    (p) => { p.fields.pincode = '012345'; p.fieldSnapshot.pincode = { label: 'PIN', type: 'text' }; },
    (p) => { p.formVersion = '2'; },
    (p) => { p.items[0].quantity = 1.5; },
    (p) => { p.items[0].unit = 'pcs'; },
  ];
  for (const mutate of bad) { const p = ok(); mutate(p); assert.equal(app.gas.op('enquiries.submit', p, null).code, 'INVALID', mutate.toString()); }
  assert.equal(app.gas.table('Enquiries').length, 1);
  // form.sync is admin-only and validates its input.
  assert.equal(app.gas.op('form.sync', { version: 2, fields: [] }, null).code, 'UNAUTHORIZED');
  assert.equal(app.gas.op('form.sync', { version: 2, fields: [{ id: '../x', label: 'X', type: 'text', required: false, active: true, order: 0 }] }).code, 'INVALID');
});
