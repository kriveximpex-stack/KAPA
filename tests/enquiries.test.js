'use strict';
// Enquiry management (list/search/filter/sort/edit/export) and the dashboard overview, against the real gateway + real .gs code.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { testApp } = require('./support/harness');
const { csvCell, enquiriesCsv, validateAdminSettings } = require('../dashboard/features/enquiries');

const SNAP = { name: { label: 'Customer name', type: 'text' }, company: { label: 'Company name', type: 'text' }, email: { label: 'Email', type: 'email' }, phone: { label: 'Phone number', type: 'phone' }, city: { label: 'City', type: 'text' }, message: { label: 'Message', type: 'textarea' } };
function submission(fields, { snapshot = SNAP, items } = {}) {
  const snap = {};
  for (const id of Object.keys(fields)) snap[id] = snapshot[id] || { label: id, type: 'text' };
  return { submissionKey: randomUUID(), formVersion: 1, fields, fieldSnapshot: snap, attachmentCount: 0,
    items: items || [{ productId: 'p-gel-pen', productName: 'Gel pen', quantity: 2, unit: 'CTN', notes: '' }] };
}
/** Seeds enquiries through the real Apps Script submit, then back-dates them (Submission Date) for sort/date tests. */
function seed(app, list) {
  const ids = list.map(([fields, opts]) => {
    const r = app.gas.op('enquiries.submit', submission(fields, opts), null);
    assert.equal(r.ok, true, JSON.stringify(r));
    return r.data.enquiryId;
  });
  const sheet = app.gas.sheets.get('Enquiries');
  const col = sheet.rows[0].indexOf('Submission Date');
  list.forEach(([, opts], i) => { if (opts?.date) sheet.rows[i + 1][col] = opts.date; });
  return ids;
}
const sample = (app) => seed(app, [
  [{ name: 'Asha Rao', company: 'Zeta Traders', email: 'asha@example.test', city: 'Pune', message: 'Need 500 notebooks' }, { date: '2026-11-01T10:00:00.000Z' }],
  [{ name: 'Bilal Khan', company: 'Alpha Stationers', phone: '9876543210', city: 'Mumbai' }, { date: '2026-11-15T10:00:00.000Z', items: [{ productId: 'p-notebook', productName: 'A5 Notebook', quantity: 7, unit: 'CTN', notes: '' }] }],
  [{ name: 'Chitra Iyer', company: 'Mid Corp', email: 'chitra@example.test', city: 'Chennai' }, { date: '2026-12-01T10:00:00.000Z' }],
]);

