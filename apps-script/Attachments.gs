/*
 * Private Google Drive attachments for customer enquiries (docs/attachments.md).
 *
 * The Node gateway relays each staged file in 4 MiB chunks. This script owns the Drive API
 * resumable-upload session (UrlFetchApp + ScriptApp.getOAuthToken()), so no Drive credential
 * ever leaves Google. Files are created privately (never shared) in the folder whose id is in the
 * Script Property DRIVE_FOLDER_ID; run setupDriveFolder() once to create it. Session URLs are kept
 * in Script Properties ('upload:<attachmentId>') and are never returned to the gateway; Drive file
 * ids never leave this script except as a value in the private Attachments sheet.
 */
var OPERATIONS = OPERATIONS || {};
var ATTACH_MAX_BYTES_ = 15728640;            // 15 MiB per file
var ATTACH_CHUNK_ = 4194304;                 // 4 MiB per relay call (multiple of 256 KiB)
var ATTACH_SESSION_MS_ = 6 * 24 * 3600 * 1000; // Drive keeps resumable sessions for about a week
var ATTACH_TYPES_ = { 'image/jpeg': /\.jpe?g$/i, 'image/png': /\.png$/i, 'application/pdf': /\.pdf$/i };
var ATTACH_ID_ = /^ENQ-[A-Za-z0-9-]{1,80}-[a-f0-9]{12}$/;
var ATTACH_ERRORS_ = { upload: 'The upload did not finish. The customer can press "Retry upload" or resend the file.', drive: 'Google Drive rejected the file.' };
var DRIVE_API_ = 'https://www.googleapis.com/drive/v3/files';
var DRIVE_UPLOAD_ = 'https://www.googleapis.com/upload/drive/v3/files';

OPERATIONS['attachments.status'] = { admin: false, lock: false, run: function () { return { driveConfigured: !!driveFolder_(true) }; } };
OPERATIONS['attachments.begin'] = { admin: false, lock: true, run: function (p) { return beginAttachment_(p); } };
OPERATIONS['attachments.chunk'] = { admin: false, lock: false, maxBytes: 6000000, run: function (p) { return chunkAttachment_(p); } };
OPERATIONS['attachments.complete'] = { admin: false, lock: true, run: function (p) { return completeAttachment_(p); } };
OPERATIONS['attachments.fail'] = { admin: false, lock: true, run: function (p) { return failAttachment_(p); } };
OPERATIONS['attachments.list'] = { admin: true, lock: false, run: function (p) { return listAttachments_(p); } };
OPERATIONS['attachments.read'] = { admin: true, lock: false, run: function (p) { return readAttachment_(p); } };

/** Run once by hand from the Apps Script editor. Creates the private folder (never overwrites an existing setting). */
function setupDriveFolder() {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('DRIVE_FOLDER_ID')) { Logger.log('DRIVE_FOLDER_ID is already set – nothing changed.'); return { created: false }; }
  var r = driveFetch_(DRIVE_API_ + '?supportsAllDrives=true&fields=id', { method: 'post', contentType: 'application/json; charset=UTF-8',
    payload: JSON.stringify({ name: 'Enquiry Attachments', mimeType: 'application/vnd.google-apps.folder', description: 'Private customer enquiry attachments. Do not share.' }) });
  if (r.getResponseCode() !== 200) throw new Error('Drive did not create the folder (HTTP ' + r.getResponseCode() + ').');
  props.setProperty('DRIVE_FOLDER_ID', JSON.parse(r.getContentText()).id);
  Logger.log('Created the private "Enquiry Attachments" folder and saved DRIVE_FOLDER_ID.');
  return { created: true };
}

