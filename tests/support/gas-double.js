'use strict';
// Executes the actual apps-script/*.gs sources against in-memory Google service doubles.
// This tests application behaviour, not Google service availability, permissions or quotas.
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createDrive } = require('./drive-double');
const GAS_DIR = path.join(__dirname, '../../apps-script');

// drive: true creates a private folder in the in-memory Drive double and sets DRIVE_FOLDER_ID (uploads enabled).
function createGas({ secret = 'test-only-apps-script-secret-with-at-least-32-characters', properties: extraProps = {}, globals = {}, drive: driveOn = false } = {}) {
  const drive = createDrive();
  const sheets = new Map(), properties = { SPREADSHEET_ID: 'test-only', GATEWAY_SECRET: secret, ADMIN_EMAILS: 'admin@example.test', ...(driveOn ? { DRIVE_FOLDER_ID: drive.createFolder() } : {}), ...extraProps };
  const faults = { failItemWrite: false };
  class Range {
    constructor(sheet, r, c, h = 1, w = 1) { Object.assign(this, { sheet, r, c, h, w }); }
    getValues() { return Array.from({ length: this.h }, (_, i) => Array.from({ length: this.w }, (_, j) => this.sheet.rows[this.r + i - 1]?.[this.c + j - 1] ?? '')); }
    getValue() { return this.getValues()[0][0]; }
    setValues(values) {
      if (faults.failItemWrite && this.sheet.name === 'Enquiry_Items' && this.r > 2) { faults.failItemWrite = false; throw new Error('simulated write failure'); }
      for (let i = 0; i < this.h; i++) {
        this.sheet.rows[this.r + i - 1] ||= [];
        for (let j = 0; j < this.w; j++) this.sheet.rows[this.r + i - 1][this.c + j - 1] = values[i][j];
      }
      return this;
    }
    setValue(value) { return this.setValues([[value]]); }
    getRow() { return this.r; }
    createTextFinder(value) {
      const range = this;
      const finder = {
        matchEntireCell() { return finder; }, useRegularExpression() { return finder; }, matchCase() { return finder; },
        findAll() { return range.getValues().flatMap((row, i) => String(row[0]) === String(value) ? [new Range(range.sheet, range.r + i, range.c)] : []); },
        findNext() { return finder.findAll()[0] || null; },
      }; return finder;
    }
  }
  class Sheet {
    constructor(name) { this.name = name; this.rows = []; }
    getName() { return this.name; }
    getLastRow() { return this.rows.length; }
    getLastColumn() { return Math.max(0, ...this.rows.map(r => r.length)); }
    getRange(...args) { return new Range(this, ...args); }
    setFrozenRows() {}
    deleteRow(n) { this.rows.splice(n - 1, 1); }
  }
  const book = { getSheetByName: name => sheets.get(name), insertSheet: name => { const sheet = new Sheet(name); sheets.set(name, sheet); return sheet; } };
  const props = { getProperty: k => properties[k] ?? null, setProperty: (k, v) => { properties[k] = String(v); }, deleteProperty: k => { delete properties[k]; }, getProperties: () => ({ ...properties }) };
  const bytes = b => [...b].map(x => (x > 127 ? x - 256 : x)); // Apps Script byte arrays are signed
  const unsigned = a => Buffer.from(a.map(x => (x + 256) % 256));
  const blob = (data, mime, name) => {
    const buf = Buffer.isBuffer(data) ? data : Array.isArray(data) ? unsigned(data) : Buffer.from(String(data ?? ''), 'utf8');
    return { getBytes: () => bytes(buf), getDataAsString: () => buf.toString('utf8'), getContentType: () => mime || 'application/octet-stream', getName: () => name || null,
      setName(n) { name = n; return this; }, getAs(type) { return blob(type === 'application/pdf' ? Buffer.concat([Buffer.from('%PDF-1.4\n% test double\n'), buf]) : buf, type, name); } };
  };
  const context = vm.createContext({
    SpreadsheetApp: { openById: () => book, flush() {} },
    PropertiesService: { getScriptProperties: () => props },
    LockService: { getScriptLock: () => { let held = false; return { waitLock: () => { held = true; }, tryLock: () => { held = true; return true; }, hasLock: () => held, releaseLock: () => { held = false; } }; } },
    Utilities: {
      Charset: { UTF_8: 'utf8' }, DigestAlgorithm: { SHA_256: 'sha256', MD5: 'md5' }, getUuid: crypto.randomUUID,
      computeDigest: (alg, s) => bytes(crypto.createHash(alg).update(Array.isArray(s) ? unsigned(s) : s).digest()),
      computeHmacSha256Signature: (s, key) => bytes(crypto.createHmac('sha256', key).update(s).digest()),
      base64Encode: data => (Array.isArray(data) ? unsigned(data) : Buffer.from(String(data), 'utf8')).toString('base64'),
      base64Decode: s => bytes(Buffer.from(s, 'base64')),
      newBlob: (data, mime, name) => blob(data, mime, name),
      formatDate: (d, tz, fmt) => new Date(d).toISOString().slice(0, 10),
      sleep() {},
    },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: text => ({ text, setMimeType() { return this; } }) },
    Session: { getScriptTimeZone: () => 'Asia/Kolkata' },
    Logger: { log() {} }, console: { log() {}, error() {}, warn() {} },
    ...drive.globals,
    ...globals,
  });
  const files = fs.readdirSync(GAS_DIR).filter(f => f.endsWith('.gs')).sort((a, b) => (a === 'Code.gs') - (b === 'Code.gs') || a.localeCompare(b));
  for (const file of files) vm.runInContext(fs.readFileSync(path.join(GAS_DIR, file), 'utf8'), context, { filename: file });
  function envelope(operation, payload, actor = null, extra = {}) {
    const message = JSON.stringify({ operation, payload, actor, timestamp: Date.now(), nonce: crypto.randomUUID(), ...extra });
    return { postData: { contents: JSON.stringify({ message, signature: crypto.createHmac('sha256', secret).update(message).digest('hex') }) } };
  }
  const call = event => JSON.parse(context.doPost(event).text);
  const admin = { sub: 'admin', email: 'admin@example.test' };
  /** Calls an operation as the gateway would (signed). Returns the parsed { ok, data | code } envelope. */
  const op = (operation, payload = {}, actor = admin) => call(envelope(operation, payload, actor));
  /** Returns a sheet as an array of objects keyed by header. */
  const table = name => { const s = sheets.get(name); if (!s || !s.rows.length) return []; const [h, ...rows] = s.rows; return rows.map(r => Object.fromEntries(h.map((k, i) => [k, r[i] ?? '']))); };
  /** sheets.call-compatible client for createServer({ sheets }) – runs the real .gs code in-process. */
  const client = {
    ready: true,
    async call(operation, payload = {}, actor = null) {
      const result = call(envelope(operation, JSON.parse(JSON.stringify(payload)), actor));
      if (!result.ok) {
        const map = { CONFLICT: 409, INVALID: 400, BUSY: 503, NOT_FOUND: 404, STALE: 409, TOO_LARGE: 413, NOT_CONFIGURED: 503, SCHEMA_NOT_INITIALIZED: 503, UNAUTHORIZED: 503 };
        throw Object.assign(new Error(`Apps Script error ${result.code}`), { status: map[result.code] || 503, code: result.code });
      }
      return result.data;
    },
  };
  return { context, sheets, properties, book, envelope, call, op, admin, table, client, faults, blob, secret, drive };
}
module.exports = { createGas };
