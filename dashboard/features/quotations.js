'use strict';
/*
 * Feature: quotations (docs/pricing-quotations.md).
 * - PRIVATE store document 'quotation-settings' (company block, logo, validity, tax presets, terms, number prefix).
 *   Never published to site/; mirrored to Website_Settings under 'quotation_settings'.
 * - Quotations themselves live in Google Sheets (apps-script/Quotations.gs). Node validates every request strictly,
 *   strips client-side totals and forwards; Apps Script validates again and RECOMPUTES all money in integer paise.
 */
const fs = require('node:fs');
const path = require('node:path');
const { json, error, readJSONBody } = require('../lib/http');
const pricing = require('./pricing');

const MAX_SUBTOTAL_PAISE = 1e13; // ₹1,00,00,00,00,000
const TOO_LARGE = 'The products subtotal is too large (maximum ₹1,00,00,00,00,000). Lower the quantities or prices, or split it into several quotations.';
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const STATUSES = ['Draft', 'Sent', 'Accepted', 'Rejected', 'Expired'];
const QUOTE_ID = /^[A-Z]{1,6}-\d{4}-\d{4,6}$/;
const PRODUCT_ID = /^[A-Za-z0-9_-]{1,100}$/;
const ENQUIRY_ID = /^[A-Za-z0-9_-]{1,120}$/;
const EMAIL = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;
const LOGO = /^assets\/images\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-][A-Za-z0-9._-]{0,120}\.(?:png|jpe?g|webp|svg)$/;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const NOT_READY = 'Quotations are saved in Google Sheets, which is not connected yet (see Integrations). You can still prepare a quotation here and use “Print / Save as PDF”.';

function text(v, max, label, required = false) {
  if (v == null) v = '';
  if (typeof v !== 'string' || v.length > max || CONTROL.test(v)) throw error(400, `${label}: use plain text of at most ${max} characters.`);
  v = v.trim();
  if (required && !v) throw error(400, `${label} is required.`);
  return v;
}
/** Number with at most 2 decimals in [min, max]. */
function amount(v, min, max, message) {
  if (typeof v === 'string' && v.trim() !== '' && /^-?\d+(\.\d+)?$/.test(v.trim())) v = Number(v);
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max || Math.abs(Math.round(v * 100) - v * 100) > 1e-6) throw error(400, message);
  return Math.round(v * 100) / 100;
}
function int(v, min, max, message) {
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) v = Number(v);
  if (!Number.isInteger(v) || v < min || v > max) throw error(400, message);
  return v;
}
function isoDate(v, label) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v) throw error(400, `${label}: choose a valid date.`);
  return v;
}
function party(o, who) {
  if (!isObj(o)) throw error(400, `${who} details are missing.`);
  const email = text(o.email, 200, `${who} email`);
  if (email && !EMAIL.test(email)) throw error(400, `${who} email address is not valid.`);
  return {
    name: text(o.name, 160, `${who} name`, true), company: text(o.company, 160, `${who} company`), address: text(o.address, 500, `${who} address`),
    phone: text(o.phone, 40, `${who} phone`), email, gstin: text(o.gstin, 20, `${who} GSTIN`).toUpperCase(),
  };
}
function taxList(list, label = 'Tax') {
  if (list == null) return [];
  if (!Array.isArray(list) || list.length > 10) throw error(400, 'Up to 10 tax lines are allowed.');
  return list.map((t, i) => {
    if (!isObj(t)) throw error(400, `${label} ${i + 1} is invalid.`);
    return { label: text(t.label, 60, `${label} ${i + 1} name`, true), ratePercent: amount(t.ratePercent, 0, 100, `${label} ${i + 1}: the rate must be between 0 and 100 % (at most 2 decimals).`) };
  });
}

