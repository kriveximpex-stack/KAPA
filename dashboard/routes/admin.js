'use strict';
const { json, error, readJSONBody } = require('../lib/http');
async function adminRoutes(req, res, url, ctx, administrator) {
  const { config, sheets, store } = ctx;
  const actor = ctx.actor(administrator);
  if (url.pathname === '/api/admin/integrations' && req.method === 'GET') {
    json(res, 200, {
      dashboardAuth: config.dashboardAuth, googleSignIn: config.googleAuthReady, localAdminEmail: config.authDisabled ? config.localAdminEmail : null,
      sheetsConfigured: config.sheetsReady, enquiriesConfigured: config.enquiriesReady,
      uploadsEnabled: !!ctx.features.attachments?.uploadsEnabled?.(ctx),
    }); return true;
  }
  if (url.pathname === '/api/admin/integrations/check' && req.method === 'POST') {
    json(res, 200, await sheets.call('health', {}, actor)); return true;
  }
  if (url.pathname === '/api/admin/integrations/upgrade' && req.method === 'POST') {
    json(res, 200, await sheets.call('schema.upgrade', {}, actor)); return true;
  }
  // Generic draft/publish documents: /api/admin/docs/:name[/draft|/publish|/reset]
  const doc = /^\/api\/admin\/docs\/([a-z][a-z0-9-]{0,40})(?:\/(draft|publish|reset))?$/.exec(url.pathname);
  if (doc) {
    const [, name, action] = doc;
    if (!action && req.method === 'GET') { json(res, 200, await store.get(name)); return true; }
    if (action === 'draft' && req.method === 'PUT') { const body = await readJSONBody(req, 2 * 1024 * 1024); json(res, 200, { draft: await store.saveDraft(name, body.value, { actor }) }); return true; }
    if (action === 'draft' && req.method === 'DELETE') { await store.discardDraft(name); json(res, 200, { ok: true }); return true; }
    if (action === 'reset' && req.method === 'POST') { json(res, 200, { draft: await store.resetDraft(name) }); return true; }
    if (action === 'publish' && req.method === 'POST') {
      const body = req.headers['content-type'] ? await readJSONBody(req, 2 * 1024 * 1024) : {};
      json(res, 200, await store.publish(name, actor, body.value, { actor })); return true;
    }
    throw error(405, 'Method not allowed.');
  }
  for (const feature of Object.values(ctx.features)) {
    if (feature.adminRoutes && await feature.adminRoutes(req, res, url, ctx, administrator)) return true;
  }
  return false;
}
module.exports = { adminRoutes };
