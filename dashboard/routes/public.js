'use strict';
const { json, readJSONBody, error } = require('../lib/http');
const { validateEnquiry } = require('../lib/validation');
const { ipKey } = require('../lib/abuse');
const { project: projectForm } = require('../features/enquiry-form');
const { createHash } = require('node:crypto');
const PRODUCT_KEYS = ['id', 'name', 'sku', 'category', 'image', 'description', 'moq', 'packSize', 'origin', 'specs', 'featured', 'active'];
function publicProducts(products) {
  return products.filter(p => p.active !== false).map(p => Object.fromEntries(PRODUCT_KEYS.filter(k => k in p).map(k => [k, p[k]])));
}
async function publicRoutes(req, res, url, ctx) {
  const { config, abuse, sheets, readJSON } = ctx;
  const requestOrigin = req.headers.origin;
  if (requestOrigin && !config.publicOrigins.has(requestOrigin)) throw error(403, 'Origin is not allowed.');
  if (requestOrigin) {
    res.setHeader('Access-Control-Allow-Origin', requestOrigin);
    res.setHeader('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') {
    // X-File-Name / X-Upload-Token: raw file uploads (features/attachments.js).
    res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type, X-File-Name, X-Upload-Token', 'Access-Control-Max-Age': '600' }); res.end(); return;
  }
  // Do not trust arbitrary X-Forwarded-For. Behind a proxy this intentionally shares an IP budget.
  const address = ipKey(req.socket.remoteAddress);
  abuse.limit(`public:${address}`, 120, 60000);
  if (url.pathname === '/api/public/config' && req.method === 'GET') {
    const form = await ctx.store.published('form');
    const uploads = (await ctx.features?.attachments?.publicUploadConfig?.(ctx)) || { enabled: false };
    return json(res, 200, { enquiriesEnabled: config.enquiriesReady, token: config.enquiriesReady ? abuse.challenge() : null, quantityUnit: 'CTN',
      formVersion: form.version, form: projectForm(form), uploads });
  }
  if (url.pathname === '/api/public/products' && req.method === 'GET') return json(res, 200, publicProducts(await readJSON('products')));
  if (url.pathname === '/api/public/enquiries' && req.method === 'POST') {
    if (!config.enquiriesReady) throw error(503, 'Online enquiry submission is not configured yet. Please use WhatsApp or email.');
    if (!requestOrigin) throw error(403, 'Origin is required.');
    abuse.limit(`submit:${address}`, 10, 60000);
    abuse.limit('submit:global', 300, 3600000);
    const body = await readJSONBody(req);
    abuse.verify(body.token, body.website);
    const form = await ctx.store.published('form');
    const attachmentsFeature = ctx.features?.attachments;
    let enquiry;
    // Uploads status is cached; refresh it only when this submission depends on it (keeps plain enquiries to one Apps Script call).
    const fileField = (form.fields || []).find(f => f.type === 'file' && f.active !== false && !f.archived);
    if (attachmentsFeature?.refresh && ((Array.isArray(body.attachments) && body.attachments.length) || fileField?.required)) await attachmentsFeature.refresh(ctx);
    try {
      enquiry = validateEnquiry(body, await readJSON('products'), form, { uploadsEnabled: !!attachmentsFeature?.uploadsEnabled?.(ctx) });
    } catch (e) {
      // Stale form: tell the browser to reload the form config (it keeps the customer's values).
      if (e.code === 'FORM_OUTDATED') return json(res, 409, { error: e.message, code: e.code, formVersion: form.version });
      throw e;
    }
    const contact = createHash('sha256').update(String(enquiry.fields.email || enquiry.fields.phone || enquiry.fields.name)).digest('hex');
    abuse.limit(`contact:${contact}`, 20, 3600000);
    // Attachments: validate the staged upload ids (exist, not expired, <= 5, same content once) before saving the enquiry.
    const { attachments, ...forward } = enquiry;
    let staged = [];
    if (attachments.length) {
      if (typeof attachmentsFeature?.resolve !== 'function') throw error(400, 'File uploads are not available. Please remove the files and try again.');
      staged = await attachmentsFeature.resolve(attachments, ctx);
      forward.attachmentCount = staged.length;
    }
    const data = await sheets.call('enquiries.submit', forward);
    if (!data || typeof data.enquiryId !== 'string') throw error(503, 'The save could not be confirmed. Retry with the same enquiry.');
    const result = { enquiryId: data.enquiryId, duplicate: !!data.duplicate };
    // Files go to Drive only after the enquiry row exists (no orphans). A retry with the same submissionKey is a
    // duplicate enquiry and re-sends only files that are not Complete yet. The enquiry is saved even if a file fails.
    if (staged.length) result.attachments = await attachmentsFeature.transfer(staged, data.enquiryId, ctx);
    return json(res, data.duplicate ? 200 : 201, result);
  }
  for (const feature of Object.values(ctx.features || {})) {
    if (feature.publicRoutes && await feature.publicRoutes(req, res, url, ctx)) return;
  }
  throw error(404, 'Unknown public endpoint.');
}
module.exports = { publicRoutes, publicProducts, PRODUCT_KEYS };
