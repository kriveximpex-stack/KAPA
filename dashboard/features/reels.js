'use strict';
/*
 * Feature: Instagram Reels Collection.
 * - Store document 'reels' (draft/publish) → public projection site/data/reels.json.
 * - Publishing mirrors reels into the Instagram_Reels sheet (op 'reels.sync') and the section
 *   settings into Website_Settings (key 'reels').
 * - Optional thumbnail lookup through Meta's official instagram_oembed endpoint, only when the
 *   server has META_OEMBED_TOKEN. Instagram pages are never scraped.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { json, error, readJSONBody } = require('../lib/http');

const MAX_ITEMS = 60;
const ID = /^r_[A-Za-z0-9]{10,24}$/;
const REEL_URL = /^https:\/\/(?:www\.)?instagram\.com\/(?:reels?|p|tv)\/([A-Za-z0-9_-]{5,40})\/?(?:\?[^#\s]*)?$/i;
const BOUNDS = { desktop: [2, 6, 4], tablet: [2, 4, 3], mobile: [1, 3, 2] };

const defaults = () => ({
  enabled: false,
  heading: 'Watch our products in action',
  description: 'Short videos of our stationery range – see the quality, colours and packaging before you order.',
  visibleCount: 8,
  columns: { desktop: 4, tablet: 3, mobile: 2 },
  items: [],
});

const newId = () => `r_${randomBytes(12).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, 14).padEnd(14, '0')}`;

function text(value, name, max) {
  if (value == null) value = '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) throw error(400, `${name} is too long or contains invalid characters (maximum ${max} characters).`);
  return value.trim();
}
function int(value, name, [min, max, fallback]) {
  if (value == null || value === '') return fallback;
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isInteger(n) || n < min || n > max) throw error(400, `${name} must be a whole number from ${min} to ${max}.`);
  return n;
}

/** Returns { url, shortcode } in canonical form or throws a friendly 400. */
function normalizeReelUrl(input) {
  const value = typeof input === 'string' ? input.trim() : '';
  const m = value.length <= 300 ? REEL_URL.exec(value) : null;
  if (!m) throw error(400, 'Paste an Instagram reel link such as https://www.instagram.com/reel/ABC123xyz/.');
  return { url: `https://www.instagram.com/reel/${m[1]}/`, shortcode: m[1] };
}

