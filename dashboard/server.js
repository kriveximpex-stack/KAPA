/**
 * Local content dashboard for the static website.
 * - Node.js 22+; Google authentication is verified server-side.
 * - Listens on 127.0.0.1 by default; HOST can override this for protected previews.
 * - Edits JSON files + images inside ../site, then commits & pushes ../site with git.
 * The dashboard folder is OUTSIDE the site's git repository, so it is never pushed.
 */
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { execFile } = require('child_process');

const { loadConfig } = require('./lib/config');
const { createAuth } = require('./lib/auth');
const { createSheets } = require('./lib/apps-script');
const { createAbuse, ipKey } = require('./lib/abuse');
const { validateContent } = require('./lib/validation');
const { error, json } = require('./lib/http');
const { publicRoutes, publicProducts, PRODUCT_KEYS } = require('./routes/public');
const { adminRoutes } = require('./routes/admin');
const { createStore } = require('./lib/store');
const { loadFeatures } = require('./features');

function createServer(options = {}) {
const config = options.config || loadConfig();
const auth = createAuth(config, options.google);
const sheets = options.sheets || createSheets(config);
const abuse = createAbuse(config.enquirySecret);

const SITE = path.resolve(options.siteDir || process.env.SITE_DIR || path.join(__dirname, '..', 'site'));
const DATA = path.join(SITE, 'data');
const UPLOADS = path.join(SITE, 'assets', 'images', 'uploads');
const PUBLIC = path.join(__dirname, 'public');
const BACKUPS = options.backupDir || path.join(__dirname, 'backups');
const PRIVATE = path.resolve(options.privateDir || process.env.PRIVATE_DIR || path.join(__dirname, 'private'));
const store = createStore({ siteDir: SITE, privateDir: PRIVATE, sheets });
const COLLECTIONS = ['site', 'categories', 'products', 'carousel', 'integration'];
const MAX_BACKUPS = 30;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.txt': 'text/plain',
};

function send(res, code, body) {
  const isStr = typeof body === 'string';
  res.writeHead(code, { 'Content-Type': isStr ? 'text/plain; charset=utf-8' : 'application/json', 'Cache-Control': 'no-store' });
  res.end(isStr ? body : JSON.stringify(body));
}

