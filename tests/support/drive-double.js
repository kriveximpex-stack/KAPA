'use strict';
// In-memory Google Drive v3 double for the Apps Script UrlFetchApp/ScriptApp services.
// Implements only the subset apps-script/Attachments.gs uses: resumable uploads (session POST, chunk PUT
// with Content-Range → 308/200, status query "bytes */N"), files.list by appProperties, files.get
// (metadata and alt=media with Range) and folder creation. It does NOT model quotas, permissions or
// real Drive behaviour – real Drive is never contacted.
const crypto = require('node:crypto');
const TOKEN = 'test-only-oauth-token';

function createDrive() {
  const files = new Map(), sessions = new Map(), log = [];
  const faults = { failChunks: 0, failStatus: 0, expireSessions: false };
  const toBuffer = (payload) => Buffer.isBuffer(payload) ? payload : Array.isArray(payload) ? Buffer.from(payload.map((x) => (x + 256) % 256)) : Buffer.from(String(payload ?? ''), 'utf8');
  const signed = (buf) => [...buf].map((x) => (x > 127 ? x - 256 : x));
  const response = (code, body = '', headers = {}) => {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    return { getResponseCode: () => code, getHeaders: () => ({ ...headers }), getAllHeaders: () => ({ ...headers }), getContentText: () => buf.toString('utf8'), getContent: () => signed(buf), getBlob: () => ({ getBytes: () => signed(buf) }) };
  };
  const newId = () => crypto.randomBytes(12).toString('base64url');
  function createFolder(name = 'Enquiry Attachments') { const id = newId(); files.set(id, { id, name, mimeType: 'application/vnd.google-apps.folder', parents: [], appProperties: {}, data: Buffer.alloc(0) }); return id; }

  function fetch(url, params = {}) {
    const method = String(params.method || 'get').toUpperCase(), headers = params.headers || {};
    const u = new URL(url);
    log.push({ method, url: u.pathname + u.search, range: headers['Content-Range'] || headers.Range || null });
    // Resumable session URL (the session itself authorizes the upload, as with real Drive).
    if (method === 'PUT' && u.searchParams.has('upload_id')) {
      const s = sessions.get(u.searchParams.get('upload_id'));
      if (!s || faults.expireSessions) return response(404, { error: { code: 404, message: 'Session expired' } });
      if (s.fileId) return response(200, { id: s.fileId, size: String(s.total) });
      const m = /^bytes (?:(\d+)-(\d+)|\*)\/(\d+)$/.exec(headers['Content-Range'] || '');
      if (!m || Number(m[3]) !== s.total) return response(400, { error: { message: 'Bad Content-Range' } });
      const received = s.chunks.reduce((n, c) => n + c.length, 0);
      const progress = () => response(308, '', received || s.chunks.length ? { Range: `bytes=0-${s.chunks.reduce((n, c) => n + c.length, 0) - 1}` } : {});
      if (m[1] === undefined) { // status query (real Drive can answer 429/5xx here too)
        if (faults.failStatus > 0) { faults.failStatus--; return response(503, { error: { message: 'Simulated backend error' } }); }
        return progress();
      }
      if (faults.failChunks > 0) { faults.failChunks--; return response(503, { error: { message: 'Simulated backend error' } }); }
      const body = toBuffer(params.payload), start = Number(m[1]), end = Number(m[2]);
      if (start !== received || end - start + 1 !== body.length) return response(400, { error: { message: 'Range mismatch' } });
      if (end + 1 < s.total && body.length % (256 * 1024)) return response(400, { error: { message: 'Chunk not a multiple of 256 KiB' } });
      s.chunks.push(body);
      if (end + 1 < s.total) return response(308, '', { Range: `bytes=0-${end}` });
      const id = newId();
      files.set(id, { id, ...s.meta, data: Buffer.concat(s.chunks) });
      s.fileId = id;
      return response(200, { id, size: String(s.total) });
    }
    if (headers.Authorization !== `Bearer ${TOKEN}`) return response(401, { error: { message: 'Unauthorized' } });
    if (method === 'POST' && u.pathname === '/upload/drive/v3/files' && u.searchParams.get('uploadType') === 'resumable') {
      const meta = JSON.parse(String(params.payload));
      const total = Number(headers['X-Upload-Content-Length']);
      if (!meta.parents?.[0] || !files.has(meta.parents[0]) || !Number.isSafeInteger(total)) return response(404, { error: { message: 'Parent not found' } });
      const sid = newId();
      sessions.set(sid, { meta: { name: meta.name, mimeType: meta.mimeType, parents: meta.parents, appProperties: meta.appProperties || {} }, total, chunks: [] });
      return response(200, '', { Location: `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=${sid}` });
    }
    if (method === 'POST' && u.pathname === '/drive/v3/files') {
      const meta = JSON.parse(String(params.payload));
      if (meta.mimeType !== 'application/vnd.google-apps.folder') return response(400, {});
      return response(200, { id: createFolder(meta.name) });
    }
    if (method === 'GET' && u.pathname === '/drive/v3/files') {
      const m = /appProperties has \{ key='attachmentId' and value='([^']+)' \}/.exec(u.searchParams.get('q') || '');
      const found = [...files.values()].filter((f) => m && f.appProperties.attachmentId === m[1]);
      return response(200, { files: found.map((f) => ({ id: f.id, size: String(f.data.length) })) });
    }
    const fm = /^\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
    if (method === 'GET' && fm) {
      const f = files.get(decodeURIComponent(fm[1]));
      if (!f) return response(404, { error: { message: 'File not found' } });
      if (u.searchParams.get('alt') !== 'media') return response(200, { id: f.id, size: String(f.data.length), mimeType: f.mimeType });
      const r = /^bytes=(\d+)-(\d+)$/.exec(headers.Range || '');
      if (!r) return response(200, f.data);
      return response(206, f.data.subarray(Number(r[1]), Math.min(f.data.length, Number(r[2]) + 1)), { 'Content-Range': `bytes ${r[1]}-${r[2]}/${f.data.length}` });
    }
    return response(404, { error: { message: `Drive double: unsupported ${method} ${u.pathname}` } });
  }
  return {
    files, sessions, log, faults, createFolder, TOKEN,
    globals: { UrlFetchApp: { fetch }, ScriptApp: { getOAuthToken: () => TOKEN } },
    /** Uploaded (non-folder) files as [{ id, name, mimeType, appProperties, data }]. */
    uploads: () => [...files.values()].filter((f) => f.mimeType !== 'application/vnd.google-apps.folder'),
  };
}
module.exports = { createDrive };
