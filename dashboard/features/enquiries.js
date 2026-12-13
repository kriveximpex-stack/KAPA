'use strict';
/*
 * Feature: enquiry management + dashboard overview (docs/enquiries.md).
 * - Private store document 'admin-settings' { enquiryStatuses } (no public file; mirrored to Website_Settings 'admin_settings').
 * - Admin routes: list / get / update enquiries, CSV export and the overview summary. Data lives in Google Sheets and is read
 *   through Apps Script (enquiries.list/get/update/stats in apps-script/Enquiries.gs). Nothing here is ever published.
 */
const { json, error, readJSONBody } = require('../lib/http');
const { checkField } = require('../lib/validation');

const DEFAULT_STATUSES = ['New', 'Contacted', 'Quotation Sent', 'Negotiation', 'Converted', 'Closed'];
const ENQUIRY_ID = /^[A-Za-z0-9_-]{1,120}$/;
const FIELD_ID = /^(?:[a-z]{1,20}|f_[a-z0-9]{8})$/;
const CORE_ORDER = ['name', 'company', 'email', 'phone', 'pincode', 'city', 'state', 'message'];
const SORTS = ['date', 'name', 'company', 'status'];
const CONTROL = /[\u0000-\u001f\u007f]/;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/* ---------------- admin-settings document ---------------- */
function validateAdminSettings(value) {
  if (!isObj(value)) throw error(400, 'Invalid settings.');
  const list = value.enquiryStatuses;
  if (!Array.isArray(list) || list.length < 1 || list.length > 20) throw error(400, 'Keep between 1 and 20 enquiry statuses.');
  const seen = new Set();
  const statuses = list.map((s, i) => {
    if (typeof s !== 'string' || CONTROL.test(s)) throw error(400, `Status ${i + 1} is not valid.`);
    const v = s.trim().replace(/\s+/g, ' ');
    if (!v) throw error(400, `Status ${i + 1} is empty. Type a name or remove it.`);
    if (v.length > 40) throw error(400, `"${v.slice(0, 40)}…" is too long (maximum 40 characters).`);
    if (seen.has(v.toLowerCase())) throw error(400, `"${v}" is listed twice. Each status must be different.`);
    seen.add(v.toLowerCase());
    return v;
  });
  if (statuses[0] !== 'New') throw error(400, '"New" must stay as the first status – new enquiries always start as "New".');
  return { enquiryStatuses: statuses };
}
async function statuses(ctx) { return (await ctx.store.published('admin-settings')).enquiryStatuses; }

/* ---------------- input checks ---------------- */
function text(v, name, max) {
  if (v == null) return '';
  if (typeof v !== 'string' || v.length > max || CONTROL.test(v)) throw error(400, `${name} is too long or contains invalid characters.`);
  return v.trim();
}
function intParam(v, name, min, max, fallback) {
  if (v == null || v === '') return fallback;
  if (!/^\d{1,9}$/.test(v) || Number(v) < min || Number(v) > max) throw error(400, `${name} must be a whole number from ${min} to ${max}.`);
  return Number(v);
}
function dateParam(v, name) {
  if (!v) return '';
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(v) ? !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) : /^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})$/.test(v) && !Number.isNaN(Date.parse(v));
  if (!ok || v.length > 40) throw error(400, `${name} is not a valid date.`);
  return v;
}
/** Query string → Apps Script enquiries.list payload. */
function listQuery(params, { exporting = false } = {}) {
  const sort = params.get('sort') || 'date';
  const dir = params.get('dir') || (sort === 'date' ? 'desc' : 'asc');
  if (!SORTS.includes(sort) || !['asc', 'desc'].includes(dir)) throw error(400, 'Unknown sort order.');
  const payload = {
    q: text(params.get('q'), 'Search', 100), status: text(params.get('status'), 'Status filter', 40),
    from: dateParam(params.get('from'), 'From date'), to: dateParam(params.get('to'), 'To date'), sort, dir,
    offset: exporting ? 0 : intParam(params.get('offset'), 'Page', 0, 1000000, 0),
    limit: exporting ? 5000 : intParam(params.get('limit'), 'Page size', 1, 100, 25),
  };
  if (payload.from && payload.to && Date.parse(payload.from.length === 10 ? `${payload.from}T00:00:00Z` : payload.from) > Date.parse(payload.to.length === 10 ? `${payload.to}T23:59:59Z` : payload.to)) throw error(400, 'The "from" date must be before the "to" date.');
  if (exporting) payload.export = true;
  return payload;
}