function driveFolder_(optional) {
  var id = PropertiesService.getScriptProperties().getProperty('DRIVE_FOLDER_ID');
  if (!id && !optional) throw new Error('NOT_CONFIGURED');
  return id || '';
}
function driveFetch_(url, params) {
  params.headers = params.headers || {};
  params.headers.Authorization = 'Bearer ' + ScriptApp.getOAuthToken();
  params.muteHttpExceptions = true;
  params.followRedirects = false;
  return UrlFetchApp.fetch(url, params);
}
function header_(response, name) {
  var all = response.getHeaders(), want = name.toLowerCase();
  for (var k in all) if (Object.prototype.hasOwnProperty.call(all, k) && k.toLowerCase() === want) return String(all[k]);
  return '';
}
/** Next byte Drive expects, from a 308 "Range: bytes=0-N" header. */
function nextOffset_(response) {
  var m = /^bytes=0-(\d+)$/.exec(header_(response, 'Range'));
  return m ? Number(m[1]) + 1 : 0;
}
function sessionKey_(id) { return 'upload:' + id; }
function session_(id) {
  var raw = PropertiesService.getScriptProperties().getProperty(sessionKey_(id));
  var s = raw ? JSON.parse(raw) : null;
  if (s && s.expires < Date.now()) { PropertiesService.getScriptProperties().deleteProperty(sessionKey_(id)); return null; }
  return s;
}
function saveSession_(id, s) { PropertiesService.getScriptProperties().setProperty(sessionKey_(id), JSON.stringify(s)); }
function sweepSessions_() {
  var props = PropertiesService.getScriptProperties(), all = props.getProperties(), now = Date.now();
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('upload:') !== 0) return;
    try { if (JSON.parse(all[k]).expires < now) props.deleteProperty(k); } catch (e) { props.deleteProperty(k); }
  });
}
function attachmentId_(value) { if (typeof value !== 'string' || !ATTACH_ID_.test(value)) throw new Error('INVALID'); return value; }
function int_(value, min, max) { if (typeof value !== 'number' || value % 1 || value < min || value > max) throw new Error('INVALID'); return value; }

function validateBegin_(p) {
  if (!p || typeof p.enquiryId !== 'string' || !/^ENQ-[A-Za-z0-9-]{1,80}$/.test(p.enquiryId)) throw new Error('INVALID');
  if (typeof p.checksum !== 'string' || !/^[a-f0-9]{64}$/.test(p.checksum)) throw new Error('INVALID');
  if (attachmentId_(p.attachmentId) !== p.enquiryId + '-' + p.checksum.slice(0, 12)) throw new Error('INVALID');
  if (!Object.prototype.hasOwnProperty.call(ATTACH_TYPES_, p.mimeType)) throw new Error('INVALID');
  int_(p.size, 1, ATTACH_MAX_BYTES_);
  text_(p.originalName, 255, true);
  if (typeof p.fileName !== 'string' || !/^[A-Za-z0-9._-]{1,220}$/.test(p.fileName) || p.fileName.indexOf(p.enquiryId + '_') !== 0 || !ATTACH_TYPES_[p.mimeType].test(p.fileName)) throw new Error('INVALID');
  return p;
}

/** Creates (or resumes) the Drive upload for one attachment. Returns { state, offset, done }. */
function beginAttachment_(payload) {
  var p = validateBegin_(payload), folder = driveFolder_();
  var enquiries = table_('Enquiries'), table = table_('Attachments');
  // Orphan avoidance: Drive files are only created for an enquiry that is already saved.
  var enquiry = find_(enquiries, 'Enquiry ID', p.enquiryId);
  if (!enquiry || value_(enquiries, enquiry.row, 'Submission State') !== 'Complete') throw new Error('NOT_FOUND');
  var row = find_(table, 'Attachment ID', p.attachmentId);
  if (row && value_(table, row.row, 'Processing State') === 'Complete') return { state: 'Complete', offset: p.size, done: true };
  sweepSessions_();
  var s = session_(p.attachmentId), offset = 0, done = false;
  if (s && (s.total !== p.size || s.mime !== p.mimeType)) s = null;
  if (s && s.fileId) done = true;
  else if (s) {
    // Ask Drive how much of the file it already has.
    var q = UrlFetchApp.fetch(s.url, { method: 'put', payload: '', headers: { 'Content-Range': 'bytes */' + p.size }, muteHttpExceptions: true, followRedirects: false });
    var code = q.getResponseCode();
    if (code === 308) offset = nextOffset_(q);
    else if (code === 200 || code === 201) { s.fileId = JSON.parse(q.getContentText()).id; saveSession_(p.attachmentId, s); done = true; }
    else if (code === 404 || code === 410) s = null; // the session expired – start again below
    else throw new Error('BUSY'); // 429/5xx: keep the session; the gateway retries begin
  }
  if (!s) {
    // A previous session may have finished without being recorded: look the file up by its attachment id first.
    var query = "appProperties has { key='attachmentId' and value='" + p.attachmentId + "' } and trashed = false";
    var found = driveFetch_(DRIVE_API_ + '?q=' + encodeURIComponent(query) + '&fields=' + encodeURIComponent('files(id,size)') + '&supportsAllDrives=true&includeItemsFromAllDrives=true&pageSize=10', { method: 'get' });
    if (found.getResponseCode() !== 200) throw new Error('BUSY');
    var files = (JSON.parse(found.getContentText()).files || []).filter(function (f) { return Number(f.size) === p.size; });
    if (files.length) { s = { url: '', total: p.size, mime: p.mimeType, fileId: files[0].id, expires: Date.now() + ATTACH_SESSION_MS_ }; done = true; }
    else {
      var created = driveFetch_(DRIVE_UPLOAD_ + '?uploadType=resumable&supportsAllDrives=true&fields=id,size', {
        method: 'post', contentType: 'application/json; charset=UTF-8',
        headers: { 'X-Upload-Content-Type': p.mimeType, 'X-Upload-Content-Length': String(p.size) },
        payload: JSON.stringify({ name: p.fileName, mimeType: p.mimeType, parents: [folder], description: 'Private customer enquiry attachment',
          appProperties: { attachmentId: p.attachmentId, enquiryId: p.enquiryId } })
      });
      var location = header_(created, 'Location');
      if (created.getResponseCode() !== 200 || location.indexOf('https://www.googleapis.com/') !== 0) throw new Error('BUSY');
      s = { url: location, total: p.size, mime: p.mimeType, expires: Date.now() + ATTACH_SESSION_MS_ };
    }
    saveSession_(p.attachmentId, s);
  }
  upsert_(table, 'Attachment ID', p.attachmentId, { 'Enquiry ID': p.enquiryId, 'File Name': p.fileName, 'File Type': p.mimeType, 'File Size': p.size,
    Checksum: p.checksum, 'Processing State': 'Uploading', 'Original File Name': p.originalName, Error: '' });
  SpreadsheetApp.flush();
  return { state: 'Uploading', offset: done ? p.size : offset, done: done };
}

