'use strict';
/*
 * Feature: dynamic enquiry form (Dashboard → Enquiry Form Settings).
 * Store document 'form' → private full copy + public projection site/data/form.json + Enquiry_Fields rows (op 'form.sync').
 * Field ids are stable and chosen by the server ('f_' + 8 base36) so renaming a field never breaks old enquiries.
 */
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { error } = require('../lib/http');

const TYPES = ['text', 'number', 'email', 'phone', 'dropdown', 'checkbox', 'textarea', 'file'];
const RULES = { '': TYPES, email: ['email', 'text'], indian_mobile: ['phone', 'text'], international_phone: ['phone', 'text'], indian_pincode: ['text'] };
const LENGTH_TYPES = ['text', 'textarea', 'email', 'phone'];
const INDIAN_STATES = ['Andaman and Nicobar Islands', 'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chandigarh', 'Chhattisgarh',
  'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jammu and Kashmir', 'Jharkhand', 'Karnataka',
  'Kerala', 'Ladakh', 'Lakshadweep', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Puducherry', 'Punjab',
  'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal'];
// Core fields map to fixed Enquiries columns. types/rules = what the owner may choose for them.
const CORE = {
  name: { label: 'Your name', type: 'text', types: ['text'], required: true, maxLength: 150 },
  company: { label: 'Company name', type: 'text', types: ['text'], maxLength: 200 },
  email: { label: 'Email address', type: 'email', types: ['email'], rules: ['email'], validation: 'email', maxLength: 254 },
  phone: { label: 'Mobile number', type: 'phone', types: ['phone'], rules: ['indian_mobile', 'international_phone'], validation: 'indian_mobile', maxLength: 20 },
  pincode: { label: 'PIN code', type: 'text', types: ['text'], rules: ['indian_pincode'], validation: 'indian_pincode', maxLength: 10 },
  city: { label: 'City', type: 'text', types: ['text', 'dropdown'], maxLength: 100 },
  state: { label: 'State', type: 'dropdown', types: ['dropdown', 'text'], options: INDIAN_STATES },
  message: { label: 'Requirements / notes', type: 'textarea', types: ['textarea', 'text'], maxLength: 4000, placeholder: 'Delivery timeline, branding, packing, etc.' },
  attachments: { label: 'Reference images or PDF', type: 'file', types: ['file'], help: 'Optional. Photos or PDFs of the products you need.' },
};
const blankField = (id, i) => ({ id, label: '', type: 'text', required: false, validation: '', order: i, active: true, options: [], placeholder: '', help: '', minLength: null, maxLength: null, min: null, max: null, core: false });

function defaultForm() {
  return {
    version: 1, requireContact: true,
    fields: Object.entries(CORE).map(([id, c], i) => ({ ...blankField(id, i), label: c.label, type: c.type, required: !!c.required, validation: c.validation || '',
      options: c.options ? [...c.options] : [], placeholder: c.placeholder || '', help: c.help || '', maxLength: c.maxLength ?? null, core: true })),
  };
}

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
function str(v, name, max) {
  if (v == null) v = '';
  if (typeof v !== 'string' || v.length > max || /[\u0000-\u001f\u007f]/.test(v)) throw error(400, `${name} is invalid or longer than ${max} characters.`);
  return v.trim();
}
function bool(v, name, fallback) {
  if (v === undefined) return fallback;
  if (typeof v !== 'boolean') throw error(400, `${name} must be on or off.`);
  return v;
}
function num(v, name, { min, max, integer }) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max || (integer && !Number.isInteger(v))) throw error(400, `${name} must be ${integer ? 'a whole number' : 'a number'} between ${min} and ${max}.`);
  return v;
}

function cleanField(f, id, core, label) {
  const type = f.type;
  if (!TYPES.includes(type)) throw error(400, `"${label}" has an unknown field type.`);
  if (core && !core.types.includes(type)) throw error(400, `"${label}" is a built-in field and must stay a ${core.types.join(' or ')} field.`);
  let validation = f.validation == null ? '' : f.validation;
  if (typeof validation !== 'string' || !Object.hasOwn(RULES, validation)) throw error(400, `"${label}" has an unknown validation rule.`);
  if (type === 'email') validation = 'email';
  if (!RULES[validation].includes(type)) throw error(400, `The validation rule chosen for "${label}" does not fit a ${type} field.`);
  if (core && !(core.rules || ['']).includes(validation)) throw error(400, core.rules ? `"${label}" must use one of these checks: ${core.rules.join(', ')}.` : `"${label}" is a built-in field and cannot use an extra check.`);
  let options = [];
  if (type === 'dropdown') {
    if (!Array.isArray(f.options) || f.options.length < 1 || f.options.length > 100) throw error(400, `"${label}" needs between 1 and 100 dropdown options.`);
    options = f.options.map(o => str(o, `An option of "${label}"`, 100));
    if (options.some(o => !o)) throw error(400, `Dropdown options of "${label}" cannot be empty.`);
    if (new Set(options).size !== options.length) throw error(400, `Dropdown options of "${label}" must be different from each other.`);
  }
  const lengths = LENGTH_TYPES.includes(type), numeric = type === 'number';
  const minLength = lengths ? num(f.minLength, `Minimum length of "${label}"`, { min: 0, max: 4000, integer: true }) : null;
  const maxLength = lengths ? num(f.maxLength, `Maximum length of "${label}"`, { min: 1, max: 4000, integer: true }) : null;
  const min = numeric ? num(f.min, `Minimum value of "${label}"`, { min: -1e12, max: 1e12 }) : null;
  const max = numeric ? num(f.max, `Maximum value of "${label}"`, { min: -1e12, max: 1e12 }) : null;
  if (minLength != null && maxLength != null && minLength > maxLength) throw error(400, `Minimum length of "${label}" is larger than its maximum.`);
  if (min != null && max != null && min > max) throw error(400, `Minimum value of "${label}" is larger than its maximum.`);
  return { id, label, type, required: bool(f.required, `"${label}" required`, false), validation, order: 0, active: bool(f.active, `"${label}" active`, true), options,
    placeholder: str(f.placeholder, `Placeholder of "${label}"`, 120), help: str(f.help, `Help text of "${label}"`, 300), minLength, maxLength, min, max, core: !!core };
}

