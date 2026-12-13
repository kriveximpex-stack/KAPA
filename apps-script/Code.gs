/*
 * Signed dispatcher. Every request is HMAC-verified (Security.gs), replay-protected and
 * routed through the OPERATIONS registry. Feature files register operations with:
 *
 *   var OPERATIONS = OPERATIONS || {};
 *   OPERATIONS['feature.action'] = { admin: true, lock: true, maxBytes: 100000, run: function (payload, actor) { ... } };
 *
 * admin    – requires an allowlisted administrator actor signed by the Node gateway.
 * lock     – runs the operation under the script lock (use for every Sheets write).
 * maxBytes – maximum signed message size (default 100 000 characters).
 */
var OPERATIONS = OPERATIONS || {};
var ERROR_CODES = ['INVALID', 'CONFLICT', 'BUSY', 'UNAUTHORIZED', 'SCHEMA_NOT_INITIALIZED', 'NOT_FOUND', 'STALE', 'NOT_CONFIGURED', 'TOO_LARGE'];

OPERATIONS['health'] = { admin: true, lock: true, run: function () {
  var missing = [];
  Object.keys(SCHEMA).forEach(function (name) { try { table_(name); } catch (e) { missing.push(name); } });
  return { connected: true, schemaVersion: SCHEMA_VERSION, sheets: Object.keys(SCHEMA).length - missing.length, needsUpgrade: missing,
    driveConfigured: !!PropertiesService.getScriptProperties().getProperty('DRIVE_FOLDER_ID') };
} };
// Additive only: creates missing worksheets/headers, never clears or rewrites existing data.
OPERATIONS['schema.upgrade'] = { admin: true, lock: true, run: function () { return ensureSchema_(); } };

function doGet() { return output_({ ok: false, code: 'METHOD_NOT_ALLOWED' }); }
function output_(body) { return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON); }
function doPost(event) {
  var lock;
  try {
    var request = verifiedMessage_(event);
    var op = Object.prototype.hasOwnProperty.call(OPERATIONS, request.operation) ? OPERATIONS[request.operation] : null;
    if (!op) throw new Error('INVALID');
    if (request.size > (op.maxBytes || 100000)) throw new Error('TOO_LARGE');
    if (op.admin) requireAdmin_(request.actor);
    lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) throw new Error('BUSY');
    consumeNonce_(request.nonce);
    if (!op.lock) lock.releaseLock(); // Drive transfers do not need to block Sheets writers.
    var data = op.run(request.payload || {}, request.actor || null);
    return output_({ ok: true, data: data });
  } catch (e) {
    // Return stable codes, never spreadsheet identifiers, customer data, secrets or stack traces.
    var code = ERROR_CODES.indexOf(e.message) >= 0 ? e.message : 'INTERNAL';
    return output_({ ok: false, code: code });
  } finally { if (lock && lock.hasLock()) lock.releaseLock(); }
}
