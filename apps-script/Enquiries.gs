var OPERATIONS = OPERATIONS || {};
OPERATIONS['enquiries.submit'] = { admin: false, lock: true, maxBytes: 200000, run: function (p) { return submitEnquiry_(p); } };
OPERATIONS['enquiries.list'] = { admin: true, lock: false, run: function (p) { return listEnquiries_(p); } };
OPERATIONS['enquiries.get'] = { admin: true, lock: false, run: function (p) { return getEnquiry_(p); } };
OPERATIONS['enquiries.update'] = { admin: true, lock: true, run: function (p, actor) { return updateEnquiry_(p, actor); } };
OPERATIONS['enquiries.stats'] = { admin: true, lock: false, run: function () { return enquiryStats_(); } };
// Core field ids map to fixed Enquiries columns; every other field lives only in Field Values JSON.
var ENQUIRY_CORE_COLUMNS_ = { name: 'Customer Name', company: 'Company Name', email: 'Email', phone: 'Phone Number', pincode: 'PIN Code', city: 'City', state: 'State', message: 'Customer Message' };
var ENQUIRY_FIELD_TYPES_ = ['text', 'number', 'email', 'phone', 'dropdown', 'checkbox', 'textarea', 'file'];
var ENQUIRY_FIELD_ID_ = /^(?:[a-z]{1,20}|f_[a-z0-9]{8})$/;
function validateSubmission_(p) {
  if (!p || typeof p !== 'object' || !/^[a-f0-9-]{36}$/i.test(p.submissionKey) || typeof p.formVersion !== 'number' || p.formVersion < 1 || p.formVersion % 1 || p.formVersion > 1e9) throw new Error('INVALID');
  var f = p.fields, snap = p.fieldSnapshot, isMap = function (o) { return !!o && typeof o === 'object' && Object.prototype.toString.call(o) === '[object Object]'; };
  if (!isMap(f) || !isMap(snap) || Object.keys(snap).length > 60) throw new Error('INVALID');
  Object.keys(snap).forEach(function (id) {
    var s = snap[id];
    if (!ENQUIRY_FIELD_ID_.test(id) || !isMap(s) || ENQUIRY_FIELD_TYPES_.indexOf(s.type) < 0) throw new Error('INVALID');
    text_(s.label, 80, true);
  });
  Object.keys(f).forEach(function (id) {
    var v = f[id];
    if (!Object.prototype.hasOwnProperty.call(snap, id) || snap[id].type === 'file') throw new Error('INVALID');
    if (typeof v === 'string') text_(v, 4000, false);
    else if (typeof v === 'number') { if (!isFinite(v) || Math.abs(v) > 1e12) throw new Error('INVALID'); }
    else if (typeof v !== 'boolean') throw new Error('INVALID');
    if (ENQUIRY_CORE_COLUMNS_[id] && typeof v !== 'string') throw new Error('INVALID');
  });
  if (typeof f.name !== 'string' || !f.name.trim()) throw new Error('INVALID');
  if (f.email && !/^[^\s@?&%#]+@[^\s@.?&%#]+(?:\.[^\s@.?&%#]+)+$/.test(f.email)) throw new Error('INVALID');
  if (f.phone && !/^(?:(?:\+91|91|0)?[6-9]\d{9}|\+\d{8,15})$/.test(f.phone)) throw new Error('INVALID');
  if (f.pincode && !/^[1-9][0-9]{5}$/.test(f.pincode)) throw new Error('INVALID');
  if (p.attachmentCount !== undefined && (typeof p.attachmentCount !== 'number' || p.attachmentCount < 0 || p.attachmentCount > 10 || p.attachmentCount % 1)) throw new Error('INVALID');
  if (!Array.isArray(p.items) || !p.items.length || p.items.length > 100) throw new Error('INVALID');
  var ids = {};
  p.items.forEach(function(item) {
    if (!item || !/^[A-Za-z0-9_-]{1,100}$/.test(item.productId) || ids[item.productId] || typeof item.productName !== 'string' || !item.productName || item.productName.length > 200 || !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 1000000 || item.unit !== 'CTN' || typeof item.notes !== 'string' || item.notes.length > 500) throw new Error('INVALID');
    ids[item.productId] = true;
  });
  return p;
}
function submitEnquiry_(payload) {
  var p = validateSubmission_(payload), enquiries = table_('Enquiries'), items = table_('Enquiry_Items');
  var hash = hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, JSON.stringify({ fields: p.fields, fieldSnapshot: p.fieldSnapshot, items: p.items, formVersion: p.formVersion, attachmentCount: p.attachmentCount || 0 }), Utilities.Charset.UTF_8));
  var existing = find_(enquiries, 'Submission Key', p.submissionKey);
  if (existing && value_(enquiries, existing.row, 'Payload Hash') !== hash) throw new Error('CONFLICT');
  if (existing && value_(enquiries, existing.row, 'Submission State') === 'Complete') return { enquiryId: value_(enquiries, existing.row, 'Enquiry ID'), duplicate: true };
  var id = existing ? value_(enquiries, existing.row, 'Enquiry ID') : 'ENQ-' + Utilities.getUuid();
  var now = new Date().toISOString(), row;
  if (existing) row = existing.n;
  else {
    var record = {
      'Enquiry ID': id, 'Submission Date': now, 'Enquiry Status': 'New', 'Attachment References': '[]', 'Attachment Count': p.attachmentCount || 0, 'Last Updated': now,
      'Field Values JSON': JSON.stringify(p.fields), 'Field Snapshot JSON': JSON.stringify(p.fieldSnapshot), 'Form Version': p.formVersion,
      'Submission Key': p.submissionKey, 'Payload Hash': hash, 'Submission State': 'Pending', Revision: 1
    };
    Object.keys(ENQUIRY_CORE_COLUMNS_).forEach(function (k) { record[ENQUIRY_CORE_COLUMNS_[k]] = typeof p.fields[k] === 'string' ? p.fields[k] : ''; });
    row = append_(enquiries, record);
  }
  SpreadsheetApp.flush();
  // Deterministic item IDs allow retries to resume after a partial write without deleting historical rows.
  p.items.forEach(function(item, i) {
    var itemId = id + '-' + (i + 1);
    if (!find_(items, 'Item ID', itemId)) append_(items, { 'Enquiry ID': id, 'Item ID': itemId, 'Product ID': item.productId, 'Product Name': item.productName, Quantity: item.quantity, 'Quantity Unit': 'CTN', 'Additional Notes': item.notes });
  });
  SpreadsheetApp.flush();
  patch_(enquiries, row, { 'Last Updated': now, 'Submission State': 'Complete' });
  SpreadsheetApp.flush();
  return { enquiryId: id, duplicate: !!existing };
}
/* ---------------- Admin: list / get / update / stats ----------------
 * One bulk read of Enquiries, Enquiry_Items and Attachments per request (small B2B volumes), never a lookup per row.
 * Only enquiries whose Submission State is Complete are visible. Every value is read back through unformula_. */
