'use strict';

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]', '::1'];

function origin(value) {
  const u = new URL(value);
  if (u.origin !== value || u.username || u.password ||
      (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)))) {
    throw new Error('Configure an HTTPS origin without a path (HTTP allowed for localhost only).');
  }
  return u.origin;
}

function loadConfig(env = process.env) {
  const appOrigin = origin(env.APP_ORIGIN || 'http://localhost:4000');
  const scriptUrl = env.APPS_SCRIPT_URL || '';
  if (scriptUrl && !/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(scriptUrl)) {
    throw new Error('APPS_SCRIPT_URL must be a deployed Google Apps Script /exec URL.');
  }
  // APP_ENV: development (default) | test | production.
  //  - development: DASHBOARD_AUTH=off allowed only on this computer (loopback HOST + localhost APP_ORIGIN).
  //  - test: DASHBOARD_AUTH=off also allowed on the exact APP_ORIGIN (e.g. a forwarded preview URL). Test data only.
  //  - production: Google sign-in is mandatory.
  const appEnv = String(env.APP_ENV || 'development').trim().toLowerCase();
  if (!['development', 'test', 'production'].includes(appEnv)) throw new Error('APP_ENV must be "development", "test" or "production".');
  // Dashboard sign-in mode: "off" (current default, by request) or "google".
  const dashboardAuth = String(env.DASHBOARD_AUTH || (appEnv === 'production' ? 'google' : 'off')).trim().toLowerCase();
  if (!['off', 'google'].includes(dashboardAuth)) throw new Error('DASHBOARD_AUTH must be "off" or "google".');
  if (appEnv === 'production' && dashboardAuth === 'off') throw new Error('APP_ENV=production requires DASHBOARD_AUTH=google.');
  const config = {
    appOrigin, port: Number(env.PORT || 4000), host: env.HOST || '127.0.0.1',
    publicOrigins: new Set([appOrigin, ...(env.PUBLIC_SITE_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean).map(origin)]),
    appEnv, dashboardAuth,
    clientId: env.GOOGLE_CLIENT_ID || '', clientSecret: env.GOOGLE_CLIENT_SECRET || '',
    adminEmails: new Set((env.ADMIN_EMAILS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean)),
    // Identity forwarded to Apps Script while sign-in is off. Add it to the Apps Script ADMIN_EMAILS property.
    localAdminEmail: String(env.LOCAL_ADMIN_EMAIL || 'local-admin@localhost').trim().toLowerCase(),
    scriptUrl, scriptSecret: env.APPS_SCRIPT_SECRET || '', enquirySecret: env.ENQUIRY_TOKEN_SECRET || '',
    driveFolderId: env.DRIVE_FOLDER_ID || '', driveRefreshToken: env.DRIVE_REFRESH_TOKEN || '',
  };
  if (dashboardAuth === 'off') {
    const appHost = new URL(appOrigin).hostname;
    if (appEnv !== 'test' && (!LOOPBACK_HOSTS.includes(config.host) || !LOOPBACK_HOSTS.includes(appHost))) {
      throw new Error('DASHBOARD_AUTH=off is only allowed with HOST=127.0.0.1 (or localhost) and a localhost APP_ORIGIN. For a preview URL in a test environment set APP_ENV=test; otherwise set DASHBOARD_AUTH=google before exposing the dashboard.');
    }
    if (!/^[^\s@]+@[^\s@]+$/.test(config.localAdminEmail)) throw new Error('LOCAL_ADMIN_EMAIL is invalid.');
  }
  config.authDisabled = dashboardAuth === 'off';
  // Remote test preview: sign-in off on a non-localhost APP_ORIGIN (only possible with APP_ENV=test).
  config.remoteTestMode = config.authDisabled && appEnv === 'test' && !LOOPBACK_HOSTS.includes(new URL(appOrigin).hostname);
  config.authReady = config.authDisabled || !!(config.clientId && config.clientSecret && config.adminEmails.size);
  config.googleAuthReady = !!(config.clientId && config.clientSecret && config.adminEmails.size);
  config.sheetsReady = !!(scriptUrl && config.scriptSecret.length >= 32);
  config.enquiriesReady = config.sheetsReady && config.enquirySecret.length >= 32;
  return config;
}
module.exports = { loadConfig, LOOPBACK_HOSTS };