/** Sends one chunk (Content-Range) to the Drive session. Returns { offset, done }. */
function chunkAttachment_(p) {
  var id = attachmentId_(p && p.attachmentId), total = int_(p.total, 1, ATTACH_MAX_BYTES_), offset = int_(p.offset, 0, ATTACH_MAX_BYTES_ - 1);
  if (typeof p.data !== 'string' || !p.data || p.data.length > 5600000 || !/^[A-Za-z0-9+/]+=*$/.test(p.data)) throw new Error('INVALID');
  var bytes = Utilities.base64Decode(p.data), end = offset + bytes.length;
  if (!bytes.length || bytes.length > ATTACH_CHUNK_ || end > total || (end < total && bytes.length % 262144)) throw new Error('INVALID');
  var s = session_(id);
  if (!s || s.total !== total) throw new Error('NOT_FOUND');
  if (s.fileId) return { offset: total, done: true };
  var r = UrlFetchApp.fetch(s.url, { method: 'put', contentType: s.mime, payload: bytes, muteHttpExceptions: true, followRedirects: false,
    headers: { 'Content-Range': 'bytes ' + offset + '-' + (end - 1) + '/' + total } });
  var code = r.getResponseCode();
  if (code === 308) return { offset: nextOffset_(r), done: false };
  if (code === 200 || code === 201) {
    var file = JSON.parse(r.getContentText());
    if (!file.id || Number(file.size) !== total) throw new Error('INVALID');
    s.fileId = file.id; saveSession_(id, s);
    return { offset: total, done: true };
  }
  if (code === 404 || code === 410) { PropertiesService.getScriptProperties().deleteProperty(sessionKey_(id)); throw new Error('NOT_FOUND'); }
  throw new Error('BUSY');
}

/** Marks the attachment Complete and links it to its enquiry. Idempotent. */
function completeAttachment_(p) {
  var id = attachmentId_(p && p.attachmentId), table = table_('Attachments'), row = find_(table, 'Attachment ID', id);
  if (!row) throw new Error('NOT_FOUND');
  var enquiryId = value_(table, row.row, 'Enquiry ID');
  if (value_(table, row.row, 'Processing State') !== 'Complete') {
    var s = session_(id);
    if (!s || !s.fileId) throw new Error('NOT_FOUND');
    var meta = driveFetch_(DRIVE_API_ + '/' + encodeURIComponent(s.fileId) + '?fields=id,size&supportsAllDrives=true', { method: 'get' });
    if (meta.getResponseCode() !== 200 || Number(JSON.parse(meta.getContentText()).size) !== Number(value_(table, row.row, 'File Size'))) throw new Error('BUSY');
    patch_(table, row.n, { 'Google Drive File ID': s.fileId, 'Upload Date': new Date().toISOString(), 'Processing State': 'Complete', Error: '' });
    PropertiesService.getScriptProperties().deleteProperty(sessionKey_(id));
  }
  var enquiries = table_('Enquiries'), enquiry = find_(enquiries, 'Enquiry ID', enquiryId);
  if (enquiry) {
    var refs = [];
    try { refs = JSON.parse(value_(enquiries, enquiry.row, 'Attachment References') || '[]'); } catch (e) { refs = []; }
    if (!Array.isArray(refs)) refs = [];
    if (refs.indexOf(id) < 0) {
      refs.push(id);
      patch_(enquiries, enquiry.n, { 'Attachment References': JSON.stringify(refs), 'Attachment Count': refs.length, 'Last Updated': new Date().toISOString() });
    }
  }
  SpreadsheetApp.flush();
  return { state: 'Complete' };
}

