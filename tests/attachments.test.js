'use strict';
// Customer attachments → private Google Drive (through the real gateway, the real Attachments.gs and an in-memory Drive double).
// Real Google Drive is NOT exercised by these tests.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { createHmac, createHash, randomUUID, randomBytes } = require('node:crypto');
const { testApp, TEST_SECRET } = require('./support/harness');
const { driveName } = require('../dashboard/features/attachments');

const MiB = 1024 * 1024, MAX = 15 * MiB;
const token = (at = Date.now() - 3000) => { const data = Buffer.from(JSON.stringify({ at, id: randomUUID() })).toString('base64url'); return `${data}.${createHmac('sha256', TEST_SECRET).update(data).digest('base64url')}`; };
const file = {
  jpg: (n = 2000) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(n - 4)]),
  png: (n = 2000) => Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), randomBytes(n - 8)]),
  pdf: (n = 2000) => Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(n - 9)]),
};
const upload = (app, body, name, type, headers = {}) => app.request('/api/public/uploads', { method: 'POST', body,
  headers: { Origin: app.base, 'Content-Type': type, 'X-File-Name': encodeURIComponent(name), 'X-Upload-Token': token(), ...headers } });
const uploadOk = async (app, body, name, type) => { const r = await upload(app, body, name, type); const j = await r.json(); assert.equal(r.status, 201, JSON.stringify(j)); return j; };
const enquiry = (attachments, extra = {}) => ({ submissionKey: randomUUID(), formVersion: 1, fields: { name: 'Asha Rao', company: 'Rao Traders', email: 'asha@example.test' }, items: [{ productId: 'p-gel-pen', quantity: 5 }], attachments, ...extra });
const submit = async (app, payload) => {
  const r = await app.request('/api/public/enquiries', { method: 'POST', headers: { Origin: app.base, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...payload, token: token(), website: '' }) });
  return { status: r.status, body: await r.json() };
};
const chunkPuts = (drive) => drive.log.filter((l) => l.method === 'PUT' && /^bytes \d/.test(l.range || ''));