/** Strict quotation validation. Client-sent totals are ignored (never copied). */
function validateQuotation(q) {
  if (!isObj(q)) throw error(400, 'Invalid quotation.');
  const out = {
    enquiryId: text(q.enquiryId, 120, 'Enquiry reference'),
    customer: party(q.customer, 'Customer'),
    company: party(q.company, 'Your company'),
    quotationDate: isoDate(q.quotationDate, 'Quotation date'),
    validityDate: isoDate(q.validityDate, 'Valid until'),
    currency: q.currency == null ? 'INR' : q.currency,
    status: q.status == null ? 'Draft' : q.status,
    notes: text(q.notes, 2000, 'Notes'),
    terms: text(q.terms, 2000, 'Terms and conditions'),
  };
  if (out.enquiryId && !ENQUIRY_ID.test(out.enquiryId)) throw error(400, 'Invalid enquiry reference.');
  if (out.currency !== 'INR') throw error(400, 'Only Indian Rupees (INR) are supported.');
  if (!STATUSES.includes(out.status)) throw error(400, `Status must be one of: ${STATUSES.join(', ')}.`);
  if (out.validityDate < out.quotationDate) throw error(400, '“Valid until” cannot be before the quotation date.');
  if (!Array.isArray(q.items) || !q.items.length) throw error(400, 'Add at least one product line.');
  if (q.items.length > 100) throw error(400, 'A quotation can have at most 100 lines.');
  out.items = q.items.map((it, i) => {
    const n = `Line ${i + 1}`;
    if (!isObj(it)) throw error(400, `${n} is invalid.`);
    const productId = it.productId == null ? '' : it.productId;
    if (typeof productId !== 'string' || (productId && !PRODUCT_ID.test(productId))) throw error(400, `${n}: invalid product.`);
    if (it.unit != null && it.unit !== 'CTN') throw error(400, `${n}: quantities are in cartons (CTN).`);
    return {
      productId, productName: text(it.productName, 200, `${n} product name`, true),
      quantity: int(it.quantity, 1, 1000000, `${n}: quantity must be a whole number of cartons from 1 to 10,00,000.`), unit: 'CTN',
      unitPrice: amount(it.unitPrice, 0, 10000000, `${n}: unit price must be from 0 to 1,00,00,000 with at most 2 decimals.`),
    };
  });
  // Same cap as Quotations.gs (QUOTE_MAX_SUBTOTAL_): keeps every paise sum an exact integer.
  if (out.items.reduce((a, it) => a + it.quantity * Math.round(it.unitPrice * 100), 0) > MAX_SUBTOTAL_PAISE) throw error(400, TOO_LARGE);
  if (q.charges != null && (!Array.isArray(q.charges) || q.charges.length > 20)) throw error(400, 'Up to 20 additional charges are allowed.');
  out.charges = (q.charges || []).map((c, i) => {
    if (!isObj(c)) throw error(400, `Charge ${i + 1} is invalid.`);
    return { label: text(c.label, 80, `Charge ${i + 1} name`, true), amount: amount(c.amount, 0, 10000000, `Charge ${i + 1}: amount must be from 0 to 1,00,00,000 with at most 2 decimals.`) };
  });
  out.taxes = taxList(q.taxes);
  if (q.revision != null) out.revision = int(q.revision, 0, 1e9, 'Invalid revision.');
  return out;
}

/** Same arithmetic as Quotations.gs (integer paise, round-half-up per tax line). Used for tests and display. */
function computeTotals(q) {
  const lines = q.items.map((it) => it.quantity * Math.round(it.unitPrice * 100));
  const subtotal = lines.reduce((a, b) => a + b, 0);
  const charges = (q.charges || []).reduce((a, c) => a + Math.round(c.amount * 100), 0);
  const base = subtotal + charges;
  const taxes = (q.taxes || []).map((t) => { const bp = Math.round(t.ratePercent * 100); return Math.floor(base / 10000) * bp + Math.floor(((base % 10000) * bp + 5000) / 10000); });
  const tax = taxes.reduce((a, b) => a + b, 0);
  return { lines, subtotal, charges, taxes, tax, grand: base + tax };
}