function failAttachment_(p) {
  var id = attachmentId_(p && p.attachmentId), table = table_('Attachments'), row = find_(table, 'Attachment ID', id);
  if (!row) return { state: 'Unknown' };
  if (value_(table, row.row, 'Processing State') === 'Complete') return { state: 'Complete' };
  patch_(table, row.n, { 'Processing State': 'Failed', Error: ATTACH_ERRORS_[p.reason] || ATTACH_ERRORS_.upload });
  SpreadsheetApp.flush();
  return { state: 'Failed' };
}

/** Admin list, newest first, joined with the customer's name/company. Never returns Drive ids. */
function listAttachments_(p) {
  var offset = int_(p.offset || 0, 0, 1000000), limit = int_(p.limit || 50, 1, 100);
  var enquiryId = p.enquiryId ? text_(p.enquiryId, 100, false) : '', q = p.q ? text_(p.q, 100, false).toLowerCase() : '';
  var table = table_('Attachments'), enquiries = table_('Enquiries'), people = {};
  rows_(enquiries).forEach(function (r) {
    people[value_(enquiries, r.row, 'Enquiry ID')] = { name: unformula_(value_(enquiries, r.row, 'Customer Name')), company: unformula_(value_(enquiries, r.row, 'Company Name')) };
  });
  var items = rows_(table).reverse().map(function (r) {
    var get = function (h) { return unformula_(value_(table, r.row, h)); }, who = people[get('Enquiry ID')] || {};
    var uploaded = get('Upload Date');
    return { attachmentId: String(get('Attachment ID')), enquiryId: String(get('Enquiry ID')), customerName: String(who.name || ''), companyName: String(who.company || ''),
      fileName: String(unformula_(get('File Name'))), originalName: String(unformula_(get('Original File Name'))), type: String(get('File Type')),
      size: Number(get('File Size')) || 0, uploadDate: uploaded instanceof Date ? uploaded.toISOString() : String(uploaded || ''),
      state: String(get('Processing State') || ''), error: String(get('Error') || '') };
  }).filter(function (a) {
    if (!ATTACH_ID_.test(a.attachmentId) || (enquiryId && a.enquiryId !== enquiryId)) return false;
    return !q || [a.enquiryId, a.customerName, a.companyName, a.fileName, a.originalName].join(' ').toLowerCase().indexOf(q) >= 0;
  });
  return { items: items.slice(offset, offset + limit), total: items.length, nextOffset: offset + limit < items.length ? offset + limit : null };
}

/** Admin read of a byte range (<= 4 MiB) as base64. */
function readAttachment_(p) {
  var id = attachmentId_(p && p.attachmentId), offset = int_(p.offset || 0, 0, ATTACH_MAX_BYTES_), length = int_(p.length || ATTACH_CHUNK_, 1, ATTACH_CHUNK_);
  var table = table_('Attachments'), row = find_(table, 'Attachment ID', id);
  if (!row || value_(table, row.row, 'Processing State') !== 'Complete') throw new Error('NOT_FOUND');
  var size = Number(value_(table, row.row, 'File Size')), fileId = String(unformula_(value_(table, row.row, 'Google Drive File ID'))); // ids may start with '-'
  var info = { size: size, type: String(value_(table, row.row, 'File Type')), fileName: String(unformula_(value_(table, row.row, 'File Name'))), originalName: String(unformula_(value_(table, row.row, 'Original File Name'))) };
  if (!fileId || offset >= size) return { offset: offset, data: '', size: info.size, type: info.type, fileName: info.fileName, originalName: info.originalName };
  var end = Math.min(size, offset + length) - 1;
  var r = driveFetch_(DRIVE_API_ + '/' + encodeURIComponent(fileId) + '?alt=media&supportsAllDrives=true', { method: 'get', headers: { Range: 'bytes=' + offset + '-' + end } });
  var code = r.getResponseCode(), bytes;
  if (code === 206) bytes = r.getContent();
  else if (code === 200) bytes = r.getContent().slice(offset, end + 1); // Range ignored: trim
  else if (code === 404) throw new Error('NOT_FOUND');
  else throw new Error('BUSY');
  if (bytes.length !== end - offset + 1) throw new Error('BUSY');
  return { offset: offset, data: Utilities.base64Encode(bytes), size: info.size, type: info.type, fileName: info.fileName, originalName: info.originalName };
}
