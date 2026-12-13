'use strict';
/*
 * Customer file attachments (JPG/PNG/PDF, <= 15 MiB, max 5 per enquiry) stored privately in Google Drive.
 * See docs/attachments.md.
 *
 * 1. POST /api/public/uploads streams the raw file into dashboard/private/upload-staging/<uploadId>/ with a hard
 *    byte cap, checks magic bytes (lib/drive.js validateFile) and computes a SHA-256 checksum.
 * 2. After Apps Script has saved the enquiry, transfer() relays each staged file to Drive through Apps Script in
 *    4 MiB chunks (Drive resumable session owned by Apps Script; no Drive credentials on this computer).
 * 3. Admin: list attachments and stream a file back (preview/download). Drive ids and links never reach a browser.
 */
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { json, error } = require('../lib/http');
const { ipKey } = require('../lib/abuse');
const { validateFile, MAX_FILE_BYTES } = require('../lib/drive');

const MAX_FILES = 5;
const CHUNK = 4 * 1024 * 1024; // multiple of 256 KiB, as Drive requires for non-final chunks
const TYPES = ['image/jpeg', 'image/png', 'application/pdf'];
const UPLOAD_ID = /^up_[a-f0-9]{32}$/;
const ATTACHMENT_ID = /^ENQ-[A-Za-z0-9-]{1,80}-[a-f0-9]{12}$/;
const DEFAULTS = { ttlMs: 2 * 3600 * 1000, perIp: 20, perIpWindowMs: 10 * 60 * 1000, hourlyBytes: 2 * 1024 * 1024 * 1024, statusTtlMs: 60 * 1000 };

const states = new WeakMap(); // ctx -> per-server state
function state(ctx) {
  let s = states.get(ctx);
  if (!s) {
    s = { opts: { ...DEFAULTS, ...(ctx.options?.attachments || {}) }, drive: null, checkedAt: 0, refreshing: null, bytes: { window: 0, used: 0 }, locks: new Map() };
    s.dir = path.join(ctx.privateDir, 'upload-staging');
    states.set(ctx, s);
  }
  return s;
}

/* ---------- Status ---------- */
/** True when Sheets is configured and Apps Script reported a Drive folder (cached; refreshed in the background). */
function uploadsEnabled(ctx) {
  const s = state(ctx);
  if (!ctx.sheets?.ready) return false;
  if (Date.now() - s.checkedAt > s.opts.statusTtlMs) refresh(ctx).catch(() => {});
  return s.drive === true;
}
function refresh(ctx) {
  const s = state(ctx);
  if (!ctx.sheets?.ready) return Promise.resolve(false);
  if (Date.now() - s.checkedAt <= s.opts.statusTtlMs) return Promise.resolve(s.drive === true);
  if (!s.refreshing) {
    s.refreshing = ctx.sheets.call('attachments.status', {}, null, { timeout: 10000 })
      .then((r) => { s.drive = r?.driveConfigured === true; }, () => { s.drive = false; })
      .then(() => { s.checkedAt = Date.now(); s.refreshing = null; return s.drive; });
  }
  return s.refreshing;
}
async function publicUploadConfig(ctx) {
  const enabled = ctx.config.enquiriesReady && await refresh(ctx);
  return enabled ? { enabled: true, maxFiles: MAX_FILES, maxBytes: MAX_FILE_BYTES, types: TYPES, accept: '.jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf' } : { enabled: false };
}

