'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadConfig } = require('../dashboard/lib/config');
const { testApp } = require('./support/harness');

test('sign-in off is the default but refuses non-loopback hosts or public origins', () => {
  assert.equal(loadConfig({}).dashboardAuth, 'off');
  assert.equal(loadConfig({}).authDisabled, true);
  assert.throws(() => loadConfig({ HOST: '0.0.0.0' }), /only allowed/);
  assert.throws(() => loadConfig({ APP_ORIGIN: 'https://shop.example.test' }), /only allowed/);
  assert.throws(() => loadConfig({ DASHBOARD_AUTH: 'maybe' }), /DASHBOARD_AUTH/);
  assert.doesNotThrow(() => loadConfig({ DASHBOARD_AUTH: 'google', HOST: '0.0.0.0', APP_ORIGIN: 'https://shop.example.test' }));
});

test('sign-in off opens the dashboard locally but still requires CSRF + origin for writes', async t => {
  const app = await testApp(t, { gas: false });
  const status = await (await app.request('/api/auth/status')).json();
  assert.equal(status.authenticated, true); assert.equal(status.mode, 'off'); assert.equal(status.local, true);
  assert.equal((await app.request('/', { redirect: 'manual' })).status, 200);
  assert.equal((await app.request('/login.html', { redirect: 'manual' })).headers.get('location'), '/');
  assert.equal((await app.request('/api/data')).status, 200);
  const site = (await (await app.request('/api/data')).json()).site;
  const put = headers => app.request('/api/data/site', { method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(site) });
  assert.equal((await put({})).status, 403);
  assert.equal((await put({ Origin: app.base })).status, 403);
  assert.equal((await put({ Origin: 'https://evil.test', 'X-CSRF-Token': status.csrf })).status, 403);
  assert.equal((await put({ Origin: app.base, 'X-CSRF-Token': status.csrf })).status, 200);
});

test('sign-in off rejects requests carrying a non-loopback Host header (proxy / tunnel)', async t => {
  const app = await testApp(t, { gas: false });
  const http = require('node:http');
  const get = (host) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port: app.port, path: '/api/data', headers: { Host: host } }, r => { r.resume(); resolve(r.statusCode); }).on('error', reject));
  assert.equal(await get(`localhost:${app.port}`), 200);
  assert.equal(await get('shop.example.test'), 401);
  assert.equal(await get(`localhost:${app.port + 1}`), 401);
});

test('generic draft/publish documents require a registered name', async t => {
  const app = await testApp(t, { gas: false });
  assert.equal((await app.admin('/api/admin/docs/unknown-doc')).status, 404);
});

test('APP_ENV=test allows sign-in off on the exact preview URL only; production forbids it', () => {
  const remote = { APP_ENV: 'test', DASHBOARD_AUTH: 'off', HOST: '0.0.0.0', APP_ORIGIN: 'https://4000--preview.example.test' };
  const c = loadConfig(remote);
  assert.equal(c.authDisabled, true); assert.equal(c.remoteTestMode, true);
  assert.equal(loadConfig({ APP_ENV: 'test' }).remoteTestMode, false); // localhost origin: ordinary local mode
  assert.throws(() => loadConfig({ APP_ENV: 'production', DASHBOARD_AUTH: 'off' }), /production requires/);
  assert.equal(loadConfig({ APP_ENV: 'production', GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y', ADMIN_EMAILS: 'a@b.test' }).dashboardAuth, 'google');
  assert.throws(() => loadConfig({ APP_ENV: 'staging' }), /APP_ENV/);
  assert.throws(() => loadConfig({ DASHBOARD_AUTH: 'off', HOST: '0.0.0.0', APP_ORIGIN: 'https://4000--preview.example.test' }), /APP_ENV=test/);
});

test('APP_ENV=test preview: preview host + matching Origin work, other hosts/origins are refused, banner flag is set', async t => {
  const http = require('node:http');
  const app = await testApp(t, { gas: false, env: { APP_ENV: 'test', APP_ORIGIN: 'https://4000--preview.example.test' } });
  const call = (host, { method = 'GET', path = '/api/auth/status', headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: app.port, path, method, headers: { Host: host, ...headers } }, r => {
      let data = ''; r.on('data', c => (data += c)); r.on('end', () => resolve({ status: r.statusCode, body: data }));
    });
    req.on('error', reject); if (body) req.write(body); req.end();
  });
  const status = JSON.parse((await call('4000--preview.example.test')).body);
  assert.equal(status.authenticated, true); assert.equal(status.testMode, true);
  assert.equal(JSON.parse((await call('evil.example.test')).body).authenticated, false);
  assert.equal((await call('evil.example.test', { path: '/api/data' })).status, 401);
  const site = JSON.parse((await call('4000--preview.example.test', { path: '/api/data' })).body).site;
  const put = (origin) => call('4000--preview.example.test', { method: 'PUT', path: '/api/data/site', body: JSON.stringify(site),
    headers: { 'Content-Type': 'application/json', Origin: origin, 'X-CSRF-Token': status.csrf } });
  assert.equal((await put('https://evil.example.test')).status, 403);
  assert.equal((await put('https://4000--preview.example.test')).status, 200);
});
