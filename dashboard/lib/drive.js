'use strict';
// validateFile/MAX_FILE_BYTES are used by features/attachments.js (customer uploads).
// uploadPrivate is an UNUSED alternative kept for reference: it uploads straight from Node to Drive with an OAuth
// refresh token stored on this computer. The live design (docs/attachments.md) instead relays chunks through Apps
// Script, so no Drive credential ever leaves Google.
const fs = require('node:fs/promises');
const { OAuth2Client } = require('google-auth-library');
const { error } = require('./http');
const MAX_FILE_BYTES = 15 * 1024 * 1024;
function validateFile(name, mime, size, prefix) {
  const rules = {
    'image/jpeg': [/\.jpe?g$/i, b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
    'image/png': [/\.png$/i, b => b.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))],
    'application/pdf': [/\.pdf$/i, b => b.subarray(0, 5).toString() === '%PDF-'],
  };
  const rule = rules[mime];
  if (!rule || typeof name !== 'string' || !rule[0].test(name) || !rule[1](prefix)) throw error(400, 'File type or content is not supported.');
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_FILE_BYTES) throw error(413, 'Files must be no larger than 15 MiB (15,728,640 bytes).');
}
function createDrive(config, fetchImpl = fetch) {
  const oauth = new OAuth2Client(config.clientId, config.clientSecret);
  oauth.setCredentials({ refresh_token: config.driveRefreshToken });
  async function uploadPrivate({ path, enquiryId, originalName, mime, attachmentId }) {
    if (!config.driveFolderId || !config.driveRefreshToken) throw error(503, 'Private Drive uploads are not configured.');
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(enquiryId) || !/^[A-Za-z0-9_-]{1,100}$/.test(attachmentId)) throw error(400, 'Invalid upload association.');
    const file = await fs.open(path, 'r');
    try {
      const { size } = await file.stat();
      const prefix = Buffer.alloc(16); await file.read(prefix, 0, 16, 0);
      validateFile(originalName, mime, size, prefix);
      const { token } = await oauth.getAccessToken();
      const headers = { Authorization: `Bearer ${token}` };
      const name = `${enquiryId}_${Date.now()}_${originalName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-150)}`;
      const init = await fetchImpl('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,size,mimeType', {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'X-Upload-Content-Type': mime, 'X-Upload-Content-Length': String(size) },
        body: JSON.stringify({ name, parents: [config.driveFolderId], appProperties: { enquiryId, attachmentId }, description: 'Private customer enquiry attachment' }),
        signal: AbortSignal.timeout(30000), redirect: 'error',
      });
      const location = init.headers.get('location');
      if (!init.ok || !location || new URL(location).origin !== 'https://www.googleapis.com') throw error(502, 'Drive could not start the upload.');
      // Sequential 256 KiB chunks keep server memory bounded. Persisting session state/recovery belongs to Phase 4.
      let offset = 0;
      while (offset < size) {
        const chunk = Buffer.alloc(Math.min(256 * 1024, size - offset));
        const { bytesRead } = await file.read(chunk, 0, chunk.length, offset);
        if (bytesRead !== chunk.length) throw error(409, 'Upload file changed.');
        const response = await fetchImpl(location, { method: 'PUT', headers: { ...headers, 'Content-Type': mime, 'Content-Length': String(chunk.length), 'Content-Range': `bytes ${offset}-${offset + chunk.length - 1}/${size}` }, body: chunk, redirect: 'manual', signal: AbortSignal.timeout(30000) });
        offset += chunk.length;
        if (offset < size && response.status !== 308) throw error(502, 'Drive upload interrupted.');
        if (offset === size) {
          if (!response.ok) throw error(502, 'Drive did not finish the upload.');
          return await response.json();
        }
      }
    } finally { await file.close(); }
  }
  return { uploadPrivate };
}
module.exports = { createDrive, validateFile, MAX_FILE_BYTES };
