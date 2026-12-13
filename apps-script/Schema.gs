/* Additive schema initialization. Run setupSheets manually once before deployment. */
var SCHEMA_VERSION = 2;
var SCHEMA = {
  Enquiries: ['Enquiry ID','Submission Date','Customer Name','Company Name','Email','Phone Number','PIN Code','City','State','Customer Message','Enquiry Status','Attachment References','Last Updated','Field Values JSON','Field Snapshot JSON','Form Version','Submission Key','Payload Hash','Submission State','Revision','Original Field Values JSON','Updated By','Attachment Count'],
  Enquiry_Fields: ['Field ID','Field Name','Field Type','Mandatory','Validation Rule','Display Order','Active','Dropdown Options','Placeholder Text','Minimum Length','Maximum Length','Minimum Value','Maximum Value','Version','Publication State'],
  Enquiry_Items: ['Enquiry ID','Item ID','Product ID','Product Name','Quantity','Quantity Unit','Additional Notes'],
  Attachments: ['Attachment ID','Enquiry ID','File Name','File Type','File Size','Google Drive File ID','Upload Date','Checksum','Processing State','Original File Name','Error'],
  Website_Settings: ['Setting Key','Value JSON','Version','Publication State','Last Updated','Updated By'],
  Instagram_Reels: ['Reel ID','Instagram Reel URL','Custom Thumbnail Reference','Caption','Display Order','Active','Version','Publication State','Last Updated'],
  Product_Pricing: ['Product ID','Product Name','Price per CTN','Minimum Order Quantity','Pricing Enabled','Publicly Visible','Currency','Last Updated'],
  Quotations: ['Quotation ID','Enquiry ID','Customer Details','Company Details','Quotation Date','Subtotal','Tax','Tax Configuration JSON','Additional Charges','Grand Total','Quotation Status','Validity Date','Currency','Revision','PDF File ID','Additional Charges JSON','Notes','Last Updated','Updated By','Terms'],
  Quotation_Items: ['Quotation ID','Item ID','Product ID','Product Name','Quantity','Unit Price','Line Total','Quantity Unit','Line Order']
};
var FIELD_SNAPSHOT = { name: { label: 'Customer name', type: 'text' }, company: { label: 'Company name', type: 'text' }, email: { label: 'Email', type: 'email' }, phone: { label: 'Phone number', type: 'phone' }, city: { label: 'City', type: 'text' }, message: { label: 'Message', type: 'textarea' } };