/** Validates an admin edit of customer details with the same rules as the public form (published field definitions). */
async function cleanFieldEdits(ctx, input) {
  if (!isObj(input)) throw error(400, 'Customer details are invalid.');
  const keys = Object.keys(input);
  if (!keys.length || keys.length > 60) throw error(400, 'Change at least one customer detail.');
  const form = await ctx.store.published('form');
  const defs = new Map((form.fields || []).map((f) => [f.id, f]));
  const out = {};
  for (const id of keys) {
    if (!FIELD_ID.test(id)) throw error(400, 'The edit contains an unknown field. Reload and try again.');
    const raw = input[id];
    const f = defs.get(id);
    if (f && f.type === 'file') throw error(400, 'Files cannot be edited here.');
    // Admin edits may clear optional values, and old dropdown answers stay editable as text.
    const def = f
      ? { ...f, required: id === 'name', type: f.type === 'dropdown' ? 'text' : f.type, maxLength: f.type === 'dropdown' ? 200 : f.maxLength, minLength: null }
      : { id, label: id, type: typeof raw === 'boolean' ? 'checkbox' : typeof raw === 'number' ? 'number' : 'textarea', required: id === 'name', maxLength: 4000 };
    if (CORE_ORDER.includes(id) && typeof raw !== 'string') throw error(400, `${def.label}: enter text.`);
    let v = checkField(def, raw);
    if (v === null) v = '';
    if (id === 'phone' && v && !/^(?:(?:\+91|91|0)?[6-9]\d{9}|\+\d{8,15})$/.test(v)) throw error(400, `Enter a valid 10-digit Indian mobile number or an international number starting with + for ${def.label}.`);
    out[id] = v;
  }
  return out;
}

/* ---------------- CSV ---------------- */
/** RFC 4180 quoting + spreadsheet formula safety (prefix ' for leading = + - @ tab CR). */
function csvCell(value) {
  let s = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s) || /^[\s\uFEFF]+[=+\-@]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}