/** Thumbnail: site-relative path (e.g. from /api/upload) or an HTTPS URL without credentials. */
function thumbnail(value) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string' || value.length > 1000 || /[\s"'<>\\()`\x00-\x1f]/.test(value)) throw error(400, 'The thumbnail image path is not valid. Upload the image again.');
  if (/^https:\/\//i.test(value)) {
    let u; try { u = new URL(value); } catch { throw error(400, 'The thumbnail image link is not valid.'); }
    if (u.username || u.password || u.protocol !== 'https:') throw error(400, 'The thumbnail image link is not valid.');
    return value;
  }
  if (value.startsWith('/') || value.includes(':') || value.split('/').includes('..') || value.split('/').some(p => p.startsWith('.'))) throw error(400, 'The thumbnail image path is not valid. Upload the image again.');
  return value;
}

function validate(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw error(400, 'Invalid reels settings.');
  const columns = value.columns && typeof value.columns === 'object' && !Array.isArray(value.columns) ? value.columns : {};
  if (value.enabled != null && typeof value.enabled !== 'boolean') throw error(400, 'The on/off setting is invalid.');
  if (value.items != null && !Array.isArray(value.items)) throw error(400, 'Invalid reel list.');
  const list = value.items || [];
  if (list.length > MAX_ITEMS) throw error(400, `You can add up to ${MAX_ITEMS} reels.`);
  const ids = new Set(), codes = new Set();
  const items = list.map((item, i) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw error(400, `Reel ${i + 1} is invalid.`);
    let id = item.id;
    if (id == null || id === '') id = newId();
    else if (typeof id !== 'string' || !ID.test(id)) throw error(400, `Reel ${i + 1} has an invalid internal ID. Reload the page and try again.`);
    if (ids.has(id)) throw error(400, `Reel ${i + 1} is listed twice.`);
    ids.add(id);
    let norm;
    try { norm = normalizeReelUrl(item.url); } catch (e) { throw error(400, `Reel ${i + 1}: ${e.message}`); }
    if (codes.has(norm.shortcode.toLowerCase())) throw error(400, `Reel ${i + 1} is a duplicate – this Instagram reel is already in the list.`);
    codes.add(norm.shortcode.toLowerCase());
    if (item.active != null && typeof item.active !== 'boolean') throw error(400, `Reel ${i + 1}: the show/hide setting is invalid.`);
    return { id, url: norm.url, shortcode: norm.shortcode, thumbnail: thumbnail(item.thumbnail), caption: text(item.caption, `Reel ${i + 1} caption`, 150), active: item.active !== false };
  });
  return {
    enabled: value.enabled === true,
    heading: text(value.heading, 'Heading', 80),
    description: text(value.description, 'Description', 300),
    visibleCount: int(value.visibleCount, 'Number of reels shown at first', [1, 24, 8]),
    columns: {
      desktop: int(columns.desktop, 'Desktop columns', BOUNDS.desktop),
      tablet: int(columns.tablet, 'Tablet columns', BOUNDS.tablet),
      mobile: int(columns.mobile, 'Mobile columns', BOUNDS.mobile),
    },
    items,
  };
}

/** Public projection: hidden reels and internal flags are removed. */
function project(clean) {
  return {
    enabled: clean.enabled, heading: clean.heading, description: clean.description, visibleCount: clean.visibleCount, columns: { ...clean.columns },
    items: clean.items.filter(r => r.active).map(({ id, url, shortcode, thumbnail: thumb, caption }) => ({ id, url, shortcode, thumbnail: thumb, caption })),
  };
}

async function sync(clean, sheets, actor) {
  const { items, ...settings } = clean;
  await sheets.call('reels.sync', { items: items.map(({ id, url, thumbnail: thumb, caption, active }) => ({ id, url, thumbnail: thumb, caption, active })) }, actor);
  await sheets.call('settings.sync', { key: 'reels', value: settings }, actor);
}

/* ---------- Optional official oEmbed thumbnail lookup ---------- */
const THUMB_HOST = /(^|\.)(cdninstagram\.com|fbcdn\.net)$/i;
const THUMB_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const NO_LOOKUP = 'Automatic thumbnails are not set up. Please upload a custom thumbnail image instead.';
const token = (ctx) => (ctx.options.metaOembedToken ?? process.env.META_OEMBED_TOKEN ?? '').trim();

async function oembed(ctx, url) {
  const key = token(ctx);
  if (!key) return { ok: false, available: false, message: NO_LOOKUP };
  const fetchImpl = ctx.options.fetch || fetch;
  const failed = { ok: false, available: true, message: 'Instagram did not provide a thumbnail for this reel. Please upload a custom thumbnail image instead.' };
  try {
    const q = new URLSearchParams({ url, omitscript: 'true', access_token: key });
    const r = await fetchImpl(`https://graph.facebook.com/instagram_oembed?${q}`, { signal: AbortSignal.timeout(8000), redirect: 'error' });
    if (!r.ok) return failed;
    const data = await r.json();
    const src = typeof data?.thumbnail_url === 'string' ? data.thumbnail_url : '';
    let u; try { u = new URL(src); } catch { return failed; }
    if (u.protocol !== 'https:' || !THUMB_HOST.test(u.hostname)) return failed;
    // Instagram CDN links expire, so keep a local copy like a normal upload.
    const img = await fetchImpl(u.href, { signal: AbortSignal.timeout(8000), redirect: 'error' });
    const type = (img.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!img.ok || !THUMB_TYPES[type] || Number(img.headers.get('content-length') || 0) > 5 * 1024 * 1024) return failed;
    const buf = Buffer.from(await img.arrayBuffer());
    if (!buf.length || buf.length > 5 * 1024 * 1024) return failed;
    const dir = path.join(ctx.siteDir, 'assets', 'images', 'uploads');
    await fs.mkdir(dir, { recursive: true });
    const name = `reel-${normalizeReelUrl(url).shortcode.toLowerCase().replace(/[^a-z0-9]/g, '')}-${Date.now().toString(36)}.${THUMB_TYPES[type]}`;
    await fs.writeFile(path.join(dir, name), buf);
    return { ok: true, available: true, thumbnail: `assets/images/uploads/${name}`, message: 'Thumbnail added from Instagram.' };
  } catch { return failed; } // never echo upstream errors (they could include the request URL with the token)
}

module.exports = {
  normalizeReelUrl, validate, project, defaults,
  register(ctx) {
    ctx.store.register('reels', { defaults, validate, publicFile: 'reels.json', project, sync });
  },
  async adminRoutes(req, res, url, ctx) {
    if (url.pathname === '/api/admin/reels/capabilities' && req.method === 'GET') { json(res, 200, { oembed: !!token(ctx) }); return true; }
    if (url.pathname === '/api/admin/reels/oembed') {
      if (req.method !== 'POST') throw error(405, 'Method not allowed.');
      const body = await readJSONBody(req, 4096);
      const { url: canonical } = normalizeReelUrl(body.url);
      ctx.abuse.limit('reels-oembed', 30, 60000);
      json(res, 200, await oembed(ctx, canonical)); return true;
    }
    return false;
  },
  async publicRoutes() { return false; },
};