function readBody(req, limit = 25 * 1024 * 1024) {
  if ((req.headers['content-type'] || '').split(';')[0] !== 'application/json') throw error(415, 'Use application/json.');
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('Request too large (max 25 MB)')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(new Error('Invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

async function serveStatic(res, base, rel) {
  let decoded;
  try { decoded = decodeURIComponent(rel); } catch { return send(res, 400, 'Invalid path'); }
  if (decoded.split(/[\\/]/).some(part => part.startsWith('.'))) return send(res, 404, 'Not found');
  let p = path.normalize(path.join(base, decoded));
  if (p !== base && !p.startsWith(base + path.sep)) return send(res, 403, 'Forbidden');
  try {
    let st = await fsp.stat(p);
    if (st.isDirectory()) { p = path.join(p, 'index.html'); st = await fsp.stat(p); }
    const real = await fsp.realpath(p), root = await fsp.realpath(base);
    if (!real.startsWith(root + path.sep)) return send(res, 403, 'Forbidden');
    // Apply the public projection after decoding/resolving too, so encoded paths cannot expose raw records.
    if (base === SITE && real === path.join(root, 'data', 'products.json')) return json(res, 200, publicProducts(await readJSON('products')));
    if (path.extname(p).toLowerCase() === '.svg') res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'");
    res.writeHead(200, { 'Content-Type': MIME[path.extname(p).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(p).pipe(res);
  } catch { send(res, 404, 'Not found'); }
}

const readJSON = async (name) => JSON.parse(await fsp.readFile(path.join(DATA, `${name}.json`), 'utf8'));

async function writeJSON(name, value) {
  const file = path.join(DATA, `${name}.json`);
  // Keep a local backup of the previous version (never pushed).
  try {
    await fsp.mkdir(BACKUPS, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await fsp.copyFile(file, path.join(BACKUPS, `${name}-${stamp}.json`));
    const old = (await fsp.readdir(BACKUPS)).filter((f) => f.startsWith(`${name}-`)).sort();
    for (const f of old.slice(0, Math.max(0, old.length - MAX_BACKUPS))) await fsp.unlink(path.join(BACKUPS, f));
  } catch { /* first save: nothing to back up */ }
  const tmp = `${file}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  await fsp.rename(tmp, file);
}

function git(args) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd: SITE, windowsHide: true, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout), stderr: String(stderr), cmd: `git ${args.join(' ')}` });
    });
  });
}

const isRepo = () => fs.existsSync(path.join(SITE, '.git'));

function slug(s) {
  return String(s || 'image').toLowerCase().replace(/\.[a-z0-9]+$/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'image';
}

const routes = {
  'GET /api/data': async () => {
    const out = {};
    for (const c of COLLECTIONS) out[c] = await readJSON(c);
    return out;
  },

  'POST /api/upload': async (req) => {
    const { filename, dataUrl } = await readBody(req);
    const m = /^data:image\/(png|jpe?g|webp|gif|svg\+xml);base64,(.+)$/.exec(dataUrl || '');
    if (!m) throw Object.assign(new Error('Only PNG, JPG, WEBP, GIF or SVG images are allowed'), { status: 400 });
    const ext = { png: 'png', jpg: 'jpg', jpeg: 'jpg', webp: 'webp', gif: 'gif', 'svg+xml': 'svg' }[m[1]];
    await fsp.mkdir(UPLOADS, { recursive: true });
    const name = `${slug(filename)}-${Date.now().toString(36)}.${ext}`;
    await fsp.writeFile(path.join(UPLOADS, name), Buffer.from(m[2], 'base64'));
    return { path: `assets/images/uploads/${name}` };
  },

  'POST /api/cleanup-images': async () => {
    // Images can also be referenced by dashboard documents (theme logo, reel thumbnails, quotation logo),
    // in published copies or unpublished drafts – keep those too.
    const docs = await Promise.all(store.names().map(async (n) => { const d = await store.get(n); return [d.published, d.draft]; }));
    const all = JSON.stringify([await routes['GET /api/data'](), docs]);
    const files = fs.existsSync(UPLOADS) ? await fsp.readdir(UPLOADS) : [];
    const removed = [];
    for (const f of files) {
      if (f.startsWith('.')) continue;
      if (!all.includes(`assets/images/uploads/${f}`)) { await fsp.unlink(path.join(UPLOADS, f)); removed.push(f); }
    }
    return { removed };
  },

  'GET /api/git/status': async () => {
    if (!isRepo()) return { repo: false, site: SITE };
    const [branch, status, remote, ahead] = await Promise.all([
      git(['rev-parse', '--abbrev-ref', 'HEAD']),
      git(['status', '--porcelain']),
      git(['remote', 'get-url', 'origin']),
      git(['rev-list', '--count', '@{u}..HEAD']),
    ]);
    return {
      repo: true, site: SITE,
      branch: branch.stdout.trim(),
      remote: remote.code === 0 ? remote.stdout.trim() : null,
      changes: status.stdout.split('\n').filter(Boolean),
      unpushed: ahead.code === 0 ? Number(ahead.stdout.trim()) : null,
    };
  },

  'POST /api/git/publish': async (req) => {
    if (!isRepo()) throw Object.assign(new Error('The site folder is not a git repository yet. See README → "One-time GitHub setup".'), { status: 400 });
    const { message } = await readBody(req);
    const msg = (message || '').trim() || `Content update ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;
    const log = [];
    const run = async (args) => { const r = await git(args); log.push(r); return r; };

    await run(['add', '-A']);
    const diff = await git(['diff', '--cached', '--quiet']);
    if (diff.code !== 0) {
      const c = await run(['commit', '-m', msg]);
      if (c.code !== 0) return { ok: false, log };
    } else {
      log.push({ cmd: 'git commit', code: 0, stdout: 'No content changes to commit.', stderr: '' });
    }
    const remote = await git(['remote', 'get-url', 'origin']);
    if (remote.code !== 0) {
      log.push({ cmd: 'git push', code: 1, stdout: '', stderr: 'No "origin" remote configured. Committed locally only.' });
      return { ok: false, log };
    }
    const branch = (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
    const p = await run(['push', '-u', 'origin', branch]);
    return { ok: p.code === 0, log };
  },
};

const ctx = { config, auth, sheets, abuse, readJSON, writeJSON, store, siteDir: SITE, privateDir: PRIVATE, options,
  actor: (admin) => ({ sub: admin.sub, email: admin.email }) };
ctx.features = loadFeatures(ctx);
return http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Content-Security-Policy', "base-uri 'self'; object-src 'none'; frame-ancestors 'self'");
  if (config.appOrigin.startsWith('https:')) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  try {
    const url = new URL(req.url, config.appOrigin);
    const p = url.pathname;
    if (p === '/auth/login' && req.method === 'GET') {
      abuse.limit(`login:${ipKey(req.socket.remoteAddress)}`, 20, 60000);
      return auth.begin(req, res);
    }
    if (p === '/auth/callback' && req.method === 'GET') return await auth.callback(req, res, url);
    if (p === '/api/auth/status' && req.method === 'GET') {
      const session = auth.session(req);
      return json(res, 200, { configured: config.authReady, mode: auth.mode, authenticated: !!session, ...(session ? { email: session.email, csrf: session.csrf, local: !!session.local, testMode: !!session.testMode } : {}) });
    }
    if (p === '/api/auth/logout' && req.method === 'POST') {
      auth.logout(req, res); return json(res, 200, { ok: true });
    }
    if (p.startsWith('/api/public/')) return await publicRoutes(req, res, url, ctx);
    if (p === '/login.html' && auth.session(req)) { res.writeHead(302, { Location: '/' }); return res.end(); }
    if (p.startsWith('/api/')) {
      const admin = auth.requireAdmin(req, !['GET', 'HEAD'].includes(req.method));
      if (await adminRoutes(req, res, url, ctx, admin)) return;
      const key = `${req.method} ${p}`;
      if (routes[key]) return send(res, 200, await routes[key](req));
      const m = /^\/api\/data\/([a-z]+)$/.exec(p);
      if (req.method === 'PUT' && m && COLLECTIONS.includes(m[1])) {
        const body = await readBody(req);
        validateContent(m[1], body);
        // site/data/products.json is published as is (git push), so keep only the public product fields.
        // Inactive products stay in the file (hidden on the website, but readable in the public repo).
        await writeJSON(m[1], m[1] === 'products' ? body.map(p => Object.fromEntries(PRODUCT_KEYS.filter(k => k in p).map(k => [k, p[k]]))) : body);
        // Prices of hidden or deleted products must leave the public site/data/pricing.json straight away.
        if (m[1] === 'products') await store.reproject('pricing');
        return send(res, 200, { ok: true });
      }
      return send(res, 404, { error: 'Unknown API route' });
    }
    if (!['GET', 'HEAD'].includes(req.method)) throw error(405, 'Method not allowed.');
    if (p === '/preview') { res.writeHead(302, { Location: '/preview/' }); return res.end(); }
    if (p === '/preview/data/products.json') return json(res, 200, publicProducts(await readJSON('products')));
    if (p.startsWith('/preview/')) return await serveStatic(res, SITE, p.slice('/preview/'.length));
    if (['/login.html', '/login.js', '/admin.css', '/ui.css'].includes(p)) return await serveStatic(res, PUBLIC, p.slice(1));
    if (!auth.session(req)) { res.writeHead(302, { Location: '/login.html' }); return res.end(); }
    return await serveStatic(res, PUBLIC, p === '/' ? 'index.html' : p.slice(1));
  } catch (e) {
    // Never return OAuth responses, tokens, spreadsheet URLs or stack traces.
    return json(res, e.status || 500, { error: e.status ? e.message : 'The request could not be completed.' });
  }
});
}

if (require.main === module) {
  const config = loadConfig();
  const server = createServer({ config });
  // Customer uploads (up to 15 MiB) on slow mobile connections need longer than the old 30 s limit.
  // Headers must still arrive quickly; JSON bodies are size-capped separately.
  server.requestTimeout = 10 * 60 * 1000;
  server.headersTimeout = 30000;
  server.listen(config.port, config.host, () => {
    console.log(`Stationery dashboard listening on port ${config.port}.`);
    if (config.remoteTestMode) console.warn(`\n*** TEST MODE (APP_ENV=test): dashboard sign-in is OFF and the dashboard is open to anyone who can reach ${config.appOrigin}. Use test data only. ***\n`);
    console.log(config.remoteTestMode ? `Dashboard: ${config.appOrigin}/   Website preview: ${config.appOrigin}/preview/`
      : config.authDisabled ? `Dashboard sign-in is OFF (DASHBOARD_AUTH=off). Open ${config.appOrigin} on this computer only.`
      : config.authReady ? 'Administrator Google sign-in configured.' : 'Administrator sign-in is locked until Google configuration is supplied.');
    console.log(config.enquiriesReady ? 'Enquiry gateway configured; verify connection in Integrations.' : 'Online enquiries are not configured; WhatsApp/email remain available.');
  });
}
module.exports = { createServer };
