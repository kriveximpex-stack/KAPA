'use strict';
/*
 * Feature modules. Each module exports:
 *   register?(ctx)                                  – register store documents, set up state
 *   adminRoutes?(req, res, url, ctx, admin) → bool  – authenticated (+CSRF for writes) /api/admin/... routes
 *   publicRoutes?(req, res, url, ctx) → bool        – /api/public/... routes (CORS, rate limit already applied)
 * ctx: { config, auth, sheets, abuse, readJSON, writeJSON, store, siteDir, privateDir, actor(admin), features }
 */
const NAMES = ['enquiry-form', 'enquiries', 'attachments', 'reels', 'theme', 'pricing', 'quotations'];
function loadFeatures(ctx) {
  const features = {};
  for (const name of NAMES) {
    const mod = require(`./${name}`);
    features[name] = mod;
    if (mod.register) mod.register(ctx);
  }
  return features;
}
module.exports = { loadFeatures, NAMES };