test('list: search, status filter, date range, sort and pagination over seeded rows', async (t) => {
  const app = await testApp(t);
  const [a, b, c] = sample(app);
  let r = await app.admin('/api/admin/enquiries');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.enquiries.map((e) => e.enquiryId), [c, b, a]); // newest first
  assert.equal(r.body.total, 3);
  assert.deepEqual(r.body.statuses, ['New', 'Contacted', 'Quotation Sent', 'Negotiation', 'Converted', 'Closed']);
  assert.deepEqual(r.body.statusCounts, { New: 3 });
  const first = r.body.enquiries[1];
  assert.equal(first.revision, 1); assert.equal(first.formVersion, 1);
  assert.deepEqual(first.items, [{ productId: 'p-notebook', productName: 'A5 Notebook', quantity: 7, unit: 'CTN', notes: '' }]);
  assert.deepEqual(first.attachments, []);
  // Search is case-insensitive across fields and products.
  for (const [q, want] of [['ZETA', [a]], ['notebook', [b, a]], ['9876543210', [b]], ['chennai', [c]], [c.slice(4, 16), [c]], ['nobody', []]]) {
    r = await app.admin(`/api/admin/enquiries?q=${encodeURIComponent(q)}`);
    assert.deepEqual(r.body.enquiries.map((e) => e.enquiryId), want, q);
  }
  r = await app.admin('/api/admin/enquiries?sort=company&dir=asc');
  assert.deepEqual(r.body.enquiries.map((e) => e.fields.company), ['Alpha Stationers', 'Mid Corp', 'Zeta Traders']);
  r = await app.admin('/api/admin/enquiries?sort=name&dir=desc');
  assert.deepEqual(r.body.enquiries.map((e) => e.fields.name), ['Chitra Iyer', 'Bilal Khan', 'Asha Rao']);
  r = await app.admin('/api/admin/enquiries?sort=date&dir=asc');
  assert.deepEqual(r.body.enquiries.map((e) => e.enquiryId), [a, b, c]);
  r = await app.admin('/api/admin/enquiries?from=2026-11-10&to=2026-11-30');
  assert.deepEqual(r.body.enquiries.map((e) => e.enquiryId), [b]);
  r = await app.admin(`/api/admin/enquiries?from=${encodeURIComponent('2026-11-15T10:00:00.000Z')}`);
  assert.deepEqual(r.body.enquiries.map((e) => e.enquiryId), [c, b]);
  // Pagination
  r = await app.admin('/api/admin/enquiries?limit=2');
  assert.equal(r.body.enquiries.length, 2); assert.equal(r.body.nextOffset, 2);
  r = await app.admin('/api/admin/enquiries?limit=2&offset=2');
  assert.deepEqual(r.body.enquiries.map((e) => e.enquiryId), [a]); assert.equal(r.body.nextOffset, null);
  // Status filter + counts (counts ignore only the status filter)
  const upd = await app.admin(`/api/admin/enquiries/${b}`, { method: 'PATCH', body: { revision: 1, status: 'Contacted' } });
  assert.equal(upd.status, 200);
  r = await app.admin('/api/admin/enquiries?status=Contacted');
  assert.deepEqual(r.body.enquiries.map((e) => e.enquiryId), [b]);
  assert.deepEqual(r.body.statusCounts, { New: 2, Contacted: 1 });
  // Backward-compatible Apps Script contract
  const legacy = app.gas.op('enquiries.list', { offset: 0, limit: 25 });
  assert.equal(legacy.ok, true); assert.equal(legacy.data.enquiries.length, 3);
  // Bad parameters are rejected by the gateway and by Apps Script
  for (const qs of ['sort=price', 'dir=up', 'limit=101', 'offset=-1', 'from=yesterday', 'from=2026-12-01&to=2026-11-01', `q=${'x'.repeat(101)}`]) {
    assert.equal((await app.admin(`/api/admin/enquiries?${qs}`)).status, 400, qs);
  }
  assert.equal(app.gas.op('enquiries.list', { limit: 101 }).code, 'INVALID');
  assert.equal(app.gas.op('enquiries.list', { sort: 'price' }).code, 'INVALID');
  assert.equal(app.gas.op('enquiries.list', { from: 'not a date' }).code, 'INVALID');
});

test('pending (incomplete) submissions are hidden and attachments are joined', async (t) => {
  const app = await testApp(t);
  const [id] = sample(app);
  const sheet = app.gas.sheets.get('Enquiries');
  sheet.rows[2][sheet.rows[0].indexOf('Submission State')] = 'Pending';
  const att = app.gas.sheets.get('Attachments');
  const h = att.rows[0];
  const row = new Array(h.length).fill('');
  Object.assign(row, { [h.indexOf('Attachment ID')]: `${id}-abc123abc123`, [h.indexOf('Enquiry ID')]: id, [h.indexOf('File Name')]: "'=evil.pdf", [h.indexOf('Original File Name')]: '', [h.indexOf('File Type')]: 'application/pdf', [h.indexOf('File Size')]: 2048, [h.indexOf('Processing State')]: 'Complete', [h.indexOf('Google Drive File ID')]: 'secret-drive-id' });
  att.rows.push(row);
  const r = await app.admin('/api/admin/enquiries');
  assert.equal(r.body.total, 2);
  const e = r.body.enquiries.find((x) => x.enquiryId === id);
  assert.deepEqual(e.attachments, [{ attachmentId: `${id}-abc123abc123`, fileName: '=evil.pdf', fileType: 'application/pdf', fileSize: 2048, state: 'Complete', uploadedAt: '' }]);
  assert.doesNotMatch(JSON.stringify(r.body), /secret-drive-id/);
  const one = await app.admin(`/api/admin/enquiries/${id}`);
  assert.equal(one.status, 200); assert.equal(one.body.enquiry.attachments.length, 1);
  const hidden = app.gas.table('Enquiries')[1]['Enquiry ID'];
  assert.equal((await app.admin(`/api/admin/enquiries/${hidden}`)).status, 404);
  assert.equal((await app.admin('/api/admin/enquiries/bad%20id')).status, 400);
});

