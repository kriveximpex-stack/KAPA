'use strict';
window.AdminSession = fetch('/api/auth/status', { cache: 'no-store' }).then(r => r.json()).then(session => {
  if (!session.authenticated) { location.replace('/login.html'); throw new Error('Sign in required.'); }
  document.querySelector('#admin-account').textContent = session.testMode ? 'Sign-in is off (test mode)' : session.local ? 'Sign-in is off (this computer only)' : session.email;
  if (session.local) document.querySelector('#logout').hidden = true;
  const banner = document.querySelector('#auth-banner');
  if (session.testMode && banner) {
    banner.textContent = 'Test mode: dashboard sign-in is switched off (APP_ENV=test). Anyone with this link can make changes. Use test data only, and turn Google sign-in on before real use.';
    banner.hidden = false;
  }
  return session;
});
window.adminFetch = async function (url, options = {}) {
  const session = await window.AdminSession;
  const response = await fetch(url, { ...options, cache: 'no-store', headers: { ...options.headers, 'X-CSRF-Token': session.csrf } });
  if (response.status === 401) location.replace('/login.html');
  return response;
};
document.querySelector('#logout').addEventListener('click', async () => {
  try {
    const r = await window.adminFetch('/api/auth/logout', { method: 'POST' });
    if (!r.ok) throw new Error();
    location.replace('/login.html');
  } catch { document.querySelector('#admin-account').textContent = 'Sign-out failed. Please retry.'; }
});
