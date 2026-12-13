/* Mirrors published dashboard configuration documents into Website_Settings (one row per key). */
var OPERATIONS = OPERATIONS || {};
OPERATIONS['settings.sync'] = { admin: true, lock: true, maxBytes: 400000, run: function (p, actor) {
  if (!p || !/^[a-z][a-z0-9_.-]{0,60}$/.test(p.key) || p.value === undefined) throw new Error('INVALID');
  var json = JSON.stringify(p.value);
  if (json.length > 45000) throw new Error('TOO_LARGE'); // Sheets cell limit is 50 000 characters.
  var table = table_('Website_Settings'), existing = find_(table, 'Setting Key', p.key);
  var version = existing ? Number(value_(table, existing.row, 'Version') || 0) + 1 : 1;
  upsert_(table, 'Setting Key', p.key, { 'Value JSON': json, Version: version, 'Publication State': 'Published', 'Last Updated': new Date().toISOString(), 'Updated By': actor.email });
  SpreadsheetApp.flush();
  return { key: p.key, version: version };
} };
OPERATIONS['settings.get'] = { admin: true, lock: false, run: function (p) {
  if (!p || !/^[a-z][a-z0-9_.-]{0,60}$/.test(p.key)) throw new Error('INVALID');
  var table = table_('Website_Settings'), existing = find_(table, 'Setting Key', p.key);
  return existing ? { key: p.key, value: JSON.parse(value_(table, existing.row, 'Value JSON') || 'null'), version: value_(table, existing.row, 'Version') } : { key: p.key, value: null };
} };
