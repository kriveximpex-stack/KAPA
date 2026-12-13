'use strict';
// LOCAL TEST FIXTURE ONLY. Injected doubles never enable a bypass in dashboard/server.js.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createServer } = require('../dashboard/server');
const { loadConfig } = require('../dashboard/lib/config');
(async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'stationery-browser-'));
  const site = path.join(directory, 'site');
  await fs.cp(path.join(__dirname, '../site'), site, { recursive: true });
  const config = loadConfig({ DASHBOARD_AUTH: 'google', APP_ORIGIN: 'http://localhost:4101', GOOGLE_CLIENT_ID: 'test-only', GOOGLE_CLIENT_SECRET: 'test-only', ADMIN_EMAILS: 'admin@example.test', APPS_SCRIPT_URL: 'https://script.google.com/macros/s/test-only/exec', APPS_SCRIPT_SECRET: 'test-only-secret-at-least-32-characters', ENQUIRY_TOKEN_SECRET: 'test-only-secret-at-least-32-characters' });
  let nonce;
  const enquiries = new Map();
  const google = {
    generateAuthUrl: p => { nonce = p.nonce; return `http://localhost:4101/auth/callback?code=test&state=${p.state}`; },
    getToken: async () => ({ tokens: { id_token: 'test-only' } }),
    verifyIdToken: async () => ({ getPayload: () => ({ sub: 'test-only', email: 'admin@example.test', email_verified: true, nonce }) }),
  };
  const sheets = { call: async (op, p) => {
    if (op === 'health') return { connected: true, sheets: 9 };
    if (op === 'enquiries.list') return { enquiries: [...enquiries.values()], nextOffset: null };
    if (op === 'enquiries.submit') {
      if (enquiries.has(p.submissionKey)) return { enquiryId: enquiries.get(p.submissionKey).enquiryId, duplicate: true };
      const enquiryId = 'ENQ-TEST-' + crypto.randomUUID();
      enquiries.set(p.submissionKey, { ...p, enquiryId, submittedAt: new Date().toISOString(), status: 'New' });
      return { enquiryId, duplicate: false };
    }
    throw new Error('Unknown fixture operation');
  } };
  const server = createServer({ config, google, sheets, siteDir: site, backupDir: path.join(directory, 'backups') });
  server.listen(4101, '127.0.0.1', () => console.log('Local browser fixture running on port 4101; all Google services mocked.'));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(async () => { await fs.rm(directory, { recursive: true, force: true }); process.exit(); }));
})();