/* ---------------- Quotation settings document ---------------- */
function siteInfo(siteDir) {
  try { return JSON.parse(fs.readFileSync(path.join(siteDir, 'data', 'site.json'), 'utf8')) || {}; } catch { return {}; }
}
function settingsDefaults(siteDir) {
  const s = siteDir ? siteInfo(siteDir) : {};
  const str = (v, max) => (typeof v === 'string' ? v.replace(CONTROL, '').slice(0, max) : '');
  const email = str(s.email, 200);
  return {
    company: { name: str(s.companyName, 160) || 'Your company', address: str(s.address, 500), phone: str(s.phone, 40), email: EMAIL.test(email) ? email : '', gstin: str(s.gstin, 20).toUpperCase() },
    logo: '', validityDays: 15, currency: 'INR', taxes: [], terms: '', prefix: 'Q',
  };
}
function validateSettings(value, siteDir) {
  if (!isObj(value)) throw error(400, 'Invalid quotation settings.');
  const d = settingsDefaults(siteDir);
  const c = value.company == null ? d.company : value.company;
  if (!isObj(c)) throw error(400, 'Company details are missing.');
  const company = party({ ...c, name: c.name == null ? d.company.name : c.name }, 'Company');
  delete company.company;
  if (company.gstin && !/^[0-9A-Z]{15}$/.test(company.gstin)) throw error(400, 'GSTIN must be 15 letters/digits (for example 27ABCDE1234F1Z5), or leave it empty.');
  const logo = value.logo == null ? '' : value.logo;
  if (typeof logo !== 'string' || (logo && (!LOGO.test(logo) || logo.includes('..')))) throw error(400, 'Logo: upload an image (PNG or JPG works best in PDFs).');
  const currency = value.currency == null ? 'INR' : value.currency;
  if (currency !== 'INR') throw error(400, 'Only Indian Rupees (INR) are supported.');
  const prefix = value.prefix == null || value.prefix === '' ? 'Q' : value.prefix;
  if (typeof prefix !== 'string' || !/^[A-Z]{1,6}$/.test(prefix)) throw error(400, 'Quotation number prefix: use 1 to 6 capital letters, for example Q or QT.');
  return {
    company, logo,
    validityDays: int(value.validityDays == null ? 15 : value.validityDays, 1, 365, 'Default validity must be a whole number of days from 1 to 365.'),
    currency, taxes: taxList(value.taxes, 'Tax preset'), terms: text(value.terms, 2000, 'Terms and conditions'), prefix,
  };
}

/* ---------------- Helpers ---------------- */
const todayIST = (offsetDays = 0) => new Date(Date.now() + 5.5 * 3600000 + offsetDays * 86400000).toISOString().slice(0, 10);
function needSheets(ctx) { if (!ctx.sheets?.ready) throw error(503, NOT_READY); }
async function settings(ctx) { return ctx.store.published('quotation-settings'); }
/** The configured enquiry statuses: Apps Script only moves a linked enquiry to 'Quotation Sent' if that status still exists. */
async function enquiryStatuses(ctx) { return (await ctx.store.published('admin-settings')).enquiryStatuses; }

/** PNG/JPEG logo as a data URL for the PDF (SVG/WebP are skipped: the PDF converter may not render them). */
function logoDataUrl(siteDir, rel) {
  if (!rel || !LOGO.test(rel) || rel.includes('..') || !/\.(png|jpe?g)$/i.test(rel)) return '';
  try {
    const root = fs.realpathSync(siteDir), file = fs.realpathSync(path.join(root, rel));
    if (!file.startsWith(root + path.sep)) return '';
    const buf = fs.readFileSync(file);
    if (buf.length > 400 * 1024) return '';
    const png = buf[0] === 0x89 && buf[1] === 0x50, jpg = buf[0] === 0xff && buf[1] === 0xd8;
    return png || jpg ? `data:image/${png ? 'png' : 'jpeg'};base64,${buf.toString('base64')}` : '';
  } catch { return ''; }
}

