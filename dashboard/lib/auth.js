'use strict';
const crypto = require('node:crypto');
const { OAuth2Client } = require('google-auth-library');
const { error } = require('./http');
const random = () => crypto.randomBytes(32).toString('base64url');
const equal = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};
function cookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map(x => x.trim().split('=')).filter(x => x.length === 2));
}
function createAuth(config, google = new OAuth2Client(config.clientId, config.clientSecret, `${config.appOrigin}/auth/callback`)) {
  const sessions = new Map(), attempts = new Map();
  // DASHBOARD_AUTH=off: a single local administrator, accepted only for loopback Host headers so a
  // reverse proxy or port-forwarding URL with a public host name cannot reach the open dashboard.
  const app = new URL(config.appOrigin);
  const ports = [...new Set([app.port || (app.protocol === 'https:' ? '443' : '80'), String(config.port || '')].filter(Boolean))];
  const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]'].flatMap(h => ports.map(p => `${h}:${p}`)));
  const loopbackOrigins = new Set(['localhost', '127.0.0.1', '[::1]'].flatMap(h => ports.map(p => `http://${h}:${p}`)).concat(config.appOrigin));
  const localSession = config.authDisabled ? { sub: 'local-admin', email: config.localAdminEmail, csrf: random(), local: true, testMode: !!config.remoteTestMode, expires: Infinity } : null;
  const fromLoopback = req => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress);
  // APP_ENV=test only: also accept the exact host of APP_ORIGIN (the forwarded preview URL). Any other host name is refused.
  const isLoopback = req => {
    const host = String(req.headers.host || '').toLowerCase();
    if (loopbackHosts.has(host) && (fromLoopback(req) || config.remoteTestMode)) return true; // test mode: proxy may forward Host as localhost
    return !!config.remoteTestMode && host === app.host.toLowerCase();
  };
  const secure = config.appOrigin.startsWith('https:');
  const sessionName = secure ? '__Host-stationery_session' : 'stationery_session';
  const stateName = secure ? '__Host-stationery_oauth' : 'stationery_oauth';
  const cookie = (name, value, seconds) => `${name}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${seconds}${secure ? '; Secure' : ''}`;
  const prune = (map) => { for (const [k, v] of map) if (v.expires <= Date.now()) map.delete(k); };
  function session(req) {
    if (localSession) return isLoopback(req) ? localSession : null;
    prune(sessions);
    const s = sessions.get(cookies(req)[sessionName]);
    return s && config.adminEmails.has(s.email) ? s : null;
  }
  function requireAdmin(req, write = false) {
    const s = session(req);
    if (!s) throw error(401, 'Administrator sign-in required.');
    const originOk = s.local ? loopbackOrigins.has(req.headers.origin) : req.headers.origin === config.appOrigin;
    // Every admin request (GET too): refuse cross-site/same-site browser requests (<img src>, no-cors fetch,
    // a page on another localhost port) and any foreign Origin. Sec-Fetch-Site 'none' = typed URL/bookmark.
    const site = req.headers['sec-fetch-site'];
    if ((site && site !== 'same-origin' && site !== 'none') || (req.headers.origin && !originOk)) {
      throw error(403, 'Request verification failed. Refresh and try again.');
    }
    if (write && (!originOk || !equal(req.headers['x-csrf-token'], s.csrf))) {
      throw error(403, 'Request verification failed. Refresh and try again.');
    }
    return s;
  }
  function begin(req, res) {
    if (localSession) { res.writeHead(302, { Location: '/' }); res.end(); return; }
    if (!config.authReady) throw error(503, 'Administrator sign-in is not configured.');
    prune(attempts);
    if (attempts.size >= 1000) throw error(429, 'Please try signing in later.');
    const state = random(), verifier = random(), nonce = random();
    attempts.set(state, { verifier, nonce, expires: Date.now() + 10 * 60 * 1000 });
    res.setHeader('Set-Cookie', cookie(stateName, state, 600));
    res.writeHead(302, { Location: google.generateAuthUrl({
      scope: ['openid', 'email'], state, nonce,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    }) });
    res.end();
  }
  async function callback(req, res, url) {
    if (localSession) throw error(404, 'Google sign-in is turned off for this dashboard.');
    prune(attempts);
    const state = url.searchParams.get('state'), code = url.searchParams.get('code');
    const attempt = attempts.get(state);
    attempts.delete(state);
    res.setHeader('Set-Cookie', cookie(stateName, '', 0));
    if (!attempt || !equal(state, cookies(req)[stateName]) || !code) throw error(403, 'Sign-in expired or was rejected. Start again.');
    let payload;
    try {
      const { tokens } = await google.getToken({ code, codeVerifier: attempt.verifier });
      const ticket = await google.verifyIdToken({ idToken: tokens.id_token, audience: config.clientId });
      payload = ticket.getPayload();
    } catch { throw error(403, 'Google sign-in could not be verified.'); }
    const email = String(payload?.email || '').toLowerCase();
    if (!payload?.sub || payload.email_verified !== true || !equal(payload.nonce, attempt.nonce) || !config.adminEmails.has(email)) {
      throw error(403, 'This Google account is not an authorized administrator.');
    }
    prune(sessions);
    if (sessions.size >= 1000) throw error(503, 'Too many active sessions.');
    // Rotate the session on each login; no OAuth tokens are sent to the browser.
    sessions.delete(cookies(req)[sessionName]);
    const id = random();
    sessions.set(id, { sub: payload.sub, email, csrf: random(), expires: Date.now() + 8 * 3600 * 1000 });
    res.setHeader('Set-Cookie', [cookie(stateName, '', 0), cookie(sessionName, id, 8 * 3600)]);
    res.writeHead(302, { Location: '/' }); res.end();
  }
  function logout(req, res) {
    requireAdmin(req, true);
    if (localSession) return; // Nothing to revoke while sign-in is off.
    sessions.delete(cookies(req)[sessionName]);
    res.setHeader('Set-Cookie', cookie(sessionName, '', 0));
  }
  return { session, requireAdmin, begin, callback, logout, mode: localSession ? 'off' : 'google' };
}
module.exports = { createAuth, equal };
