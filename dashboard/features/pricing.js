'use strict';
/*
 * Feature: optional product pricing (docs/pricing-quotations.md).
 * - PRIVATE store document 'pricing': the full copy (including hidden prices) lives only in dashboard/private.
 * - Public projection site/data/pricing.json contains ONLY prices that are switched on AND public, and only when
 *   both global switches are on. Otherwise it is exactly { enabled: false }.
 * - Publishing mirrors every price into the Product_Pricing sheet (Apps Script 'pricing.sync', apps-script/Pricing.gs)
 *   and the global switches into Website_Settings (key 'pricing_settings').
 */
const fs = require('node:fs');
const path = require('node:path');
const { error } = require('../lib/http');

const MAX_PRICE = 10000000;
const MAX_MOQ = 1000000;
const MAX_ITEMS = 5000;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const twoDp = (n) => Math.abs(Math.round(n * 100) - n * 100) < 1e-6;

const defaults = () => ({ enabled: false, publicVisible: false, showEstimate: true, currency: 'INR', items: {} });

/** Products from site/data/products.json (all, including inactive ones). */
function readProducts(siteDir) {
  try { const list = JSON.parse(fs.readFileSync(path.join(siteDir, 'data', 'products.json'), 'utf8')); return Array.isArray(list) ? list : []; }
  catch { return []; }
}

function bool(v, label, fallback) {
  if (v == null) return fallback;
  if (typeof v !== 'boolean') throw error(400, `The "${label}" switch has an invalid value.`);
  return v;
}

/** Strict validation. products: array of product records. Prices for products that no longer exist are dropped. */
function validatePricing(value, products) {
  if (!isObj(value)) throw error(400, 'Invalid pricing settings.');
  const currency = value.currency == null ? 'INR' : value.currency;
  if (currency !== 'INR') throw error(400, 'Only Indian Rupees (INR) are supported at the moment.');
  if (value.items != null && !isObj(value.items)) throw error(400, 'Invalid price list.');
  const input = value.items || {};
  const ids = Object.keys(input);
  if (ids.length > MAX_ITEMS) throw error(400, 'Too many prices.');
  const names = new Map(products.map((p) => [p.id, p.name]));
  const items = {};
  for (const id of ids) {
    if (!names.has(id)) continue; // stale product id → dropped (the dashboard shows a notice)
    const it = input[id];
    const label = names.get(id) || id;
    if (!isObj(it)) throw error(400, `${label}: invalid price details.`);
    const price = it.pricePerCtn;
    if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0 || price > MAX_PRICE || !twoDp(price)) {
      throw error(400, `${label}: price per CTN must be a number above 0 and up to 1,00,00,000, with at most 2 decimals (for example 1250 or 1250.50).`);
    }
    const moq = it.moqCtn == null ? 1 : it.moqCtn;
    if (!Number.isInteger(moq) || moq < 1 || moq > MAX_MOQ) throw error(400, `${label}: minimum order (MOQ) must be a whole number of cartons, at least 1.`);
    items[id] = { pricePerCtn: Math.round(price * 100) / 100, moqCtn: moq, enabled: bool(it.enabled, `${label} – price on`, true), publicVisible: bool(it.publicVisible, `${label} – show on website`, true) };
  }
  return {
    enabled: bool(value.enabled, 'Enable pricing', false),
    publicVisible: bool(value.publicVisible, 'Show prices publicly', false),
    showEstimate: bool(value.showEstimate, 'Show estimate', true),
    currency: 'INR',
    items,
  };
}

/** Public projection. Never contains hidden or switched-off prices. */
function projectPricing(clean, products) {
  if (!clean || clean.enabled !== true || clean.publicVisible !== true) return { enabled: false };
  const active = new Set(products.filter((p) => p.active !== false).map((p) => p.id));
  const items = {};
  for (const [id, it] of Object.entries(clean.items || {})) {
    if (it.enabled === true && it.publicVisible === true && active.has(id)) items[id] = { pricePerCtn: it.pricePerCtn, moqCtn: it.moqCtn };
  }
  return { enabled: true, currency: clean.currency || 'INR', showEstimate: clean.showEstimate !== false, items };
}

/** Private price lookup for quotations: every price that is switched on (public or not). */
function privatePrices(clean) {
  const out = {};
  for (const [id, it] of Object.entries((clean && clean.items) || {})) if (it.enabled !== false && has(it, 'pricePerCtn')) out[id] = { pricePerCtn: it.pricePerCtn, moqCtn: it.moqCtn };
  return out;
}

module.exports = {
  defaults, validatePricing, projectPricing, privatePrices, readProducts,
  register(ctx) {
    const products = () => readProducts(ctx.siteDir);
    ctx.store.register('pricing', {
      defaults,
      // A fresh checkout only has the public file: anything listed there was public.
      validate: (value, c = {}) => validatePricing(c.fromPublic && isObj(value) && value.enabled === true ? { publicVisible: true, ...value } : value, products()),
      publicFile: 'pricing.json',
      project: (clean) => projectPricing(clean, products()),
      async sync(clean, sheets, actor) {
        const list = products();
        const rows = list.filter((p) => has(clean.items, p.id)).map((p) => ({ productId: p.id, productName: String(p.name || '').slice(0, 200), ...clean.items[p.id] }));
        await sheets.call('pricing.sync', { currency: clean.currency, items: rows }, actor);
        await sheets.call('settings.sync', { key: 'pricing_settings', value: { enabled: clean.enabled, publicVisible: clean.publicVisible, showEstimate: clean.showEstimate, currency: clean.currency } }, actor);
      },
    });
  },
  async adminRoutes() { return false; },
  async publicRoutes() { return false; },
};