/** Builds an unsaved quotation draft from an enquiry (+ private prices). */
function draftFromEnquiry(enquiry, cfg, prices, products, formFields = []) {
  const f = isObj(enquiry.fields) ? enquiry.fields : {};
  const s = (v, max) => (typeof v === 'string' ? v.replace(CONTROL, '').trim().slice(0, max) : '');
  // Custom form fields have generated ids (f_xxxxxxxx), so find "Address" / "GSTIN" by label: the label saved with
  // the enquiry (Field Snapshot JSON) first, then the current form. Core fields (city, state, …) are never matched.
  const labels = new Map(formFields.filter(isObj).map((x) => [x.id, x.label]));
  if (isObj(enquiry.fieldSnapshot)) for (const [id, x] of Object.entries(enquiry.fieldSnapshot)) if (isObj(x) && typeof x.label === 'string') labels.set(id, x.label);
  const byLabel = (re, not) => { for (const [id, label] of labels) if (/^f_[a-z0-9]{8}$/.test(id) && typeof label === 'string' && re.test(label) && !(not && not.test(label)) && s(f[id], 500)) return f[id]; return ''; };
  const address = byLabel(/address/i, /e-?mail|web/i), gstin = byLabel(/\bgst(?:in)?\b|\bgst\s*(?:no|number)/i);
  const email = s(f.email, 200);
  const names = new Map(products.map((p) => [p.id, p.name]));
  const missing = [];
  const items = (Array.isArray(enquiry.items) ? enquiry.items : []).slice(0, 100).map((it) => {
    const productId = typeof it.productId === 'string' && PRODUCT_ID.test(it.productId) ? it.productId : '';
    const productName = s(it.productName, 200) || s(names.get(productId), 200) || 'Product';
    const price = productId && prices[productId] ? prices[productId].pricePerCtn : null;
    if (price == null) missing.push(productName);
    return { productId, productName, quantity: Math.min(1000000, Math.max(1, Math.round(Number(it.quantity)) || 1)), unit: 'CTN', unitPrice: price == null ? 0 : price };
  });
  return {
    quotation: {
      enquiryId: s(enquiry.enquiryId, 120),
      customer: { name: s(f.name, 160) || 'Customer', company: s(f.company, 160), address: [address, f.city, f.state, f.pincode].map((v, i) => s(v, i ? 160 : 300)).filter(Boolean).join(', ').slice(0, 500),
        phone: s(f.phone, 40), email: EMAIL.test(email) ? email : '', gstin: s(gstin, 20).toUpperCase() },
      company: { ...cfg.company }, quotationDate: todayIST(), validityDate: todayIST(cfg.validityDays), currency: 'INR', status: 'Draft',
      items, charges: [], taxes: [], notes: '', terms: cfg.terms,
    },
    missingPrices: missing,
  };
}

