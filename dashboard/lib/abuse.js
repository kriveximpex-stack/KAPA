'use strict';
const { randomUUID, createHmac } = require('node:crypto');
const { equal } = require('./auth');
const { error } = require('./http');
/** Rate-limit key for a client address: IPv4 as is (IPv4-mapped IPv6 unwrapped), IPv6 by its /64 prefix
 *  (one customer/ISP line usually owns a whole /64, so rotating addresses inside it must not reset limits). */
function ipKey(address) {
  let a = String(address || '').toLowerCase().split('%')[0];
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (mapped) return mapped[1];
  if (!a.includes(':')) return a;
  if (/\d+\.\d+\.\d+\.\d+$/.test(a)) a = a.replace(/[^:]+$/, '0:0'); // embedded IPv4 only affects the low 64 bits
  const [head, tail] = a.split('::');
  const left = head ? head.split(':') : [], right = tail === undefined ? [] : (tail ? tail.split(':') : []);
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map(g => (parseInt(g, 16) || 0).toString(16)).join(':')}::/64`;
}
function createAbuse(secret) {
  // Single-process limits. Use shared edge/storage limits before scaling to multiple instances.
  // One map per key family ("public", "submit", "upload", "login", ...) so flooding one family cannot
  // block another (public traffic never blocks administrator sign-in). A full family evicts its oldest
  // bucket instead of refusing every new client.
  const families = new Map();
  const MAX_PER_FAMILY = 10000;
  function limit(key, max, period) {
    const now = Date.now();
    const family = String(key).split(':')[0];
    if (!families.has(family)) families.set(family, new Map());
    const buckets = families.get(family);
    for (const [k, v] of buckets) if (v.expires <= now) buckets.delete(k);
    if (!buckets.has(key)) {
      if (buckets.size >= MAX_PER_FAMILY) buckets.delete(buckets.keys().next().value);
      buckets.set(key, { count: 0, expires: now + period });
    }
    if (++buckets.get(key).count > max) throw error(429, 'Too many requests. Please try again later.');
  }
  const sign = text => createHmac('sha256', secret).update(text).digest('base64url');
  function challenge() {
    const data = Buffer.from(JSON.stringify({ at: Date.now(), id: randomUUID() })).toString('base64url');
    return `${data}.${sign(data)}`;
  }
  function verify(token, honeypot) {
    if (honeypot || typeof token !== 'string' || token.length > 512) throw error(400, 'Submission verification failed.');
    const [data, signature, extra] = token.split('.');
    if (extra || !data || !equal(signature, sign(data))) throw error(400, 'Submission verification failed.');
    let at;
    try { at = JSON.parse(Buffer.from(data, 'base64url').toString()).at; } catch { /* reject below */ }
    const age = Date.now() - at;
    if (!Number.isFinite(age) || age < 1500 || age > 30 * 60 * 1000) throw error(400, 'Form verification expired or was too fast. Please try again.');
  }
  return { limit, challenge, verify };
}
module.exports = { createAbuse, ipKey };