var ENQUIRY_ID_RE_ = /^[A-Za-z0-9_-]{1,120}$/;
var ENQUIRY_CORE_LABELS_ = { name: 'Customer name', company: 'Company name', email: 'Email', phone: 'Phone number', pincode: 'PIN code', city: 'City', state: 'State', message: 'Message' };
var ENQUIRY_SORTS_ = ['date', 'name', 'company', 'status'];
function enqInt_(v, min, max) { if (typeof v !== 'number' || v % 1 || v < min || v > max) throw new Error('INVALID'); return v; }
function enqStr_(v) { v = unformula_(v); return v === undefined || v === null ? '' : v instanceof Date ? v.toISOString() : String(v); }
function enqJSON_(v, fallback) {
  try { var o = JSON.parse(String(unformula_(v) || '')); return o && typeof o === 'object' && Object.prototype.toString.call(o) === '[object Object]' ? o : fallback; } catch (e) { return fallback; }
}
function enqDate_(v, endOfDay) {
  // '' | 'YYYY-MM-DD' (UTC day) | full ISO timestamp. Returns epoch ms or null.
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.length > 40) throw new Error('INVALID');
  var t = /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(v + (endOfDay ? 'T23:59:59.999Z' : 'T00:00:00.000Z')) : /^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})$/.test(v) ? Date.parse(v) : NaN;
  if (isNaN(t)) throw new Error('INVALID');
  return t;
}
/** Converts an Enquiries row to the admin record (fields fall back to the core columns for rows saved before dynamic forms). */
function enquiryRecord_(table, row) {
  var get = function (h) { return value_(table, row, h); };
  var fields = enqJSON_(get('Field Values JSON'), null), snapshot = enqJSON_(get('Field Snapshot JSON'), null);
  if (!fields) {
    fields = {};
    Object.keys(ENQUIRY_CORE_COLUMNS_).forEach(function (k) { var v = enqStr_(get(ENQUIRY_CORE_COLUMNS_[k])); if (v) fields[k] = v; });
  }
  if (!snapshot) { snapshot = {}; Object.keys(fields).forEach(function (k) { snapshot[k] = { label: ENQUIRY_CORE_LABELS_[k] || k, type: 'text' }; }); }
  return {
    enquiryId: enqStr_(get('Enquiry ID')), submittedAt: enqStr_(get('Submission Date')), lastUpdated: enqStr_(get('Last Updated')),
    status: enqStr_(get('Enquiry Status')) || 'New', revision: Number(get('Revision')) || 1, fields: fields, fieldSnapshot: snapshot,
    formVersion: Number(get('Form Version')) || 1, updatedBy: enqStr_(get('Updated By')), edited: !!enqStr_(get('Original Field Values JSON')),
    items: [], attachments: []
  };
}
/** Bulk-reads items and attachments and groups them by Enquiry ID (only for ids in `wanted`, when given). */
function enquiryChildren_(wanted) {
  var items = table_('Enquiry_Items'), files = table_('Attachments'), byItems = {}, byFiles = {};
  rows_(items).forEach(function (r) {
    var id = enqStr_(value_(items, r.row, 'Enquiry ID'));
    if (wanted && !wanted[id]) return;
    (byItems[id] = byItems[id] || []).push({ productId: enqStr_(value_(items, r.row, 'Product ID')), productName: enqStr_(value_(items, r.row, 'Product Name')),
      quantity: Number(value_(items, r.row, 'Quantity')) || 0, unit: enqStr_(value_(items, r.row, 'Quantity Unit')) || 'CTN', notes: enqStr_(value_(items, r.row, 'Additional Notes')) });
  });
  rows_(files).forEach(function (r) {
    var id = enqStr_(value_(files, r.row, 'Enquiry ID')), attachmentId = enqStr_(value_(files, r.row, 'Attachment ID'));
    if ((wanted && !wanted[id]) || !attachmentId) return;
    (byFiles[id] = byFiles[id] || []).push({ attachmentId: attachmentId, fileName: enqStr_(value_(files, r.row, 'Original File Name')) || enqStr_(value_(files, r.row, 'File Name')),
      fileType: enqStr_(value_(files, r.row, 'File Type')), fileSize: Number(value_(files, r.row, 'File Size')) || 0,
      state: enqStr_(value_(files, r.row, 'Processing State')), uploadedAt: enqStr_(value_(files, r.row, 'Upload Date')) });
  });
  return { items: byItems, attachments: byFiles };
}
function completeEnquiries_() {
  var table = table_('Enquiries');
  return rows_(table).filter(function (r) { return value_(table, r.row, 'Submission State') === 'Complete'; }).map(function (r) { return enquiryRecord_(table, r.row); });
}
function enquiryText_(e) {
  var f = e.fields, parts = [e.enquiryId, e.status];
  Object.keys(f).forEach(function (k) { parts.push(String(f[k])); });
  e.items.forEach(function (i) { parts.push(i.productName, i.productId); });
  return parts.join('\n').toLowerCase();
}
function listEnquiries_(p) {
  if (!p || typeof p !== 'object') throw new Error('INVALID');
  var exporting = p.export === true;
  var offset = enqInt_(p.offset === undefined ? 0 : p.offset, 0, 1000000), limit = enqInt_(p.limit === undefined ? 25 : p.limit, 1, exporting ? 5000 : 100);
  var q = text_(p.q, 100, false).trim().toLowerCase(), status = text_(p.status, 40, false).trim();
  var from = enqDate_(p.from, false), to = enqDate_(p.to, true);
  var sort = p.sort === undefined || p.sort === '' ? 'date' : p.sort, dir = p.dir === undefined || p.dir === '' ? (sort === 'date' ? 'desc' : 'asc') : p.dir;
  if (ENQUIRY_SORTS_.indexOf(sort) < 0 || (dir !== 'asc' && dir !== 'desc')) throw new Error('INVALID');
  var all = completeEnquiries_(), wanted = {};
  all.forEach(function (e) { wanted[e.enquiryId] = true; });
  var kids = enquiryChildren_(wanted);
  all.forEach(function (e) { e.items = kids.items[e.enquiryId] || []; e.attachments = kids.attachments[e.enquiryId] || []; });
  var counts = {};
  var matched = all.filter(function (e) {
    var t = Date.parse(e.submittedAt);
    if (from !== null && !(t >= from)) return false;
    if (to !== null && !(t <= to)) return false;
    if (q && enquiryText_(e).indexOf(q) < 0) return false;
    counts[e.status] = (counts[e.status] || 0) + 1; // counts ignore only the status filter
    return !status || e.status === status;
  });
  var key = function (e) { return sort === 'date' ? '' : String(sort === 'status' ? e.status : e.fields[sort] || '').toLowerCase(); };
  var sign = dir === 'asc' ? 1 : -1;
  matched.sort(function (a, b) {
    var ka = key(a), kb = key(b);
    if (ka !== kb) { if (!ka) return 1; if (!kb) return -1; return (ka < kb ? -1 : 1) * sign; } // blanks last
    var ta = Date.parse(a.submittedAt) || 0, tb = Date.parse(b.submittedAt) || 0;
    return sort === 'date' ? (ta - tb) * sign : tb - ta;
  });
  return { enquiries: matched.slice(offset, offset + limit), total: matched.length, nextOffset: offset + limit < matched.length ? offset + limit : null, statusCounts: counts };
}
function findEnquiry_(id) {
  if (typeof id !== 'string' || !ENQUIRY_ID_RE_.test(id)) throw new Error('INVALID');
  var table = table_('Enquiries'), found = find_(table, 'Enquiry ID', id);
  if (!found || value_(table, found.row, 'Submission State') !== 'Complete') throw new Error('NOT_FOUND');
  return { table: table, found: found };
}
function getEnquiry_(p) {
  var hit = findEnquiry_(p && p.enquiryId), e = enquiryRecord_(hit.table, hit.found.row), wanted = {};
  wanted[e.enquiryId] = true;
  var kids = enquiryChildren_(wanted);
  e.items = kids.items[e.enquiryId] || []; e.attachments = kids.attachments[e.enquiryId] || [];
  var original = enqJSON_(value_(hit.table, hit.found.row, 'Original Field Values JSON'), null);
  if (original) e.originalFields = original;
  return e;
}
/** Checks one edited value like a submission would. '' clears the value (except the customer name). */
function enquiryEditValue_(id, v, type) {
  if (typeof v === 'string') { v = text_(v, 4000, false).trim(); }
  else if (typeof v === 'number') { if (!isFinite(v) || Math.abs(v) > 1e12) throw new Error('INVALID'); }
  else if (typeof v !== 'boolean') throw new Error('INVALID');
  if (ENQUIRY_CORE_COLUMNS_[id] && typeof v !== 'string') throw new Error('INVALID');
  if (id === 'name' && !v) throw new Error('INVALID');
  if (typeof v === 'string' && v) {
    if ((id === 'email' || type === 'email') && !/^[^\s@?&%#]+@[^\s@.?&%#]+(?:\.[^\s@.?&%#]+)+$/.test(v)) throw new Error('INVALID');
    if (id === 'phone' && !/^(?:(?:\+91|91|0)?[6-9]\d{9}|\+\d{8,15})$/.test(v)) throw new Error('INVALID');
    if (id === 'pincode' && !/^[1-9][0-9]{5}$/.test(v)) throw new Error('INVALID');
  }
  return v;
}
function updateEnquiry_(p, actor) {
  if (!p || typeof p !== 'object') throw new Error('INVALID');
  var revision = enqInt_(p.revision, 1, 1000000000), hasStatus = p.status !== undefined, hasFields = p.fields !== undefined;
  if (!hasStatus && !hasFields) throw new Error('INVALID');
  var hit = findEnquiry_(p.enquiryId), table = hit.table, n = hit.found.n, current = enquiryRecord_(table, hit.found.row);
  var stored = Number(value_(table, hit.found.row, 'Revision')) || 1;
  if (revision !== stored) throw new Error('STALE');
  var patch = {}, now = new Date().toISOString();
  if (hasStatus) {
    var status = text_(p.status, 40, true).trim(), allowed = p.statuses;
    if (Object.prototype.toString.call(allowed) !== '[object Array]' || !allowed.length || allowed.length > 20) throw new Error('INVALID');
    allowed.forEach(function (s) { text_(s, 40, true); });
    if (status !== current.status && allowed.indexOf(status) < 0) throw new Error('INVALID');
    patch['Enquiry Status'] = status;
  }
  if (hasFields) {
    var edits = p.fields;
    if (!edits || Object.prototype.toString.call(edits) !== '[object Object]' || Object.keys(edits).length > 60) throw new Error('INVALID');
    var fields = JSON.parse(JSON.stringify(current.fields)), snapshot = JSON.parse(JSON.stringify(current.fieldSnapshot)), addedLabel = false;
    Object.keys(edits).forEach(function (id) {
      var inSnap = Object.prototype.hasOwnProperty.call(snapshot, id);
      if (!ENQUIRY_FIELD_ID_.test(id) || (!inSnap && !ENQUIRY_CORE_COLUMNS_[id]) || (inSnap && snapshot[id].type === 'file')) throw new Error('INVALID');
      var v = enquiryEditValue_(id, edits[id], inSnap ? snapshot[id].type : 'text');
      if (v === '') delete fields[id]; else fields[id] = v;
      if (!inSnap && v !== '') { snapshot[id] = { label: ENQUIRY_CORE_LABELS_[id], type: id === 'email' ? 'email' : id === 'phone' ? 'phone' : id === 'message' ? 'textarea' : 'text' }; addedLabel = true; }
      if (ENQUIRY_CORE_COLUMNS_[id]) patch[ENQUIRY_CORE_COLUMNS_[id]] = v;
    });
    // The values the customer originally sent are saved once, on the first edit, and never overwritten.
    if (!String(value_(table, hit.found.row, 'Original Field Values JSON') || '')) patch['Original Field Values JSON'] = JSON.stringify(current.fields);
    patch['Field Values JSON'] = JSON.stringify(fields);
    if (addedLabel) patch['Field Snapshot JSON'] = JSON.stringify(snapshot);
  }
  patch.Revision = stored + 1; patch['Last Updated'] = now; patch['Updated By'] = actor && actor.email ? String(actor.email) : '';
  patch_(table, n, patch);
  SpreadsheetApp.flush();
  return getEnquiry_({ enquiryId: current.enquiryId });
}
function enquiryStats_() {
  var all = completeEnquiries_(), now = Date.now(), byStatus = {}, last7 = 0, last30 = 0;
  all.forEach(function (e) {
    byStatus[e.status] = (byStatus[e.status] || 0) + 1;
    var age = now - (Date.parse(e.submittedAt) || 0);
    if (age <= 7 * 864e5) last7++;
    if (age <= 30 * 864e5) last30++;
  });
  all.sort(function (a, b) { return (Date.parse(b.submittedAt) || 0) - (Date.parse(a.submittedAt) || 0); });
  var recent = all.slice(0, 5), wanted = {};
  recent.forEach(function (e) { wanted[e.enquiryId] = true; });
  var kids = enquiryChildren_(wanted);
  return { total: all.length, byStatus: byStatus, last7Days: last7, last30Days: last30,
    recent: recent.map(function (e) {
      var items = kids.items[e.enquiryId] || [];
      return { enquiryId: e.enquiryId, submittedAt: e.submittedAt, status: e.status, name: String(e.fields.name || ''), company: String(e.fields.company || ''),
        products: items.length, cartons: items.reduce(function (s, i) { return s + i.quantity; }, 0) };
    }) };
}