/* ---------------- Routes ---------------- */
async function adminRoutes(req, res, url, ctx, admin) {
  const p = url.pathname;
  if (!p.startsWith('/api/admin/quotations')) return false;
  const actor = ctx.actor(admin);
  const m = /^\/api\/admin\/quotations(?:\/([A-Z]{1,6}-\d{4}-\d{4,6}))?(?:\/(status|pdf))?$/.exec(p);
  const fe = /^\/api\/admin\/quotations\/from-enquiry\/([^/]+)$/.exec(p);
  if (fe && req.method === 'POST') {
    let id;
    try { id = decodeURIComponent(fe[1]); } catch { id = ''; }
    if (!ENQUIRY_ID.test(id)) throw error(400, 'Invalid enquiry reference.');
    needSheets(ctx);
    const [enquiry, cfg, priced, form] = await Promise.all([ctx.sheets.call('quotations.enquiry', { enquiryId: id }, actor), settings(ctx), ctx.store.published('pricing'), ctx.store.published('form')]);
    json(res, 200, draftFromEnquiry(enquiry, cfg, pricing.privatePrices(priced), pricing.readProducts(ctx.siteDir), (form && form.fields) || []));
    return true;
  }
  if (!m) throw error(404, 'Unknown quotation route.');
  const [, id, action] = m;
  if (!id && !action && req.method === 'GET') {
    needSheets(ctx);
    const q = url.searchParams;
    const status = q.get('status') || '';
    if (status && !STATUSES.includes(status)) throw error(400, 'Unknown status filter.');
    const payload = { q: text(q.get('q'), 100, 'Search'), status, offset: int(q.get('offset') || '0', 0, 1000000, 'Invalid page.'), limit: int(q.get('limit') || '25', 1, 100, 'Invalid page size.') };
    json(res, 200, await ctx.sheets.call('quotations.list', payload, actor)); return true;
  }
  if (!id && !action && req.method === 'POST') {
    const body = await readJSONBody(req, 256 * 1024);
    const quotation = validateQuotation(body.quotation);
    delete quotation.revision;
    needSheets(ctx);
    const cfg = await settings(ctx);
    json(res, 200, await ctx.sheets.call('quotations.save', { quotation, prefix: cfg.prefix, enquiryStatuses: await enquiryStatuses(ctx) }, actor)); return true;
  }
  if (id && !action && req.method === 'GET') { needSheets(ctx); json(res, 200, await ctx.sheets.call('quotations.get', { quotationId: id }, actor)); return true; }
  if (id && !action && req.method === 'PUT') {
    const body = await readJSONBody(req, 256 * 1024);
    const quotation = validateQuotation(body.quotation);
    if (quotation.revision == null) throw error(400, 'Reload the quotation and try again (missing revision).');
    needSheets(ctx);
    const cfg = await settings(ctx);
    json(res, 200, await ctx.sheets.call('quotations.save', { quotation: { ...quotation, quotationId: id }, prefix: cfg.prefix, enquiryStatuses: await enquiryStatuses(ctx) }, actor)); return true;
  }
  if (id && action === 'status' && req.method === 'POST') {
    const body = await readJSONBody(req);
    if (!STATUSES.includes(body.status)) throw error(400, `Status must be one of: ${STATUSES.join(', ')}.`);
    const revision = int(body.revision, 0, 1e9, 'Reload the quotation and try again (missing revision).');
    needSheets(ctx);
    json(res, 200, await ctx.sheets.call('quotations.status', { quotationId: id, status: body.status, revision, enquiryStatuses: await enquiryStatuses(ctx) }, actor)); return true;
  }
  // POST (CSRF + Origin checked): creating the PDF holds the script lock, saves a Drive file and patches the row.
  if (id && action === 'pdf' && req.method === 'POST') {
    needSheets(ctx);
    const cfg = await settings(ctx);
    const r = await ctx.sheets.call('quotations.pdf', { quotationId: id, logo: logoDataUrl(ctx.siteDir, cfg.logo) }, actor, { timeout: 60000 });
    const buf = Buffer.from(String(r?.base64 || ''), 'base64');
    if (buf.subarray(0, 4).toString('latin1') !== '%PDF') throw error(502, 'Google could not create the PDF. Use “Print / Save as PDF” instead.');
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="Quotation-${id}.pdf"`, 'Content-Length': buf.length, 'Cache-Control': 'no-store', 'X-Saved-To-Drive': r.savedToDrive ? '1' : '0' });
    res.end(buf); return true;
  }
  throw error(405, 'Method not allowed.');
}

module.exports = {
  STATUSES, validateQuotation, computeTotals, validateSettings, settingsDefaults, draftFromEnquiry, logoDataUrl,
  register(ctx) {
    ctx.store.register('quotation-settings', {
      defaults: () => settingsDefaults(ctx.siteDir),
      validate: (value) => validateSettings(value, ctx.siteDir),
      sheetsKey: 'quotation_settings',
    });
  },
  adminRoutes,
  async publicRoutes() { return false; },
};
