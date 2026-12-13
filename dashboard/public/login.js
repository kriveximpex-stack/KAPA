'use strict';
fetch('/api/auth/status', { cache: 'no-store' }).then(r => r.json()).then(status => {
  if (status.authenticated) { location.replace('/'); return; }
  document.querySelector('#google-login').hidden = !status.configured;
  if (status.mode === 'off') { document.querySelector('#login-status').textContent = 'Dashboard sign-in is turned off and only works when opened on this computer at http://localhost. Open the dashboard on the computer running it, or turn on Google sign-in (DASHBOARD_AUTH=google).'; return; }
  document.querySelector('#login-status').textContent = status.configured
    ? 'Only approved administrators can access this dashboard.'
    : 'Administrator sign-in has not been configured yet. Ask the project maintainer to complete the Google setup.';
}).catch(() => { document.querySelector('#login-status').textContent = 'Could not reach the server. Refresh to try again.'; });