const csvValue = (v) => (v === true ? 'Yes' : v === false ? 'No' : v == null ? '' : String(v));
function enquiriesCsv(list) {
  // Dynamic columns: union of every enquiry's own snapshot, keyed by stable field id (newest enquiry's label wins).
  const cols = new Map();
  const byDate = [...list].sort((a, b) => (Date.parse(b.submittedAt) || 0) - (Date.parse(a.submittedAt) || 0));
  for (const e of byDate) {
    for (const [id, s] of Object.entries(e.fieldSnapshot || {})) {
      if (!s || s.type === 'file' || cols.has(id)) continue;
      cols.set(id, String(s.label || id));
    }
    for (const id of Object.keys(e.fields || {})) if (!cols.has(id)) cols.set(id, id);
  }
  const ids = [...cols.keys()].sort((a, b) => {
    const ia = CORE_ORDER.indexOf(a), ib = CORE_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  const labels = ids.map((id) => cols.get(id));
  const header = ['Enquiry ID', 'Submitted', 'Status', ...labels.map((l, i) => (labels.indexOf(l) !== i || labels.lastIndexOf(l) !== i ? `${l} (${ids[i]})` : l)),
    'Products', 'Total CTN', 'Attachments', 'Form version', 'Last updated'];
  const lines = [header];
  for (const e of list) {
    const items = e.items || [];
    lines.push([e.enquiryId, e.submittedAt, e.status, ...ids.map((id) => csvValue(e.fields?.[id])),
      items.map((i) => `${i.productName} x${i.quantity} ${i.unit || 'CTN'}`).join('; '), items.reduce((s, i) => s + (Number(i.quantity) || 0), 0),
      (e.attachments || []).map((a) => a.fileName).join('; '), e.formVersion, e.lastUpdated]);
  }
  return '\uFEFF' + lines.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/* ---------------- overview ---------------- */
async function overview(ctx, actor) {
  const safe = async (fn, fallback = null) => { try { return await fn(); } catch { return fallback; } };
  const [form, theme, reels, pricing, website] = await Promise.all(['form', 'theme', 'reels', 'pricing', 'website'].map((n) => safe(() => ctx.store.get(n))));
  const out = {
    sheetsConfigured: !!ctx.sheets?.ready,
    uploadsEnabled: !!ctx.features.attachments?.uploadsEnabled?.(ctx),
    stats: null, statsError: null,
    form: form ? { version: form.published?.version || 1, published: !!form.publishedAt, hasDraft: form.hasDraft } : null,
    theme: theme ? { published: !!theme.publishedAt, hasDraft: theme.hasDraft } : null,
    website: website ? { published: !!website.publishedAt } : null,
    reels: reels ? { count: (reels.published?.items || []).filter((r) => r.active !== false).length, enabled: !!reels.published?.enabled } : null,
    pricing: pricing ? { enabled: !!pricing.published?.enabled, publicVisible: !!pricing.published?.publicVisible, priced: Object.values(pricing.published?.items || {}).filter((i) => i && i.enabled !== false && i.pricePerCtn != null).length } : null,
  };
  if (out.sheetsConfigured) {
    try { out.stats = await ctx.sheets.call('enquiries.stats', {}, actor); }
    catch (e) { out.statsError = e.status ? e.message : 'Google Sheets could not be reached.'; }
  }
  return out;
}

function needSheets(ctx, res) {
  if (ctx.sheets?.ready) return true;
  json(res, 503, { error: 'Google Sheets is not connected yet, so enquiries cannot be shown. Open Integrations to set it up.', code: 'SHEETS_NOT_CONFIGURED' });
  return false;
}

async function adminRoutes(req, res, url, ctx, admin) {
  const p = url.pathname;
  if (p === '/api/admin/overview' && req.method === 'GET') { json(res, 200, await overview(ctx, ctx.actor(admin))); return true; }
  if (!p.startsWith('/api/admin/enquiries')) return false;
  const actor = ctx.actor(admin);
  if (p === '/api/admin/enquiries' && req.method === 'GET') {
    const payload = listQuery(url.searchParams);
    if (!needSheets(ctx, res)) return true;
    json(res, 200, { ...(await ctx.sheets.call('enquiries.list', payload, actor)), statuses: await statuses(ctx) });
    return true;
  }
  if (p === '/api/admin/enquiries/export.csv' && req.method === 'GET') {
    const payload = listQuery(url.searchParams, { exporting: true });
    if (!needSheets(ctx, res)) return true;
    const data = await ctx.sheets.call('enquiries.list', payload, actor, { timeout: 60000 });
    const body = Buffer.from(enquiriesCsv(data.enquiries || []), 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="enquiries-${new Date().toISOString().slice(0, 10)}.csv"`,
      'Content-Length': body.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(body);
    return true;
  }
  const m = /^\/api\/admin\/enquiries\/([^/]+)$/.exec(p);
  if (!m) throw error(404, 'Unknown enquiries route.');
  let id;
  try { id = decodeURIComponent(m[1]); } catch { id = ''; }
  if (!ENQUIRY_ID.test(id)) throw error(400, 'Invalid enquiry reference.');
  if (req.method === 'GET') {
    if (!needSheets(ctx, res)) return true;
    json(res, 200, { enquiry: await ctx.sheets.call('enquiries.get', { enquiryId: id }, actor), statuses: await statuses(ctx) });
    return true;
  }
  if (req.method === 'PATCH') {
    const body = await readJSONBody(req, 128 * 1024);
    if (!Number.isSafeInteger(body.revision) || body.revision < 1) throw error(400, 'Reload the enquiry and try again (missing revision).');
    if (body.status === undefined && body.fields === undefined) throw error(400, 'Nothing to change.');
    const payload = { enquiryId: id, revision: body.revision };
    if (body.status !== undefined) {
      const list = await statuses(ctx);
      const status = text(body.status, 'Status', 40);
      if (!status) throw error(400, 'Choose a status.');
      payload.status = status; payload.statuses = list;
      if (!list.includes(status)) throw error(400, `Choose one of: ${list.join(', ')}.`);
    }
    if (body.fields !== undefined) payload.fields = await cleanFieldEdits(ctx, body.fields);
    if (!needSheets(ctx, res)) return true;
    let enquiry;
    try { enquiry = await ctx.sheets.call('enquiries.update', payload, actor); }
    catch (e) {
      if (e.status === 409) throw error(409, 'This enquiry was changed elsewhere (in another tab or in Google Sheets). Reload it, then make your change again.');
      if (e.status === 400) throw error(400, 'Google Sheets rejected the change. Check the values and try again.');
      throw e;
    }
    json(res, 200, { enquiry });
    return true;
  }
  throw error(405, 'Method not allowed.');
}

module.exports = {
  DEFAULT_STATUSES, validateAdminSettings, enquiriesCsv, csvCell, listQuery,
  register(ctx) {
    ctx.store.register('admin-settings', {
      defaults: () => ({ enquiryStatuses: [...DEFAULT_STATUSES] }),
      validate: (value) => validateAdminSettings(value),
      sheetsKey: 'admin_settings',
    });
  },
  adminRoutes,
  async publicRoutes() { return false; },
};
