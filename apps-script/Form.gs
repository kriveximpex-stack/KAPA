/* Enquiry form configuration: mirrors the published form (Dashboard → Enquiry Form Settings) into Enquiry_Fields.
 * One row per stable Field ID. Fields missing from the published form are marked inactive – rows are never deleted,
 * so labels of historical enquiries stay readable. */
var OPERATIONS = OPERATIONS || {};
var FORM_FIELD_TYPES_ = ['text', 'number', 'email', 'phone', 'dropdown', 'checkbox', 'textarea', 'file'];
var FORM_RULES_ = ['', 'email', 'indian_mobile', 'international_phone', 'indian_pincode'];
var FORM_CORE_IDS_ = ['name', 'company', 'email', 'phone', 'pincode', 'city', 'state', 'message', 'attachments'];

function formLimit_(v) {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v !== 'number' || !isFinite(v) || Math.abs(v) > 1e12) throw new Error('INVALID');
  return v;
}
function formField_(f, seen) {
  if (!f || typeof f !== 'object' || typeof f.id !== 'string' || seen[f.id]) throw new Error('INVALID');
  if (FORM_CORE_IDS_.indexOf(f.id) < 0 && !/^f_[a-z0-9]{8}$/.test(f.id)) throw new Error('INVALID');
  if (FORM_FIELD_TYPES_.indexOf(f.type) < 0 || FORM_RULES_.indexOf(f.validation || '') < 0) throw new Error('INVALID');
  if (typeof f.required !== 'boolean' || typeof f.active !== 'boolean' || typeof f.order !== 'number' || f.order < 0 || f.order > 1000 || f.order % 1) throw new Error('INVALID');
  var options = f.options || [];
  if (Object.prototype.toString.call(options) !== '[object Array]' || options.length > 100) throw new Error('INVALID');
  options.forEach(function (o) { text_(o, 100, true); });
  seen[f.id] = true;
  return {
    'Field Name': text_(f.label, 80, true), 'Field Type': f.type, Mandatory: f.required, 'Validation Rule': f.validation || '',
    'Display Order': f.order, Active: f.active && !f.archived, 'Dropdown Options': f.type === 'dropdown' ? JSON.stringify(options) : '',
    'Placeholder Text': text_(f.placeholder, 120, false), 'Minimum Length': formLimit_(f.minLength), 'Maximum Length': formLimit_(f.maxLength),
    'Minimum Value': formLimit_(f.min), 'Maximum Value': formLimit_(f.max)
  };
}

OPERATIONS['form.sync'] = { admin: true, lock: true, maxBytes: 400000, run: function (p) {
  if (!p || typeof p.version !== 'number' || p.version < 1 || p.version % 1 || Object.prototype.toString.call(p.fields) !== '[object Array]' || p.fields.length > 60) throw new Error('INVALID');
  var seen = {}, records = p.fields.map(function (f) { return { id: f && f.id, record: formField_(f, seen) }; });
  var table = table_('Enquiry_Fields'), existing = {};
  rows_(table).forEach(function (r) { var id = String(value_(table, r.row, 'Field ID')); if (id) existing[id] = r; });
  records.forEach(function (x) {
    x.record.Version = p.version; x.record['Publication State'] = 'Published';
    upsert_(table, 'Field ID', x.id, x.record);
  });
  var deactivated = 0;
  Object.keys(existing).forEach(function (id) {
    if (seen[id]) return;
    patch_(table, existing[id].n, { Active: false, 'Publication State': 'Removed' });
    deactivated++;
  });
  SpreadsheetApp.flush();
  return { version: p.version, fields: records.length, deactivated: deactivated };
} };