/** Strict server-side validation. prev = previously published clean doc (null when unknown), known = ids the server issued before. */
function validateForm(value, { publish = false, fromPublic = false, prev = null, knownIds = [] } = {}) {
  if (!isObj(value) || !Array.isArray(value.fields)) throw error(400, 'Invalid enquiry form settings.');
  if (value.fields.length > 60) throw error(400, 'A form can have at most 60 fields.');
  const prevFields = new Map((prev?.fields || []).map(f => [f.id, f]));
  const known = new Set(fromPublic ? value.fields.map(f => f?.id) : [...prevFields.keys(), ...knownIds]);
  const ids = new Set(), out = [];
  value.fields.forEach((f, i) => {
    if (!isObj(f)) throw error(400, 'Invalid field.');
    let id = typeof f.id === 'string' ? f.id : '';
    const core = Object.hasOwn(CORE, id) ? CORE[id] : null;
    if (!core && !(known.has(id) && /^f_[a-z0-9]{8}$/.test(id))) { do id = `f_${BigInt('0x' + randomBytes(6).toString('hex')).toString(36).padStart(8, '0').slice(-8)}`; while (ids.has(id) || known.has(id)); }
    if (ids.has(id)) throw error(400, 'Each field may appear only once.');
    ids.add(id);
    const label = str(f.label, 'Field label', 80);
    if (!label) throw error(400, 'Every field needs a label (1–80 characters).');
    const field = cleanField(f, id, core, label);
    field.order = Number.isSafeInteger(f.order) ? f.order : i;
    const wasPublished = prevFields.has(id) || (fromPublic && !core);
    if (!core && f.archived === true) {
      if (!wasPublished) return; // never published → really deleted
      Object.assign(field, { active: false, archived: true });
    }
    out.push(field);
  });
  // Core fields can be switched off but never removed.
  for (const [id, c] of Object.entries(CORE)) {
    if (ids.has(id)) continue;
    if (!fromPublic) throw error(400, `"${prevFields.get(id)?.label || c.label}" is a built-in field. Turn it off instead of removing it.`);
    out.push({ ...defaultForm().fields.find(f => f.id === id), active: false, order: 1000 });
  }
  // Published fields that disappeared are archived (kept, inactive) so old enquiries keep their labels.
  for (const [id, f] of prevFields) if (!ids.has(id) && !Object.hasOwn(CORE, id)) out.push({ ...f, active: false, archived: true, order: 2000 });
  out.sort((a, b) => (!!a.archived - !!b.archived) || a.order - b.order).forEach((f, i) => { f.order = i; });
  const name = out.find(f => f.id === 'name');
  if (!name.active || !name.required) throw error(400, '"Your name" must stay switched on and required.');
  if (out.filter(f => f.type === 'file').length > 1) throw error(400, 'Only one file upload field is allowed.');
  const requireContact = bool(value.requireContact, 'Require email or phone', true);
  if (requireContact && !out.some(f => (f.id === 'email' || f.id === 'phone') && f.active)) throw error(400, 'Switch on the email or mobile field, or stop requiring contact details.');
  const prevVersion = prev?.version || 1;
  let version = prevVersion + (publish ? 1 : 0);
  if (fromPublic) version = num(value.version, 'Form version', { min: 1, max: 1e9, integer: true }) || 1;
  return { version, requireContact, fields: out };
}

/** Public projection: only what the customer form needs. */
function project(clean) {
  return {
    version: clean.version, requireContact: clean.requireContact,
    fields: clean.fields.filter(f => f.active && !f.archived).sort((a, b) => a.order - b.order).map(f => {
      const p = { id: f.id, label: f.label, type: f.type, required: f.required };
      if (f.validation) p.validation = f.validation;
      if (f.type === 'dropdown') p.options = f.options;
      for (const k of ['placeholder', 'help']) if (f[k]) p[k] = f[k];
      for (const k of ['minLength', 'maxLength', 'min', 'max']) if (f[k] != null) p[k] = f[k];
      return p;
    }),
  };
}

function readSync(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return undefined; } }

module.exports = {
  CORE, TYPES, RULES, INDIAN_STATES, defaultForm, validateForm, project,
  register(ctx) {
    const prevPublished = () => {
      const priv = readSync(path.join(ctx.privateDir, 'published', 'form.json'));
      if (priv) return priv;
      const pub = readSync(path.join(ctx.siteDir, 'data', 'form.json'));
      try { return pub ? validateForm(pub, { fromPublic: true }) : null; } catch { return null; }
    };
    ctx.store.register('form', {
      defaults: defaultForm,
      publicFile: 'form.json',
      validate(value, opts = {}) {
        if (opts.fromPublic) return validateForm(value, { fromPublic: true });
        const draft = readSync(path.join(ctx.privateDir, 'drafts', 'form.json'));
        return validateForm(value, { publish: !!opts.publish, prev: prevPublished(), knownIds: (draft?.fields || []).map(f => f.id) });
      },
      project,
      sync: (clean, sheets, actor) => sheets.call('form.sync', { version: clean.version, fields: clean.fields }, actor),
    });
  },
  async adminRoutes() { return false; },
  async publicRoutes() { return false; },
};
