'use strict';
/*
 * Draft / publish store for dashboard-managed configuration documents (form fields, reels,
 * theme, website settings, pricing, admin settings).
 *
 * - Drafts and the full published copy live in dashboard/private/ (git-ignored, never published).
 * - Publishing writes an optional PUBLIC projection to site/data/<publicFile> so the static
 *   website (GitHub Pages) reflects it, then mirrors the document into Google Sheets when configured.
 * - Private values (e.g. hidden prices) must be removed by the document's project() function.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { error } = require('./http');

async function readJSONFile(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return undefined; throw e; }
}
async function writeJSONFile(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, file);
}
async function writeTextFile(file, text) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, text, 'utf8');
  await fs.rename(tmp, file);
}

function createStore({ siteDir, privateDir, sheets }) {
  const docs = new Map();
  const file = (kind, name) => path.join(privateDir, kind, `${name}.json`);
  const chains = new Map(); // serialize writes per document
  const serial = (name, fn) => { const next = (chains.get(name) || Promise.resolve()).then(fn, fn); chains.set(name, next.catch(() => {})); return next; };

  /**
   * def: {
   *   defaults(): value                     – initial document
   *   validate(value, ctx): clean value      – throw error(400, msg) for invalid input
   *   publicFile?: 'theme.json'              – written under site/data when published
   *   project?(clean): public value          – public projection (defaults to clean)
   *   onPublish?(clean, { siteDir, writeText, writeJSON }) – extra public artefacts (e.g. theme.css)
   *   sync?(clean, sheets, actor)            – mirror to Google Sheets (default: settings.sync by key)
   *   sheetsKey?: string                     – Website_Settings key for the default sync (false = no sync)
   * }
   */
  function register(name, def) {
    if (!/^[a-z][a-z0-9-]{0,40}$/.test(name)) throw new Error(`Invalid document name ${name}`);
    if (docs.has(name)) throw new Error(`Document ${name} registered twice`);
    docs.set(name, def);
  }
  const def = (name) => { const d = docs.get(name); if (!d) throw error(404, 'Unknown settings document.'); return d; };

  async function published(name) {
    const d = def(name);
    const priv = await readJSONFile(file('published', name));
    if (priv !== undefined) return priv;
    // Fresh checkout: fall back to the public file, then defaults.
    if (d.publicFile) { const pub = await readJSONFile(path.join(siteDir, 'data', d.publicFile)); if (pub !== undefined) { try { return d.validate(pub, { fromPublic: true }); } catch { /* fall through */ } } }
    return d.defaults();
  }
  async function get(name) {
    const pub = await published(name);
    const draft = await readJSONFile(file('drafts', name));
    const meta = (await readJSONFile(file('meta', name))) || {};
    return { name, published: pub, draft: draft === undefined ? null : draft, hasDraft: draft !== undefined, publishedAt: meta.publishedAt || null, sync: meta.sync || null, defaults: def(name).defaults() };
  }
  function saveDraft(name, value, ctx = {}) {
    return serial(name, async () => { const clean = def(name).validate(value, { draft: true, ...ctx }); await writeJSONFile(file('drafts', name), clean); return clean; });
  }
  function discardDraft(name) {
    return serial(name, async () => { def(name); await fs.rm(file('drafts', name), { force: true }); });
  }
  function resetDraft(name) {
    return serial(name, async () => { const d = def(name); const clean = d.validate(d.defaults(), {}); await writeJSONFile(file('drafts', name), clean); return clean; });
  }
  /** Publishes `value` (or the saved draft) and mirrors it to Sheets. Returns { published, sync }. */
  function publish(name, actor, value, ctx = {}) {
    return serial(name, async () => {
      const d = def(name);
      let source = value;
      if (source === undefined) source = await readJSONFile(file('drafts', name));
      if (source === undefined) source = await published(name);
      const clean = d.validate(source, { publish: true, ...ctx });
      await writeJSONFile(file('published', name), clean);
      if (d.publicFile) await writeJSONFile(path.join(siteDir, 'data', d.publicFile), d.project ? d.project(clean) : clean);
      if (d.onPublish) await d.onPublish(clean, { siteDir, writeText: (rel, text) => writeTextFile(path.join(siteDir, rel), text), writeJSON: (rel, v) => writeJSONFile(path.join(siteDir, rel), v) });
      await fs.rm(file('drafts', name), { force: true });
      const sync = await mirror(name, clean, actor);
      await writeJSONFile(file('meta', name), { publishedAt: new Date().toISOString(), publishedBy: actor?.email || null, sync });
      return { published: clean, sync };
    });
  }
  /**
   * Rewrites the public projection from the current published copy without publishing anything new.
   * Used when an input of project() changes (e.g. products hidden or deleted → their prices must leave pricing.json).
   * Only touches the public file when it already exists or a published copy exists.
   */
  function reproject(name) {
    return serial(name, async () => {
      const d = def(name);
      if (!d.publicFile || !d.project) return;
      const target = path.join(siteDir, 'data', d.publicFile);
      const priv = await readJSONFile(file('published', name));
      if (priv === undefined && (await readJSONFile(target)) === undefined) return;
      await writeJSONFile(target, d.project(await published(name)));
    });
  }
  async function mirror(name, clean, actor) {
    const d = def(name);
    if (d.sheetsKey === false && !d.sync) return { ok: true, skipped: true, message: 'Not stored in Google Sheets.' };
    if (!sheets?.ready) return { ok: false, skipped: true, message: 'Saved on this computer. Google Sheets is not configured, so no copy was stored there.' };
    try {
      if (d.sync) await d.sync(clean, sheets, actor);
      else await sheets.call('settings.sync', { key: d.sheetsKey || name, value: clean }, actor);
      return { ok: true, message: 'Published and copied to Google Sheets.' };
    } catch (e) {
      return { ok: false, message: `Published on the website files, but the Google Sheets copy failed: ${e.status ? e.message : 'unknown error'}` };
    }
  }
  return { register, get, published, saveDraft, discardDraft, resetDraft, publish, reproject, names: () => [...docs.keys()] };
}
module.exports = { createStore, readJSONFile, writeJSONFile, writeTextFile };