function book_() {
  var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (!id) throw new Error('CONFIGURATION');
  return SpreadsheetApp.openById(id);
}
function normalizeHeader_(s) { return String(s).toLowerCase().replace(/[^a-z0-9]/g, ''); }
function sheetName_(name) {
  var mappings = JSON.parse(PropertiesService.getScriptProperties().getProperty('SHEET_MAP_JSON') || '{}');
  return mappings[name] || name;
}
function headerMap_(sheet) {
  var headers = sheet.getLastColumn() ? sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0] : [];
  var index = {};
  headers.forEach(function(h, i) {
    var key = normalizeHeader_(h);
    if (key && Object.prototype.hasOwnProperty.call(index, key)) throw new Error('DUPLICATE_HEADERS');
    if (key) index[key] = i;
  });
  return { headers: headers, index: index };
}
function setupSheets() {
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try { return ensureSchema_(); } finally { lock.releaseLock(); }
}
/* Caller must hold the script lock. Additive: never clears rows or rewrites existing headers. */
function ensureSchema_() {
  {
    var book = book_(), names = {};
    Object.keys(SCHEMA).forEach(function(name) {
      var actual = sheetName_(name);
      if (names[actual]) throw new Error('Two logical sheets cannot share one worksheet.');
      names[actual] = true;
      var sheet = book.getSheetByName(actual) || book.insertSheet(actual);
      var map = headerMap_(sheet);
      // Never clear or rewrite existing headers, rows, or extra columns.
      var missing = SCHEMA[name].filter(function(h) { return map.index[normalizeHeader_(h)] === undefined; });
      if (missing.length) sheet.getRange(1, map.headers.length + 1, 1, missing.length).setValues([missing]);
      sheet.setFrozenRows(1);
    });
    var fields = table_('Enquiry_Fields');
    // Do not overwrite a pre-existing form configuration.
    if (fields.sheet.getLastRow() === 1) {
      Object.keys(FIELD_SNAPSHOT).forEach(function(id, i) {
        append_(fields, { 'Field ID': id, 'Field Name': FIELD_SNAPSHOT[id].label, 'Field Type': FIELD_SNAPSHOT[id].type, Mandatory: id === 'name', 'Validation Rule': id === 'phone' ? 'indian_mobile' : id === 'email' ? 'email' : '', 'Display Order': i, Active: true, Version: 1, 'Publication State': 'Published' });
      });
    }
    SpreadsheetApp.flush();
    return { schemaVersion: SCHEMA_VERSION, sheets: Object.keys(SCHEMA).length };
  }
}
function table_(name) {
  var sheet = book_().getSheetByName(sheetName_(name));
  if (!sheet) throw new Error('SCHEMA_NOT_INITIALIZED');
  var map = headerMap_(sheet);
  if (SCHEMA[name].some(function(h) { return map.index[normalizeHeader_(h)] === undefined; })) throw new Error('SCHEMA_NOT_INITIALIZED');
  return { sheet: sheet, headers: map.headers, index: map.index };
}
function safeCell_(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string' && /^[\s\uFEFF]*[=+@-]/.test(value)) return "'" + value;
  return value;
}
function append_(table, record) {
  var row = new Array(table.headers.length).fill('');
  Object.keys(record).forEach(function(key) { row[table.index[normalizeHeader_(key)]] = safeCell_(record[key]); });
  var n = table.sheet.getLastRow() + 1;
  table.sheet.getRange(n, 1, 1, row.length).setValues([row]);
  return n;
}
function patch_(table, n, record) {
  // Update only named cells; preserve other columns and any historical formulas.
  Object.keys(record).forEach(function(key) { table.sheet.getRange(n, table.index[normalizeHeader_(key)] + 1).setValue(safeCell_(record[key])); });
}
function value_(table, row, name) { return row[table.index[normalizeHeader_(name)]]; }
function find_(table, column, value) {
  if (table.sheet.getLastRow() < 2) return null;
  var cell = table.sheet.getRange(2, table.index[normalizeHeader_(column)] + 1, table.sheet.getLastRow() - 1, 1).createTextFinder(String(value)).matchEntireCell(true).useRegularExpression(false).findNext();
  return cell ? { n: cell.getRow(), row: table.sheet.getRange(cell.getRow(), 1, 1, table.headers.length).getValues()[0] } : null;
}
/* Shared helpers for feature files. */
function rows_(table) {
  // Returns every data row as { n: sheetRowNumber, row: values[] }. Small B2B volumes: one bulk read.
  var last = table.sheet.getLastRow();
  if (last < 2) return [];
  return table.sheet.getRange(2, 1, last - 1, table.headers.length).getValues().map(function (row, i) { return { n: i + 2, row: row }; });
}
function record_(table, row) {
  // Converts a row to an object keyed by the canonical SCHEMA header names.
  var out = {};
  table.headers.forEach(function (h, i) { if (String(h)) out[String(h)] = row[i] instanceof Date ? row[i].toISOString() : row[i]; });
  return out;
}
function unformula_(value) {
  // Reverses safeCell_ escaping for values read back from Sheets.
  return typeof value === 'string' && /^'[\s\uFEFF]*[=+@-]/.test(value) ? value.slice(1) : value;
}
function upsert_(table, keyColumn, key, record) {
  // Updates the row whose keyColumn equals key (named cells only), or appends it.
  var found = find_(table, keyColumn, key);
  if (found) { patch_(table, found.n, record); return found.n; }
  var full = {}; full[keyColumn] = key;
  Object.keys(record).forEach(function (k) { full[k] = record[k]; });
  return append_(table, full);
}
function text_(value, max, required) {
  // Server-side string validation shared by feature operations.
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) throw new Error('INVALID');
  if (required && !value.trim()) throw new Error('INVALID');
  return value;
}
