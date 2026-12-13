'use strict';
const { error } = require('./http');
const ID = /^[A-Za-z0-9_-]{1,100}$/;
function text(value, name, max, required = false) {
  if (value == null) value = '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) throw error(400, `${name} is invalid or too long.`);
  value = value.trim();
  if (required && !value) throw error(400, `${name} is required.`);
  return value;
}
// Field rules shared with site/assets/js/enquiry.js (keep both identical).
const PATTERNS = {
  email: /^[^\s@?&%#]+@[^\s@.?&%#]+(?:\.[^\s@.?&%#]+)+$/,
  indian_mobile: /^(?:\+91|91|0)?[6-9]\d{9}$/,
  international_phone: /^\+\d{8,15}$/,
  phone: /^\+?\d{6,15}$/,
  indian_pincode: /^[1-9][0-9]{5}$/,
  number: /^-?\d+(?:\.\d+)?$/,
};
const DEFAULT_MAX = { text: 200, textarea: 4000, email: 254, phone: 20 };
/** Validates one customer value against a published field. Returns the normalized value ('' / null / false when empty). */
function checkField(field, raw) {
  const label = field.label;
  if (field.type === 'checkbox') {
    if (raw !== undefined && raw !== null && typeof raw !== 'boolean') throw error(400, `${label}: invalid value.`);
    if (field.required && raw !== true) throw error(400, `${label} must be ticked.`);
    return raw === true;
  }
  if (field.type === 'number') {
    if (raw === undefined || raw === null || raw === '') { if (field.required) throw error(400, `${label} is required.`); return null; }
    const s = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
    if (!PATTERNS.number.test(s) || s.length > 30) throw error(400, `${label} must be a number.`);
    const n = Number(s);
    if (field.min != null && n < field.min) throw error(400, `${label} must be at least ${field.min}.`);
    if (field.max != null && n > field.max) throw error(400, `${label} must be at most ${field.max}.`);
    return n;
  }
  if (raw == null) raw = '';
  const max = field.maxLength || DEFAULT_MAX[field.type] || 200;
  if (typeof raw !== 'string' || raw.length > 4000 || (field.type === 'textarea' ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(raw)) throw error(400, `${label} is invalid.`);
  let v = raw.trim();
  if (!v) { if (field.required) throw error(400, `${label} is required.`); return ''; }
  if (v.length > max) throw error(400, `${label} must be at most ${max} characters.`);
  if (field.minLength && v.length < field.minLength) throw error(400, `${label} must be at least ${field.minLength} characters.`);
  if (field.type === 'dropdown') { if (!field.options.includes(v)) throw error(400, `Choose a valid option for ${label}.`); return v; }
  const rule = field.type === 'email' ? 'email' : field.validation || (field.type === 'phone' ? 'phone' : '');
  if (rule === 'email') { v = v.toLowerCase(); if (!PATTERNS.email.test(v)) throw error(400, `Enter a valid email address for ${label}.`); }
  if (['indian_mobile', 'international_phone', 'phone'].includes(rule)) {
    v = v.replace(/[\s()-]/g, '');
    if (!PATTERNS[rule].test(v)) throw error(400, rule === 'indian_mobile' ? `Enter a valid 10-digit Indian mobile number for ${label}.` : rule === 'international_phone' ? `Enter ${label} in international format, e.g. +14155550123.` : `Enter a valid phone number for ${label}.`);
  }
  if (rule === 'indian_pincode') { v = v.replace(/\s/g, ''); if (!PATTERNS.indian_pincode.test(v)) throw error(400, `Enter a valid 6-digit PIN code for ${label}.`); }
  return v;
}
/**
 * Validates a public submission against the PUBLISHED form. Never trusts client labels, product names, prices or snapshots.
 * Returns { submissionKey, formVersion, fields, fieldSnapshot, items, attachmentCount, attachments } (attachments = upload ids, not forwarded).
 */
function validateEnquiry(body, products, form = require('../features/enquiry-form').project(require('../features/enquiry-form').defaultForm()), options = {}) {
  if (!/^[a-f0-9-]{36}$/i.test(body.submissionKey || '')) throw error(400, 'Invalid submission key.');
  if (body.formVersion !== form.version) throw Object.assign(error(409, 'The enquiry form has been updated. Please check the form and submit again – your details have been kept.'), { code: 'FORM_OUTDATED' });
  const input = body.fields;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw error(400, 'Customer details are required.');
  const active = form.fields.filter(f => f.active !== false && !f.archived);
  const byId = new Map(active.map(f => [f.id, f]));
  for (const key of Object.keys(input)) if (!byId.has(key) || byId.get(key).type === 'file') throw error(400, 'The enquiry contains an unknown field. Please refresh the page.');
  const fields = {}, fieldSnapshot = {};
  for (const f of active) {
    if (f.type === 'file') continue;
    const value = checkField(f, input[f.id]);
    if (value === '' || value === null) continue;
    fields[f.id] = value; fieldSnapshot[f.id] = { label: f.label, type: f.type };
  }
  if (!fields.name) throw error(400, 'Your name is required.');
  if (form.requireContact !== false && !fields.email && !fields.phone) throw error(400, 'Provide an email address or mobile number.');
  const attachments = body.attachments == null ? [] : body.attachments;
  if (!Array.isArray(attachments) || attachments.length > 10 || attachments.some(a => typeof a !== 'string' || !ID.test(a)) || new Set(attachments).size !== attachments.length) throw error(400, 'Invalid attachments.');
  const fileField = active.find(f => f.type === 'file');
  if (attachments.length && (!fileField || !options.uploadsEnabled)) throw error(400, 'File uploads are not available. Please remove the files and try again.');
  if (fileField && fileField.required && options.uploadsEnabled && !attachments.length) throw error(400, `${fileField.label} is required.`);
  if (fileField && attachments.length) fieldSnapshot[fileField.id] = { label: fileField.label, type: 'file' };
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 100) throw error(400, 'Select between 1 and 100 products.');
  const seen = new Set();
  const items = body.items.map(item => {
    const product = products.find(p => p.id === item?.productId && p.active !== false);
    if (!product || !ID.test(product.id) || seen.has(product.id)) throw error(400, 'The enquiry contains an unavailable or duplicate product.');
    seen.add(product.id);
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 1000000) throw error(400, 'Quantities must be whole cartons (CTN) between 1 and 1,000,000.');
    return { productId: product.id, productName: text(product.name, 'Product name', 200, true), quantity: item.quantity, unit: 'CTN', notes: text(item.notes, 'Product notes', 500) };
  });
  // Do not accept client-supplied prices, names, field snapshots, status, timestamps or Drive IDs.
  return { submissionKey: body.submissionKey, formVersion: form.version, fields, fieldSnapshot, items, attachmentCount: attachments.length, attachments };
}
function safeUrl(value, link = false) {
  if (!value) return true;
  if (typeof value !== 'string' || value.length > 2000 || /[\s"'<>\\()\x00-\x1f]/.test(value)) return false;
  if (/^https:\/\//i.test(value)) { try { const u = new URL(value); return !u.username && !u.password; } catch { return false; } }
  if (link && value.startsWith('#')) return true;
  return !value.startsWith('/') && !value.includes(':') && !value.split('/').includes('..');
}
function validateContent(name, value) {
  if (name === 'integration') {
    if (!value || typeof value.apiBaseUrl !== 'string' || Object.keys(value).some(k => k !== 'apiBaseUrl')) throw error(400, 'Invalid API configuration.');
    if (value.apiBaseUrl) {
      try { const u = new URL(value.apiBaseUrl); if (u.origin !== value.apiBaseUrl || (u.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))) throw new Error(); }
      catch { throw error(400, 'Use an HTTPS API origin without a path.'); }
    }
    return;
  }
  if (name === 'site') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw error(400, 'Invalid company details.');
    text(value.companyName, 'Company name', 200, true);
    if (value.highlights != null && (!Array.isArray(value.highlights) || value.highlights.length > 50 || value.highlights.some(h => !h || typeof h.title !== 'string' || typeof h.text !== 'string'))) throw error(400, 'Invalid highlights.');
    return;
  }
  if (!Array.isArray(value) || value.length > 5000) throw error(400, 'Invalid content collection.');
  const ids = new Set();
  for (const item of value) {
    if (!item || !ID.test(item.id) || ids.has(item.id)) throw error(400, 'Content IDs must be valid and unique.');
    ids.add(item.id);
    text(item.name || item.title, 'Name/title', 200, true);
    if (!safeUrl(item.image) || !safeUrl(item.ctaLink, true)) throw error(400, 'Use a safe relative path or HTTPS URL.');
  }
}
module.exports = { validateEnquiry, validateContent, checkField, PATTERNS };