/* ---------- Staging ---------- */
const stagingPath = (s, id, file = '') => path.join(s.dir, id, file);
async function readMeta(s, id) {
  if (!UPLOAD_ID.test(id)) return null;
  try { return JSON.parse(await fsp.readFile(stagingPath(s, id, 'meta.json'), 'utf8')); } catch { return null; }
}
async function writeMeta(s, meta) {
  const file = stagingPath(s, meta.uploadId, 'meta.json'), tmp = `${file}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(meta)); await fsp.rename(tmp, file);
}
const expired = (s, meta) => !meta || !(Date.now() - meta.createdAt < s.opts.ttlMs);
async function sweep(s) {
  let names = [];
  try { names = await fsp.readdir(s.dir); } catch { return; }
  for (const name of names) {
    if (!UPLOAD_ID.test(name)) continue;
    const meta = await readMeta(s, name);
    let age = meta?.createdAt;
    if (!age) { try { age = (await fsp.stat(stagingPath(s, name))).mtimeMs; } catch { continue; } }
    if (Date.now() - age >= s.opts.ttlMs) await fsp.rm(stagingPath(s, name), { recursive: true, force: true });
  }
}
/** Customer file names: keep a readable base name, never a path. */
function cleanName(raw) {
  let name;
  try { name = decodeURIComponent(String(raw || '')); } catch { throw error(400, 'The file name is invalid.'); }
  name = name.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!name || name.length > 200) throw error(400, 'The file name is missing or too long (max 200 characters).');
  return name;
}
/** Drive file name: EnquiryID_Timestamp_Original (ASCII letters, digits, dot, dash, underscore). */
function driveName(enquiryId, original, when = new Date()) {
  const stamp = when.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const ext = (/\.(jpe?g|png|pdf)$/i.exec(original) || ['', 'bin'])[1].toLowerCase();
  const base = original.replace(/\.[^.]*$/, '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._-]+|_+$/g, '').slice(0, 80) || 'file';
  return `${enquiryId}_${stamp}_${base}.${ext}`;
}

async function receive(req, res, ctx) {
  const s = state(ctx), { opts } = s;
  if (!ctx.config.enquiriesReady || !(await refresh(ctx))) throw error(503, 'Online file upload is not available. Please share files on WhatsApp or by email.');
  if (!req.headers.origin) throw error(403, 'Origin is required.');
  const ip = ipKey(req.socket.remoteAddress);
  ctx.abuse.limit(`upload:${ip}`, opts.perIp, opts.perIpWindowMs);
  ctx.abuse.verify(req.headers['x-upload-token'], '');
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (!TYPES.includes(type)) throw error(415, 'Only JPG, PNG or PDF files can be uploaded.');
  const name = cleanName(req.headers['x-file-name']);
  const declared = req.headers['content-length'] === undefined ? null : Number(req.headers['content-length']);
  if (declared !== null && (!Number.isSafeInteger(declared) || declared > MAX_FILE_BYTES + 1024 * 1024)) { res.setHeader('Connection', 'close'); throw error(413, 'Files must be no larger than 15 MB.'); }
  const hour = Math.floor(Date.now() / 3600000);
  if (s.bytes.window !== hour) s.bytes = { window: hour, used: 0 };
  if (s.bytes.used + (declared || 0) > opts.hourlyBytes) throw error(429, 'Too many uploads right now. Please try again later or use WhatsApp/email.');
  sweep(s).catch(() => {});

  const uploadId = `up_${randomBytes(16).toString('hex')}`;
  const dir = stagingPath(s, uploadId), file = stagingPath(s, uploadId, 'data');
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  const hash = createHash('sha256'), head = [];
  let size = 0, headLen = 0, over = false;
  const out = fs.createWriteStream(file, { flags: 'wx', mode: 0o600 });
  try {
    try {
      for await (const chunk of req) {
        size += chunk.length; s.bytes.used += chunk.length;
        // Keep reading a little past the cap so the 413 reaches the browser, then hang up on larger bodies.
        if (size > MAX_FILE_BYTES + 1024 * 1024) { res.setHeader('Connection', 'close'); throw error(413, 'Files must be no larger than 15 MB.'); }
        if (over || size > MAX_FILE_BYTES) { over = true; continue; }
        if (headLen < 16) { head.push(chunk); headLen += chunk.length; }
        hash.update(chunk);
        if (!out.write(chunk)) await once(out, 'drain');
      }
    } finally { await new Promise((resolve) => out.end(resolve)); }
    if (over) throw error(413, 'Files must be no larger than 15 MB.');
    if (declared !== null && declared !== size) throw error(400, 'The upload was incomplete. Please try again.');
    if (s.bytes.used > opts.hourlyBytes) throw error(429, 'Too many uploads right now. Please try again later or use WhatsApp/email.');
    validateFile(name, type, size, Buffer.concat(head).subarray(0, 16));
    const meta = { uploadId, name, type, size, checksum: hash.digest('hex'), createdAt: Date.now() };
    await writeMeta(s, meta);
    return json(res, 201, { uploadId, name, size, type, checksum: meta.checksum });
  } catch (e) {
    await fsp.rm(dir, { recursive: true, force: true });
    if (e.status === 413) res.setHeader('Connection', 'close');
    if (!e.status) throw error(400, 'The upload was interrupted. Please try again.');
    throw e;
  }
}

/* ---------- Submission ---------- */
/** Validates upload ids for a submission (exist, not expired, <= 5, unique) and removes same-content duplicates. */
async function resolve(ids, ctx) {
  const s = state(ctx);
  if (!Array.isArray(ids) || ids.length > MAX_FILES) throw error(400, `You can attach up to ${MAX_FILES} files.`);
  const out = [], seen = new Set();
  for (const id of ids) {
    const meta = await readMeta(s, id);
    // A done upload stays usable for later enquiries (browser reuse) while its staged bytes exist, or for a retry of its own enquiry.
    if (expired(s, meta) || (!sentTo(meta).size && !fs.existsSync(stagingPath(s, id, 'data')))) throw error(400, 'One of your files has expired or is missing. Please remove it and upload it again.');
    if (seen.has(meta.checksum)) continue;
    seen.add(meta.checksum); out.push(meta);
  }
  return out;
}
const serial = (s, key, fn) => {
  const next = (s.locks.get(key) || Promise.resolve()).then(fn, fn);
  s.locks.set(key, next.catch(() => {}));
  next.finally(() => { if (s.locks.get(key) === next) s.locks.delete(key); }).catch(() => {});
  return next;
};
/** Enquiry ids this staged upload is already Complete for (older metas stored a single enquiryId). */
const sentTo = (meta) => new Set(meta.sentTo || (meta.done ? [meta.enquiryId] : []));
/** Relays one staged file to Drive via Apps Script. Returns true when the attachment is Complete. */
function transferOne(meta, enquiryId, ctx) {
  const s = state(ctx);
  return serial(s, meta.uploadId, async () => {
    const current = await readMeta(s, meta.uploadId) || meta;
    const sent = sentTo(current);
    if (sent.has(enquiryId)) return true;
    const attachmentId = `${enquiryId}-${meta.checksum.slice(0, 12)}`;
    const begin = { enquiryId, attachmentId, fileName: driveName(enquiryId, meta.name), originalName: meta.name, mimeType: meta.type, size: meta.size, checksum: meta.checksum };
    const call = (op, payload, timeout = 60000) => ctx.sheets.call(op, payload, null, { timeout });
    let file, lastError;
    try {
      file = await fsp.open(stagingPath(s, meta.uploadId, 'data'), 'r');
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          let r = await call('attachments.begin', begin);
          let offset = r.offset;
          while (!r.done) {
            const length = Math.min(CHUNK, meta.size - offset);
            if (!(length > 0)) throw error(502, 'Drive upload position is invalid.');
            const buf = Buffer.alloc(length);
            const { bytesRead } = await file.read(buf, 0, length, offset);
            if (bytesRead !== length) throw error(409, 'Staged file changed.');
            r = await call('attachments.chunk', { attachmentId, offset, total: meta.size, data: buf.toString('base64') }, 180000);
            offset = r.offset;
          }
          await call('attachments.complete', { attachmentId });
          // The staged bytes are kept until the TTL sweep: the browser may reuse this upload id for another enquiry.
          await writeMeta(s, { ...current, done: true, enquiryId, attachmentId, sentTo: [...sent, enquiryId] });
          return true;
        } catch (e) {
          lastError = e;
          if (e.status === 400 || e.status === 409 || e.status === 413) break; // not retryable
        }
      }
    } finally { await file?.close(); }
    await call('attachments.fail', { attachmentId, reason: 'upload' }).catch(() => {});
    if (lastError && !lastError.status) console.error('Attachment transfer failed:', lastError.message);
    return false;
  });
}
/** Called by routes/public.js after enquiries.submit returned enquiryId. Returns [{ name, ok }]. */
async function transfer(staged, enquiryId, ctx) {
  const results = [];
  for (const meta of staged) results.push({ name: meta.name, ok: await transferOne(meta, enquiryId, ctx).catch(() => false) });
  return results;
}

/* ---------- Admin ---------- */
function sameOriginOnly(req) {
  // Browsers label cross-site requests (e.g. <img src> on another website); only the dashboard itself may read files.
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') throw error(403, 'Request verification failed. Refresh and try again.');
}
function disposition(kind, name) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\;]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
async function streamContent(req, res, url, ctx, admin, attachmentId) {
  const actor = ctx.actor(admin);
  const download = url.searchParams.get('download') === '1';
  const first = await ctx.sheets.call('attachments.read', { attachmentId, offset: 0, length: CHUNK }, actor, { timeout: 120000 });
  if (!TYPES.includes(first.type) || !Number.isSafeInteger(first.size) || first.size < 1 || first.size > MAX_FILE_BYTES) throw error(415, 'This file type cannot be shown.');
  const name = String(first.originalName || first.fileName || 'attachment').slice(0, 200);
  // Images (and downloads) get a fully sandboxed response. Chrome's built-in PDF viewer does not run inside a
  // CSP sandbox, so inline PDFs get "default-src 'none'" without sandbox (a PDF cannot run page scripts here).
  const csp = first.type === 'application/pdf' && !download
    ? "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'self'"
    : "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'self'";
  res.writeHead(200, {
    'Content-Type': first.type, 'Content-Length': String(first.size), 'Content-Disposition': disposition(download ? 'attachment' : 'inline', name),
    'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Content-Security-Policy': csp, 'Cross-Origin-Resource-Policy': 'same-origin',
  });
  let offset = 0, part = first;
  try {
    for (;;) {
      const buf = Buffer.from(part.data || '', 'base64');
      if (!buf.length || part.offset !== offset) throw new Error('short read');
      offset += buf.length;
      if (!res.write(buf)) await new Promise((resolve) => res.once('drain', resolve));
      if (offset >= first.size) break;
      part = await ctx.sheets.call('attachments.read', { attachmentId, offset, length: CHUNK }, actor, { timeout: 120000 });
    }
    res.end();
  } catch { res.destroy(); } // headers already sent: abort so the browser shows a failed download, not a corrupt file
}

module.exports = {
  MAX_FILES, CHUNK, driveName, uploadsEnabled, refresh, publicUploadConfig, resolve, transfer, sweep: (ctx) => sweep(state(ctx)),
  register(ctx) {
    const s = state(ctx);
    const timer = setInterval(() => sweep(s).catch(() => {}), 10 * 60 * 1000);
    timer.unref();
    // Learn early whether Apps Script has a Drive folder, so Integrations shows the right status on first load.
    setImmediate(() => refresh(ctx).catch(() => {}));
  },
  async publicRoutes(req, res, url, ctx) {
    if (url.pathname === '/api/public/uploads' && req.method === 'POST') { await receive(req, res, ctx); return true; }
    return false;
  },
  async adminRoutes(req, res, url, ctx, admin) {
    if (!url.pathname.startsWith('/api/admin/attachments')) return false;
    sameOriginOnly(req);
    if (req.method !== 'GET') throw error(405, 'Method not allowed.');
    if (url.pathname === '/api/admin/attachments') {
      const enquiryId = url.searchParams.get('enquiryId') || '', q = (url.searchParams.get('q') || '').trim(), offset = Number(url.searchParams.get('offset') || 0);
      if ((enquiryId && !/^ENQ-[A-Za-z0-9-]{1,80}$/.test(enquiryId)) || q.length > 100 || /[\u0000-\u001f]/.test(q) || !Number.isSafeInteger(offset) || offset < 0) throw error(400, 'Invalid search.');
      const data = await ctx.sheets.call('attachments.list', { enquiryId, q, offset, limit: 50 }, ctx.actor(admin));
      json(res, 200, { ...data, uploadsEnabled: uploadsEnabled(ctx) }); return true;
    }
    const m = /^\/api\/admin\/attachments\/([^/]+)\/content$/.exec(url.pathname);
    if (m && ATTACHMENT_ID.test(m[1])) { await streamContent(req, res, url, ctx, admin, m[1]); return true; }
    throw error(404, 'Unknown attachment.');
  },
};
