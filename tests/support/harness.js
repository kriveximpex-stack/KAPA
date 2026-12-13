'use strict';
// Starts the real dashboard server against a temporary copy of site/ and an in-memory Apps Script
// backend (the actual .gs code). Used by node:test suites, Playwright UX tests and `npm run demo`.
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../../dashboard/server');
const { loadConfig } = require('../../dashboard/lib/config');
const { createGas } = require('./gas-double');
const ROOT = path.join(__dirname, '../..');
const TEST_SECRET = 'test-only-secret-at-least-32-characters-long';

// Never hand out the same port twice in one process: fetch() keeps pooled keep-alive sockets per origin, and a
// socket left from an earlier (closed) test server on a reused port makes the next request fail with "fetch failed".
const usedPorts = new Set();
// Ports that fetch() refuses by specification ("bad port", https://fetch.spec.whatwg.org/#port-blocking). On machines with a
// low ephemeral port range the OS can hand these out (e.g. 2049), which made random tests fail with "fetch failed".
const FETCH_BLOCKED_PORTS = new Set([1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104,
  109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554,
  556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668,
  6669, 6679, 6697, 10080]);
const reservePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.unref(); s.on('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
async function freePort() {
  for (let i = 0; i < 50; i++) { const port = await reservePort(); if (!usedPorts.has(port) && !FETCH_BLOCKED_PORTS.has(port)) { usedPorts.add(port); return port; } }
  throw new Error('No unused port available');
}

/**
 * options: { port?, env?: extra config env, gas?: false to skip the Apps Script double, sheets?: custom client,
 *            gasOptions?, google?: OAuth double, setup?: true (run setupSheets), siteDir?: use this site dir instead of a copy,
 *            drive?: true = in-memory Google Drive folder configured (customer uploads enabled) }
 */
async function startApp(options = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stationery-app-'));
  const site = options.siteDir || path.join(dir, 'site');
  if (!options.siteDir) await fs.cp(path.join(ROOT, 'site'), site, { recursive: true });
  const gas = options.gas === false ? null : createGas({ drive: !!options.drive, ...options.gasOptions });
  if (gas && options.setup !== false) gas.context.setupSheets();
  const sheets = options.sheets || gas?.client;
  const privateDir = path.join(dir, 'private');
  // The config needs the port (APP_ORIGIN) before the server exists, so a port is reserved first. Parallel test
  // processes can race for the same port between reserve and listen: retry with a fresh port on EADDRINUSE.
  let port, config, server;
  for (let attempt = 0; ; attempt++) {
    port = options.port || await freePort();
    const env = { DASHBOARD_AUTH: 'off', APP_ORIGIN: `http://localhost:${port}`, PORT: String(port), LOCAL_ADMIN_EMAIL: 'admin@example.test', ...options.env };
    if (gas) Object.assign(env, { APPS_SCRIPT_URL: 'https://script.google.com/macros/s/test-only/exec', APPS_SCRIPT_SECRET: TEST_SECRET, ENQUIRY_TOKEN_SECRET: TEST_SECRET }, options.env);
    config = loadConfig(env);
    server = createServer({ config, sheets, google: options.google, siteDir: site, backupDir: path.join(dir, 'backups'), privateDir, ...options.serverOptions });
    try {
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(); }); });
      // Test-only: long idle keep-alive so fetch() never reuses a socket the server is closing at that instant
      // (the 5 s Node default races with POSTs under heavy parallel test load; browsers retry, fetch does not).
      server.keepAliveTimeout = 120000;
      break;
    } catch (e) {
      if (e.code !== 'EADDRINUSE' || options.port || attempt >= 20) throw e;
    }
  }
  const base = `http://localhost:${port}`;
  const request = (route, init = {}) => fetch(`http://127.0.0.1:${port}${route}`, init)
    .catch((e) => { if (process.env.HARNESS_DEBUG) console.error('HARNESS_FETCH_FAIL', port, route, e.cause?.code, e.cause?.message, e.cause?.address, e.cause?.port); throw e; });
  let csrf;
  /** Authenticated admin JSON request (auth-off local session). Returns { status, body, response }. */
  async function admin(route, { method = 'GET', body, headers = {} } = {}) {
    if (!csrf) csrf = (await (await request('/api/auth/status')).json()).csrf;
    const init = { method, headers: { Origin: base, 'X-CSRF-Token': csrf, ...headers } };
    if (body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    const response = await request(route, init);
    const type = response.headers.get('content-type') || '';
    const parsed = type.includes('json') ? await response.json() : await response.text();
    return { status: response.status, body: parsed, response };
  }
  async function stop() {
    await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
    await fs.rm(dir, { recursive: true, force: true });
  }
  return { server, port, base, request, admin, gas, site, privateDir, dir, config, stop };
}
/** node:test helper: starts an app and stops it after the test. */
async function testApp(t, options) { const app = await startApp(options); t.after(app.stop); return app; }
module.exports = { startApp, testApp, freePort, TEST_SECRET, ROOT };