test('upload endpoint: only real JPG/PNG/PDF content, CORS headers, and disabled without a Drive folder', async (t) => {
  const off = await testApp(t);
  assert.deepEqual((await (await off.request('/api/public/config')).json()).uploads, { enabled: false });
  assert.equal((await upload(off, file.jpg(), 'a.jpg', 'image/jpeg')).status, 503);

  const app = await testApp(t, { drive: true });
  const config = await (await app.request('/api/public/config')).json();
  assert.equal(config.uploads.enabled, true); assert.equal(config.uploads.maxFiles, 5); assert.equal(config.uploads.maxBytes, MAX);
  const pre = await app.request('/api/public/uploads', { method: 'OPTIONS', headers: { Origin: app.base } });
  assert.match(pre.headers.get('access-control-allow-headers'), /X-File-Name/); assert.match(pre.headers.get('access-control-allow-headers'), /X-Upload-Token/);

  for (const [name, type, body] of [['photo.JPG', 'image/jpeg', file.jpg()], ['scan.jpeg', 'image/jpeg', file.jpg()], ['plan.png', 'image/png', file.png()], ['quote.pdf', 'application/pdf', file.pdf()]]) {
    const j = await uploadOk(app, body, name, type);
    assert.match(j.uploadId, /^up_[a-f0-9]{32}$/); assert.equal(j.size, body.length); assert.equal(j.checksum, createHash('sha256').update(body).digest('hex'));
    assert.equal(j.name, name);
  }
  const bad = [['logo.svg', 'image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 415], ['setup.exe', 'application/octet-stream', Buffer.from('MZ\x90\x00'), 415],
    ['fake.png', 'image/png', file.jpg(), 400], ['fake.jpg', 'image/jpeg', file.pdf(), 400], ['doc.pdf', 'image/jpeg', file.jpg(), 400], ['x.pdf', 'application/pdf', Buffer.from('<html>'), 400]];
  for (const [name, type, body, status] of bad) assert.equal((await upload(app, body, name, type)).status, status, name);
  assert.equal((await upload(app, file.jpg(), '../../etc/a.jpg', 'image/jpeg')).status, 201); // path parts are dropped
  assert.equal((await upload(app, file.jpg(), 'a.jpg', 'image/jpeg', { Origin: 'https://evil.test' })).status, 403);
  assert.equal((await upload(app, file.jpg(), 'a.jpg', 'image/jpeg', { 'X-Upload-Token': 'forged.token' })).status, 400);
  assert.equal((await upload(app, file.jpg(), 'a.jpg', 'image/jpeg', { 'X-Upload-Token': token(Date.now() - 31 * 60000) })).status, 400);
  // Staging lives in the private folder, never under site/.
  const staged = await fs.readdir(path.join(app.privateDir, 'upload-staging'));
  assert.equal(staged.length, 5);
  await assert.rejects(fs.access(path.join(app.site, 'upload-staging')));
});

test('exactly 15 MiB is accepted and 15 MiB + 1 byte is rejected while streaming', async (t) => {
  const app = await testApp(t, { drive: true });
  const ok = await uploadOk(app, file.pdf(MAX), 'big.pdf', 'application/pdf');
  assert.equal(ok.size, MAX);
  const r = await upload(app, file.pdf(MAX + 1), 'too-big.pdf', 'application/pdf');
  assert.equal(r.status, 413); assert.match((await r.json()).error, /15 MB/);
  // A body without Content-Length is capped too.
  const status = await new Promise((resolve, reject) => {
    const req = http.request(`http://127.0.0.1:${app.port}/api/public/uploads`, { method: 'POST', headers: { Origin: app.base, 'Content-Type': 'application/pdf', 'X-File-Name': 'stream.pdf', 'X-Upload-Token': token(), 'Transfer-Encoding': 'chunked' } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    const part = Buffer.alloc(MiB, 1); part.write('%PDF-');
    for (let i = 0; i < 15; i++) req.write(i ? Buffer.alloc(MiB, 1) : part);
    req.end(Buffer.alloc(10));
  });
  assert.equal(status, 413);
  assert.equal((await fs.readdir(path.join(app.privateDir, 'upload-staging'))).length, 1);
});

test('submission relays files to Drive in 4 MiB chunks, names them, records rows and links the enquiry', async (t) => {
  const app = await testApp(t, { drive: true });
  const { drive } = app.gas;
  const big = file.pdf(9 * MiB + 12345), photo = file.jpg(5000);
  const a = await uploadOk(app, big, 'Price list (Nov).pdf', 'application/pdf');
  const b = await uploadOk(app, photo, 'shelf photo.jpg', 'image/jpeg');
  const dupe = await uploadOk(app, photo, 'same photo again.jpg', 'image/jpeg'); // same content: stored once

  const payload = enquiry([a.uploadId, b.uploadId, dupe.uploadId]);
  const r = await submit(app, payload);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.attachments, [{ name: 'Price list (Nov).pdf', ok: true }, { name: 'shelf photo.jpg', ok: true }]);
  const enquiryId = r.body.enquiryId;

  assert.equal(chunkPuts(drive).length, 4); // 9 MiB → 3 chunks, photo → 1
  const uploads = drive.uploads();
  assert.equal(uploads.length, 2);
  const pdf = uploads.find((f) => f.mimeType === 'application/pdf');
  assert.ok(pdf.data.equals(big), 'reassembled bytes are identical');
  assert.match(pdf.name, new RegExp(`^${enquiryId}_\\d{8}T\\d{6}Z_Price_list_Nov\\.pdf$`));
  assert.equal(pdf.parents[0], app.gas.properties.DRIVE_FOLDER_ID);
  const pdfId = `${enquiryId}-${a.checksum.slice(0, 12)}`;
  assert.deepEqual(pdf.appProperties, { attachmentId: pdfId, enquiryId });

  const rows = app.gas.table('Attachments');
  assert.equal(rows.length, 2);
  const row = rows.find((x) => x['Attachment ID'] === pdfId);
  assert.equal(row['Processing State'], 'Complete'); assert.equal(row['Google Drive File ID'], pdf.id); assert.equal(row.Checksum, a.checksum);
  assert.equal(row['File Size'], big.length); assert.equal(row['Original File Name'], 'Price list (Nov).pdf'); assert.ok(row['Upload Date']);
  const enq = app.gas.table('Enquiries').find((x) => x['Enquiry ID'] === enquiryId);
  assert.deepEqual(JSON.parse(enq['Attachment References']).sort(), [pdfId, `${enquiryId}-${b.checksum.slice(0, 12)}`].sort());
  assert.equal(enq['Attachment Count'], 2);
  // Staged bytes stay until the 2-hour sweep (the browser may reuse the upload for another enquiry); no session remains in Script Properties.
  await fs.access(path.join(app.privateDir, 'upload-staging', a.uploadId, 'data'));
  assert.equal(Object.keys(app.gas.properties).filter((k) => k.startsWith('upload:')).length, 0);
  // Re-sending the same enquiry is a duplicate and does not upload again.
  const again = await submit(app, payload);
  assert.equal(again.status, 200); assert.equal(again.body.enquiryId, enquiryId);
  assert.deepEqual(again.body.attachments.map((x) => x.ok), [true, true]);
  assert.equal(drive.uploads().length, 2); assert.equal(chunkPuts(drive).length, 4);
  assert.equal(driveName('ENQ-1', 'Résumé..final?.PNG', new Date('2026-01-02T03:04:05.678Z')), 'ENQ-1_20260102T030405Z_Resume..final.png');
});

test('a failed chunk marks the file Failed; retrying the same submission resumes without duplicate files or rows', async (t) => {
  const app = await testApp(t, { drive: true });
  const { drive } = app.gas;
  const body = file.png(5 * MiB);
  const up = await uploadOk(app, body, 'catalogue.png', 'image/png');
  const payload = enquiry([up.uploadId]);
  drive.faults.failChunks = 99;
  let r = await submit(app, payload);
  assert.equal(r.status, 201); assert.deepEqual(r.body.attachments, [{ name: 'catalogue.png', ok: false }]);
  const id = `${r.body.enquiryId}-${up.checksum.slice(0, 12)}`;
  let row = app.gas.table('Attachments');
  assert.equal(row.length, 1); assert.equal(row[0]['Processing State'], 'Failed'); assert.match(row[0].Error, /did not finish/);
  assert.equal(drive.uploads().length, 0);
  await fs.access(path.join(app.privateDir, 'upload-staging', up.uploadId, 'data')); // kept for the retry

  // First chunk succeeds on retry, then a transient failure in the middle is retried within the same request.
  drive.faults.failChunks = 0;
  const realFetch = drive.globals.UrlFetchApp.fetch;
  let puts = 0;
  app.gas.context.UrlFetchApp.fetch = (url, params) => { if (params.method === 'put' && params.payload?.length && ++puts === 2) drive.faults.failChunks = 1; return realFetch(url, params); };
  r = await submit(app, payload);
  app.gas.context.UrlFetchApp.fetch = realFetch;
  assert.equal(r.status, 200); assert.equal(r.body.duplicate, true);
  assert.deepEqual(r.body.attachments, [{ name: 'catalogue.png', ok: true }]);
  assert.equal(drive.uploads().length, 1); assert.ok(drive.uploads()[0].data.equals(body));
  assert.equal(drive.log.filter((l) => l.method === 'POST' && l.url.startsWith('/upload/')).length, 1, 'one resumable session reused');
  row = app.gas.table('Attachments');
  assert.equal(row.length, 1); assert.equal(row[0]['Attachment ID'], id); assert.equal(row[0]['Processing State'], 'Complete'); assert.equal(row[0].Error, '');
  // A third retry skips the Complete file.
  const before = drive.log.length;
  r = await submit(app, payload);
  assert.deepEqual(r.body.attachments, [{ name: 'catalogue.png', ok: true }]);
  assert.equal(drive.log.length, before); assert.equal(app.gas.table('Attachments').length, 1);
  assert.equal(app.gas.op('attachments.fail', { attachmentId: id }, null).data.state, 'Complete'); // never downgrades Complete
});

test('Apps Script attachment operations validate input, require an enquiry and admin for reading', async (t) => {
  const app = await testApp(t, { drive: true });
  const { op } = app.gas;
  const checksum = 'a'.repeat(64);
  const begin = (over = {}) => op('attachments.begin', { enquiryId: 'ENQ-missing', attachmentId: `ENQ-missing-${checksum.slice(0, 12)}`, fileName: 'ENQ-missing_20260101T000000Z_a.pdf', originalName: 'a.pdf', mimeType: 'application/pdf', size: 10, checksum, ...over }, null);
  assert.equal(begin().code, 'NOT_FOUND'); // no Drive file for an enquiry that does not exist
  assert.equal(begin({ attachmentId: 'ENQ-missing-bbbbbbbbbbbb' }).code, 'INVALID');
  assert.equal(begin({ mimeType: 'image/svg+xml' }).code, 'INVALID');
  assert.equal(begin({ size: MAX + 1 }).code, 'INVALID');
  assert.equal(begin({ fileName: '../a.pdf' }).code, 'INVALID');
  assert.equal(op('attachments.chunk', { attachmentId: `ENQ-missing-${checksum.slice(0, 12)}`, offset: 0, total: 10, data: '!!' }, null).code, 'INVALID');
  assert.equal(op('attachments.chunk', { attachmentId: `ENQ-missing-${checksum.slice(0, 12)}`, offset: 0, total: 10, data: Buffer.alloc(10).toString('base64') }, null).code, 'NOT_FOUND');
  assert.equal(op('attachments.list', {}, null).code, 'UNAUTHORIZED');
  assert.equal(op('attachments.read', { attachmentId: `ENQ-missing-${checksum.slice(0, 12)}` }, { sub: 'x', email: 'stranger@example.test' }).code, 'UNAUTHORIZED');
  assert.equal(op('attachments.status', {}, null).data.driveConfigured, true);
  // Lost session after Drive already has the file: begin finds it by appProperties instead of creating a second file.
  const saved = await submit(app, enquiry([]));
  const body = file.pdf(1000), sum = createHash('sha256').update(body).digest('hex'), id = `${saved.body.enquiryId}-${sum.slice(0, 12)}`;
  const start = { enquiryId: saved.body.enquiryId, attachmentId: id, fileName: `${saved.body.enquiryId}_20260101T000000Z_a.pdf`, originalName: 'a.pdf', mimeType: 'application/pdf', size: body.length, checksum: sum };
  assert.deepEqual(op('attachments.begin', start, null).data, { state: 'Uploading', offset: 0, done: false });
  assert.equal(op('attachments.chunk', { attachmentId: id, offset: 0, total: body.length, data: body.toString('base64') }, null).data.done, true);
  delete app.gas.properties[`upload:${id}`];
  assert.equal(op('attachments.complete', { attachmentId: id }, null).code, 'NOT_FOUND');
  assert.deepEqual(op('attachments.begin', start, null).data, { state: 'Uploading', offset: body.length, done: true });
  assert.equal(op('attachments.complete', { attachmentId: id }, null).data.state, 'Complete');
  assert.equal(app.gas.drive.uploads().length, 1);
  assert.equal(app.gas.drive.log.filter((l) => l.method === 'POST' && l.url.startsWith('/upload/')).length, 1);
  assert.deepEqual(op('attachments.begin', start, null).data, { state: 'Complete', offset: body.length, done: true });
  // setupDriveFolder never overwrites an existing folder id.
  const before = app.gas.properties.DRIVE_FOLDER_ID;
  assert.equal(app.gas.context.setupDriveFolder().created, false);
  assert.equal(app.gas.properties.DRIVE_FOLDER_ID, before);
  delete app.gas.properties.DRIVE_FOLDER_ID;
  assert.equal(app.gas.context.setupDriveFolder().created, true);
  assert.ok(app.gas.drive.files.get(app.gas.properties.DRIVE_FOLDER_ID));
});

test('admin list and download: identical bytes, safe headers, no Drive ids, and unauthorized access refused', async (t) => {
  const app = await testApp(t, { drive: true });
  const pdfBody = file.pdf(6 * MiB), imgBody = file.png(3000);
  const a = await uploadOk(app, pdfBody, 'Order "list";.pdf', 'application/pdf');
  const b = await uploadOk(app, imgBody, 'स्टेशनरी.png', 'image/png');
  const r = await submit(app, enquiry([a.uploadId, b.uploadId]));
  const enquiryId = r.body.enquiryId;
  const other = await submit(app, enquiry([(await uploadOk(app, file.jpg(), 'other.jpg', 'image/jpeg')).uploadId], { fields: { name: 'Vikram', email: 'v@example.test' } }));

  let list = await app.admin('/api/admin/attachments');
  assert.equal(list.status, 200); assert.equal(list.body.total, 3); assert.equal(list.body.uploadsEnabled, true);
  const text = JSON.stringify(list.body);
  for (const f of app.gas.drive.files.keys()) assert.ok(!text.includes(f), 'Drive ids are never sent to the browser');
  const item = list.body.items.find((x) => x.originalName === 'Order "list";.pdf');
  assert.equal(item.customerName, 'Asha Rao'); assert.equal(item.companyName, 'Rao Traders'); assert.equal(item.state, 'Complete'); assert.equal(item.size, pdfBody.length);
  list = await app.admin(`/api/admin/attachments?enquiryId=${encodeURIComponent(enquiryId)}`);
  assert.equal(list.body.total, 2);
  list = await app.admin('/api/admin/attachments?q=vikram');
  assert.equal(list.body.total, 1); assert.equal(list.body.items[0].enquiryId, other.body.enquiryId);
  assert.equal((await app.admin('/api/admin/attachments?enquiryId=<script>')).status, 400);

  const download = await app.request(`/api/admin/attachments/${item.attachmentId}/content?download=1`);
  assert.equal(download.status, 200);
  assert.ok(Buffer.from(await download.arrayBuffer()).equals(pdfBody), 'downloaded bytes are identical');
  assert.equal(download.headers.get('content-type'), 'application/pdf');
  assert.equal(download.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(download.headers.get('cache-control'), 'no-store');
  assert.match(download.headers.get('content-security-policy'), /^sandbox; default-src 'none'/);
  assert.equal(download.headers.get('content-disposition'), `attachment; filename="Order _list__.pdf"; filename*=UTF-8''Order%20%22list%22%3B.pdf`);
  const inlinePdf = await app.request(`/api/admin/attachments/${item.attachmentId}/content`);
  assert.match(inlinePdf.headers.get('content-disposition'), /^inline;/);
  assert.doesNotMatch(inlinePdf.headers.get('content-security-policy'), /sandbox/);
  await inlinePdf.arrayBuffer();
  const img = (await app.admin(`/api/admin/attachments?enquiryId=${enquiryId}`)).body.items.find((x) => x.type === 'image/png');
  const inlineImg = await app.request(`/api/admin/attachments/${img.attachmentId}/content`);
  assert.ok(Buffer.from(await inlineImg.arrayBuffer()).equals(imgBody));
  assert.match(inlineImg.headers.get('content-security-policy'), /^sandbox/);
  assert.match(inlineImg.headers.get('content-disposition'), /filename="_+\.png"; filename\*=UTF-8''%E0%A4/);

  // Cross-site embedding, a non-loopback Host (sign-in off) and unknown ids are refused.
  assert.equal((await app.request(`/api/admin/attachments/${item.attachmentId}/content`, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await app.request('/api/admin/attachments', { headers: { 'Sec-Fetch-Site': 'same-site' } })).status, 403);
  const foreignHost = await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port: app.port, path: `/api/admin/attachments/${item.attachmentId}/content`, headers: { Host: 'attacker.example' } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject));
  assert.equal(foreignHost, 401);
  assert.equal((await app.request('/api/admin/attachments/ENQ-x-000000000000/content')).status, 404);
  assert.equal((await app.request('/api/admin/attachments/not-an-id/content')).status, 404);
  assert.equal((await app.admin('/api/admin/attachments', { method: 'POST', body: {} })).status, 405);

  // Google sign-in mode without a session: 401.
  const google = await testApp(t, { drive: true, env: { DASHBOARD_AUTH: 'google', GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y', ADMIN_EMAILS: 'admin@example.test' } });
  assert.equal((await google.request('/api/admin/attachments')).status, 401);
  assert.equal((await google.request(`/api/admin/attachments/${item.attachmentId}/content`)).status, 401);
});

test('submission rules: max 5 files, staged uploads expire, unknown ids rejected, uploads off rejects files', async (t) => {
  const app = await testApp(t, { drive: true, serverOptions: { attachments: { ttlMs: 400 } } });
  const ids = [];
  for (let i = 0; i < 6; i++) ids.push((await uploadOk(app, file.jpg(), `p${i}.jpg`, 'image/jpeg')).uploadId);
  let r = await submit(app, enquiry(ids));
  assert.equal(r.status, 400); assert.match(r.body.error, /up to 5/);
  r = await submit(app, enquiry(['up_' + 'f'.repeat(32)]));
  assert.equal(r.status, 400); assert.match(r.body.error, /expired or is missing/);
  await new Promise((resolve) => setTimeout(resolve, 500));
  r = await submit(app, enquiry([ids[0]]));
  assert.equal(r.status, 400); assert.match(r.body.error, /expired/);
  assert.equal(app.gas.table('Enquiries').length, 0, 'nothing saved when a file is invalid');
  await require('../dashboard/features/attachments').sweep({ privateDir: app.privateDir, options: { attachments: { ttlMs: 400 } } });
  assert.equal((await fs.readdir(path.join(app.privateDir, 'upload-staging'))).length, 0, 'expired staging is swept');

  const off = await testApp(t);
  r = await submit(off, enquiry(['up_' + 'f'.repeat(32)]));
  assert.equal(r.status, 400); assert.match(r.body.error, /not available/);
});

test('uploads are rate limited per address and by a global hourly byte budget', async (t) => {
  const app = await testApp(t, { drive: true, serverOptions: { attachments: { perIp: 3 } } });
  for (let i = 0; i < 3; i++) await uploadOk(app, file.jpg(), `p${i}.jpg`, 'image/jpeg');
  const limited = await upload(app, file.jpg(), 'p4.jpg', 'image/jpeg');
  assert.equal(limited.status, 429);
  const budget = await testApp(t, { drive: true, serverOptions: { attachments: { hourlyBytes: 5000 } } });
  await uploadOk(budget, file.jpg(3000), 'a.jpg', 'image/jpeg');
  assert.equal((await upload(budget, file.jpg(3000), 'b.jpg', 'image/jpeg')).status, 429);
});

test('R2: an upload already sent with one enquiry is attached again to a later enquiry (browser reuse / file removed and resent)', async (t) => {
  const app = await testApp(t, { drive: true });
  const { drive } = app.gas;
  const body = file.pdf(5000), photo = file.jpg(3000);
  const up = await uploadOk(app, body, 'list.pdf', 'application/pdf');
  const pic = await uploadOk(app, photo, 'shelf.jpg', 'image/jpeg');
  const first = await submit(app, enquiry([up.uploadId, pic.uploadId]));
  assert.equal(first.status, 201); assert.deepEqual(first.body.attachments.map((x) => x.ok), [true, true]);
  // Same visit, a second enquiry: uploads.js reuses the earlier upload id for the same file (and a customer who removed
  // a file and resent gets a new submission key, so a new enquiry, with the remaining ids).
  const payload = enquiry([up.uploadId]);
  const second = await submit(app, payload);
  assert.equal(second.status, 201, JSON.stringify(second.body));
  assert.notEqual(second.body.enquiryId, first.body.enquiryId);
  assert.deepEqual(second.body.attachments, [{ name: 'list.pdf', ok: true }]);
  const id2 = `${second.body.enquiryId}-${up.checksum.slice(0, 12)}`;
  const enq2 = app.gas.table('Enquiries').find((x) => x['Enquiry ID'] === second.body.enquiryId);
  assert.deepEqual(JSON.parse(enq2['Attachment References']), [id2]); assert.equal(enq2['Attachment Count'], 1);
  assert.equal(app.gas.table('Attachments').find((x) => x['Attachment ID'] === id2)['Processing State'], 'Complete');
  const copies = drive.uploads().filter((f) => f.data.equals(body));
  assert.equal(copies.length, 2); assert.deepEqual(copies.map((f) => f.appProperties.enquiryId).sort(), [first.body.enquiryId, second.body.enquiryId].sort());
  // Retrying either enquiry is still a no-op for Drive.
  const before = drive.uploads().length;
  assert.deepEqual((await submit(app, payload)).body.attachments, [{ name: 'list.pdf', ok: true }]);
  assert.equal(drive.uploads().length, before);
});

test('R2: a temporary Drive error on the resume status query keeps the session (no restart, no second Drive file)', async (t) => {
  const app = await testApp(t, { drive: true });
  const { drive } = app.gas;
  const body = file.png(9 * MiB);
  const up = await uploadOk(app, body, 'catalogue.png', 'image/png');
  const payload = enquiry([up.uploadId]);
  // First chunk reaches Drive, then every later chunk fails: the attachment is Failed with a half-finished session.
  const realFetch = drive.globals.UrlFetchApp.fetch;
  let puts = 0;
  app.gas.context.UrlFetchApp.fetch = (url, params) => { const res = realFetch(url, params); if (params.method === 'put' && params.payload?.length && ++puts === 1) drive.faults.failChunks = 99; return res; };
  let r = await submit(app, payload);
  app.gas.context.UrlFetchApp.fetch = realFetch;
  assert.deepEqual(r.body.attachments, [{ name: 'catalogue.png', ok: false }]);
  assert.equal(drive.sessions.size, 1); assert.equal([...drive.sessions.values()][0].chunks.length, 1, 'first 4 MiB reached Drive');
  // Retry: Drive answers the status query with 503 once (real Drive can). That is not "session expired".
  drive.faults.failChunks = 0; drive.faults.failStatus = 1;
  r = await submit(app, payload);
  assert.deepEqual(r.body.attachments, [{ name: 'catalogue.png', ok: true }]);
  assert.equal(drive.faults.failStatus, 0, 'the status fault was hit');
  assert.equal(drive.log.filter((l) => l.method === 'POST' && l.url.startsWith('/upload/')).length, 1, 'the resumable session was kept');
  assert.equal(drive.uploads().length, 1); assert.ok(drive.uploads()[0].data.equals(body));
  assert.equal(chunkPuts(drive).filter((l) => /^bytes 0-/.test(l.range)).length, 1, 'the first 4 MiB were not sent again');
});
