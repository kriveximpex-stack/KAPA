'use strict';
const { createHmac, randomUUID } = require('node:crypto');
const { error } = require('./http');
function createSheets(config, fetchImpl = fetch) {
  async function call(operation, payload = {}, actor = null, { timeout = 25000 } = {}) {
    if (!config.sheetsReady) throw error(503, 'Google Sheets is not configured.');
    const message = JSON.stringify({ operation, payload, actor, timestamp: Date.now(), nonce: randomUUID() });
    const signature = createHmac('sha256', config.scriptSecret).update(message).digest('hex');
    let result;
    try {
      const response = await fetchImpl(config.scriptUrl, {
        method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, signature }), signal: AbortSignal.timeout(timeout),
      });
      if (!response.ok) throw new Error('upstream');
      result = await response.json();
    } catch { throw error(503, 'Google Sheets is temporarily unavailable. Retry with the same enquiry.'); }
    if (!result.ok) {
      const messages = {
        CONFLICT: [409, 'This submission key was already used for different information.'], INVALID: [400, 'Google Sheets rejected the data as invalid.'],
        BUSY: [503, 'Storage is busy. Please retry.'], NOT_FOUND: [404, 'The record was not found in Google Sheets.'],
        STALE: [409, 'This record was changed elsewhere. Reload it and try again.'], TOO_LARGE: [413, 'The data is too large for Google Sheets.'],
        NOT_CONFIGURED: [503, 'This Google feature is not configured in Apps Script yet.'],
        SCHEMA_NOT_INITIALIZED: [503, 'The spreadsheet structure needs an upgrade. Open Integrations and click "Upgrade sheet structure".'],
        UNAUTHORIZED: [503, 'Apps Script rejected the request. Check the shared secret and that ADMIN_EMAILS in Apps Script includes this administrator.'],
      };
      const [status, message] = messages[result.code] || [503, 'Google Sheets could not complete the request. Check the integration configuration.'];
      throw error(status, message);
    }
    return result.data;
  }
  return { call, get ready() { return !!config.sheetsReady; } };
}
module.exports = { createSheets };