test('historical snapshot labels survive a form change', async (t) => {
  const app = await testApp(t);
  const doc = (await app.admin('/api/admin/docs/form')).body.published;
  doc.fields.push({ id: 'new', label: 'GST number', type: 'text', required: false, validation: '', order: 99, active: true, options: [], placeholder: '', help: '', minLength: null, maxLength: 20, min: null, max: null, core: false });
  let pub = (await app.admin('/api/admin/docs/form/publish', { method: 'POST', body: { value: doc } })).body.published;
  const gst = pub.fields.find((f) => f.label === 'GST number');
  const [id] = seed(app, [[{ name: 'Old Buyer', [gst.id]: '27AAAAA0000A1Z5' }, { snapshot: { ...SNAP, [gst.id]: { label: 'GST number', type: 'text' } } }]]);
  // Rename, then archive the field: the enquiry still shows the label it was submitted with.
  pub.fields.find((f) => f.id === gst.id).label = 'GSTIN';
  pub = (await app.admin('/api/admin/docs/form/publish', { method: 'POST', body: { value: pub } })).body.published;
  pub.fields = pub.fields.filter((f) => f.id !== gst.id);
  assert.equal((await app.admin('/api/admin/docs/form/publish', { method: 'POST', body: { value: pub } })).status, 200);
  const [e] = (await app.admin('/api/admin/enquiries')).body.enquiries;
  assert.equal(e.enquiryId, id);
  assert.equal(e.fieldSnapshot[gst.id].label, 'GST number');
  assert.equal(e.fields[gst.id], '27AAAAA0000A1Z5');
  // The archived field can still be edited, and the CSV keeps its historical label.
  const r = await app.admin(`/api/admin/enquiries/${id}`, { method: 'PATCH', body: { revision: 1, fields: { [gst.id]: '27BBBBB0000B1Z5' } } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const csv = (await app.admin('/api/admin/enquiries/export.csv')).body;
  assert.match(csv, /"GST number"/);
  assert.match(csv, /"27BBBBB0000B1Z5"/);
});

test('update: stale revision → 409, status validation, field formats, original values preserved', async (t) => {
  const app = await testApp(t);
  const [, id] = sample(app);
  const patch = (body) => app.admin(`/api/admin/enquiries/${id}`, { method: 'PATCH', body });
  let r = await patch({ revision: 1, fields: { email: 'Bilal@Example.test', company: '=HYPERLINK("x")' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.enquiry.revision, 2);
  assert.equal(r.body.enquiry.fields.email, 'bilal@example.test');
  assert.equal(r.body.enquiry.fields.company, '=HYPERLINK("x")');
  assert.equal(r.body.enquiry.fieldSnapshot.email.label, 'Email'); // core field added to the snapshot with a default label
  assert.deepEqual(r.body.enquiry.originalFields, { name: 'Bilal Khan', company: 'Alpha Stationers', phone: '9876543210', city: 'Mumbai' });
  let row = app.gas.table('Enquiries').find((x) => x['Enquiry ID'] === id);
  assert.equal(row['Company Name'], '\'=HYPERLINK("x")'); // formula-safe in Sheets
  assert.equal(row['Email'], 'bilal@example.test');
  assert.equal(row['Updated By'], 'admin@example.test');
  assert.equal(row.Revision, 2);
  const original = row['Original Field Values JSON'];
  // Stale revision
  r = await patch({ revision: 1, status: 'Closed' });
  assert.equal(r.status, 409); assert.match(r.body.error, /changed elsewhere/i);
  // Second edit never overwrites the original values; clearing an optional value removes it.
  r = await patch({ revision: 2, fields: { city: '' }, status: 'Negotiation' });
  assert.equal(r.status, 200);
  assert.equal(r.body.enquiry.fields.city, undefined); assert.equal(r.body.enquiry.status, 'Negotiation');
  row = app.gas.table('Enquiries').find((x) => x['Enquiry ID'] === id);
  assert.equal(row['Original Field Values JSON'], original); assert.equal(row.City, ''); assert.equal(row['Enquiry Status'], 'Negotiation');
  // Invalid input: gateway 400s
  for (const body of [{ revision: 3, status: 'Paid' }, { revision: 3, status: 'x'.repeat(41) }, { revision: 3, fields: { email: 'nope' } }, { revision: 3, fields: { phone: '12345' } },
    { revision: 3, fields: { pincode: '012345' } }, { revision: 3, fields: { name: '' } }, { revision: 3, fields: { company: 5 } }, { revision: 3, fields: { 'bad key': 'x' } },
    { revision: 3 }, { status: 'New' }, { revision: 3, fields: {} }]) {
    assert.equal((await patch(body)).status, 400, JSON.stringify(body));
  }
  // Apps Script independently rejects the same things.
  const op = (p) => app.gas.op('enquiries.update', { enquiryId: id, revision: 3, ...p });
  assert.equal(op({ status: 'Paid', statuses: ['New', 'Closed'] }).code, 'INVALID');
  assert.equal(op({ status: 'Closed' }).code, 'INVALID'); // no allowed list
  assert.equal(op({ fields: { email: 'nope' } }).code, 'INVALID');
  assert.equal(op({ fields: { f_zzzzzzzz: 'not in snapshot' } }).code, 'INVALID');
  assert.equal(op({ fields: { name: '' } }).code, 'INVALID');
  assert.equal(op({ revision: 2, status: 'Closed', statuses: ['New', 'Closed'] }).code, 'STALE');
  assert.equal(app.gas.op('enquiries.update', { enquiryId: 'ENQ-missing', revision: 1, status: 'New', statuses: ['New'] }).code, 'NOT_FOUND');
  assert.equal(app.gas.op('enquiries.update', { enquiryId: id, revision: 3, status: 'Closed', statuses: ['New', 'Closed'] }, null).code, 'UNAUTHORIZED');
  assert.equal(op({ status: 'Closed', statuses: ['New', 'Closed'] }).ok, true);
});

test('admin statuses: editable list with strict validation; renamed statuses apply to updates', async (t) => {
  const app = await testApp(t);
  const [id] = sample(app);
  const publish = (list) => app.admin('/api/admin/docs/admin-settings/publish', { method: 'POST', body: { value: { enquiryStatuses: list } } });
  for (const bad of [[], ['Contacted', 'New'], ['New', 'new'], ['New', ''], ['New', 'x'.repeat(41)], Array.from({ length: 21 }, (_, i) => (i ? `S${i}` : 'New')), ['New', 5]]) {
    assert.equal((await publish(bad)).status, 400, JSON.stringify(bad));
  }
  const ok = await publish(['New', ' In  progress ', 'Won', 'Lost']);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.published.enquiryStatuses, ['New', 'In progress', 'Won', 'Lost']);
  assert.equal(JSON.parse(app.gas.table('Website_Settings').find((r) => r['Setting Key'] === 'admin_settings')['Value JSON']).enquiryStatuses[1], 'In progress');
  assert.equal((await app.admin(`/api/admin/enquiries/${id}`, { method: 'PATCH', body: { revision: 1, status: 'Contacted' } })).status, 400);
  const r = await app.admin(`/api/admin/enquiries/${id}`, { method: 'PATCH', body: { revision: 1, status: 'Won' } });
  assert.equal(r.status, 200); assert.equal(r.body.enquiry.status, 'Won');
  // Private document: never written under site/
  const fs = require('node:fs');
  assert.equal(fs.existsSync(require('node:path').join(app.site, 'data', 'admin-settings.json')), false);
  assert.equal(validateAdminSettings({ enquiryStatuses: ['New'] }).enquiryStatuses.length, 1);
});

test('CSV export: formula safety, RFC 4180 quoting, dynamic columns, filters', async (t) => {
  const app = await testApp(t);
  seed(app, [
    [{ name: '=cmd|"/c calc"!A1', company: 'Quote "Co", Ltd', email: 'x@example.test', message: 'line1\nline2' }, { date: '2026-11-01T10:00:00.000Z', items: [{ productId: 'a', productName: 'Pen, blue', quantity: 3, unit: 'CTN', notes: '' }, { productId: 'b', productName: '@Book', quantity: 1, unit: 'CTN', notes: '' }] }],
    [{ name: 'Plain Buyer', f_abcdefgh: '+tab', phone: '+919876543210' }, { date: '2026-12-01T10:00:00.000Z', snapshot: { ...SNAP, f_abcdefgh: { label: 'GST number', type: 'text' } } }],
  ]);
  const res = await app.request('/api/admin/enquiries/export.csv');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/csv/);
  assert.match(res.headers.get('content-disposition'), /^attachment; filename="enquiries-\d{4}-\d{2}-\d{2}\.csv"$/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const buf = Buffer.from(await res.arrayBuffer());
  assert.deepEqual([...buf.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const csv = buf.toString('utf8').slice(1);
  const lines = csv.split('\r\n');
  assert.equal(lines[0], '"Enquiry ID","Submitted","Status","Customer name","Company name","Email","Phone number","Message","GST number","Products","Total CTN","Attachments","Form version","Last updated"');
  assert.match(csv, /"'=cmd\|""\/c calc""!A1"/);
  assert.match(csv, /"Quote ""Co"", Ltd"/);
  assert.match(csv, /"line1\nline2"/);
  assert.match(csv, /"Pen, blue x3 CTN; @Book x1 CTN"/);
  assert.match(csv, /"'\+tab"/);
  assert.match(csv, /"'\+919876543210"/);
  // Every cell is quoted
  assert.ok(lines.filter(Boolean).every((l) => l.startsWith('"') && l.endsWith('"')));
  // Filters apply to the export
  const filtered = (await app.admin('/api/admin/enquiries/export.csv?q=plain')).body;
  assert.equal(filtered.trim().split('\r\n').length, 2);
  assert.equal((await app.admin('/api/admin/enquiries/export.csv?sort=bad')).status, 400);
  // Unit checks of the helpers
  for (const v of ['=1', '+1', '-1', '@x', '\tx', '\rx', ' =1']) assert.ok(csvCell(v).startsWith(`"'`), v);
  assert.equal(csvCell('ok'), '"ok"'); assert.equal(csvCell(null), '""');
  const dup = enquiriesCsv([{ enquiryId: 'E1', fields: { f_aaaaaaaa: 'a', f_bbbbbbbb: 'b' }, fieldSnapshot: { f_aaaaaaaa: { label: 'Notes', type: 'text' }, f_bbbbbbbb: { label: 'Notes', type: 'text' } }, items: [], attachments: [{ fileName: 'a.pdf' }] }]);
  assert.match(dup, /"Notes \(f_aaaaaaaa\)","Notes \(f_bbbbbbbb\)"/);
  assert.match(dup, /"a\.pdf"/);
});

test('enquiry admin APIs and export require an administrator', async (t) => {
  const app = await testApp(t, { env: { DASHBOARD_AUTH: 'google', GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y', ADMIN_EMAILS: 'admin@example.test' } });
  for (const route of ['/api/admin/enquiries', '/api/admin/enquiries/export.csv', '/api/admin/enquiries/ENQ-1', '/api/admin/overview']) {
    assert.equal((await app.request(route)).status, 401, route);
  }
  assert.equal((await app.request('/api/admin/enquiries/ENQ-1', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{"revision":1,"status":"New"}' })).status, 401);
});

test('auth-off writes still need CSRF/Origin', async (t) => {
  const app = await testApp(t);
  const [id] = sample(app);
  const r = await app.request(`/api/admin/enquiries/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{"revision":1,"status":"Closed"}' });
  assert.equal(r.status, 403);
});

test('overview works with Sheets (stats + recent) and without Sheets (checklist only)', async (t) => {
  const app = await testApp(t);
  sample(app);
  let r = await app.admin('/api/admin/overview');
  assert.equal(r.status, 200);
  assert.equal(r.body.sheetsConfigured, true);
  assert.equal(r.body.stats.total, 3);
  assert.deepEqual(r.body.stats.byStatus, { New: 3 });
  assert.equal(r.body.stats.recent.length, 3);
  assert.equal(r.body.stats.recent[0].name, 'Chitra Iyer');
  assert.equal(r.body.form.version, 1); assert.equal(r.body.form.published, false);
  assert.equal(r.body.reels.count, 0); assert.equal(r.body.pricing.enabled, false);
  // last 7/30 days are counted from Submission Date
  const sheet = app.gas.sheets.get('Enquiries');
  const col = sheet.rows[0].indexOf('Submission Date');
  sheet.rows[1][col] = new Date().toISOString();
  sheet.rows[2][col] = new Date(Date.now() - 20 * 864e5).toISOString();
  sheet.rows[3][col] = '2020-01-01T00:00:00.000Z';
  r = await app.admin('/api/admin/overview');
  assert.equal(r.body.stats.last7Days, 1); assert.equal(r.body.stats.last30Days, 2);

  const offline = await testApp(t, { gas: false });
  r = await offline.admin('/api/admin/overview');
  assert.equal(r.status, 200);
  assert.equal(r.body.sheetsConfigured, false); assert.equal(r.body.stats, null); assert.equal(r.body.statsError, null);
  assert.equal(typeof r.body.theme.published, 'boolean');
  const list = await offline.admin('/api/admin/enquiries');
  assert.equal(list.status, 503); assert.equal(list.body.code, 'SHEETS_NOT_CONFIGURED'); assert.match(list.body.error, /Integrations/);
});

test('overview reports a friendly error when Apps Script fails', async (t) => {
  const app = await testApp(t, { sheets: { ready: true, call: async () => { throw Object.assign(new Error('The spreadsheet structure needs an upgrade.'), { status: 503 }); } } });
  const r = await app.admin('/api/admin/overview');
  assert.equal(r.status, 200); assert.equal(r.body.stats, null); assert.match(r.body.statsError, /upgrade/);
});
