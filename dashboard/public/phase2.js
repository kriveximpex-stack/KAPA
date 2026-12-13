'use strict';
(function () {
  // The enquiry list moved to sections/enquiries.js (window.AdminEnquiriesEnhanced); this file now only drives Integrations.
  const $ = s => document.querySelector(s);
  async function request(url, options) {
    const r = await window.adminFetch(url, options);
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Request failed.');
    return data;
  }
  async function integrations() {
    $('#integrations-status').textContent = 'Checking configuration…';
    try {
      const [state, content] = await Promise.all([request('/api/admin/integrations'), request('/api/data')]);
      $('#integration-origin').value = content.integration?.apiBaseUrl || '';
      const signIn = state.dashboardAuth === 'off' ? `turned OFF (local use only; Apps Script must allow ${state.localAdminEmail})` : state.googleSignIn ? 'Google sign-in configured' : 'Google sign-in not configured';
      $('#integrations-status').textContent = `Dashboard sign-in: ${signIn}. Sheets: ${state.sheetsConfigured ? 'configured; connection must be verified' : 'not configured'}. Online enquiries: ${state.enquiriesConfigured ? 'configured' : 'not configured'}. Customer uploads: ${state.uploadsEnabled ? 'enabled' : 'not enabled'}.`;
    } catch (e) { $('#integrations-status').textContent = e.message; }
  }
  $('#check-sheets').addEventListener('click', async () => {
    $('#check-sheets').disabled = true; $('#integrations-status').textContent = 'Checking Google Sheets…';
    try {
      const data = await request('/api/admin/integrations/check', { method: 'POST' });
      $('#integrations-status').textContent = data.needsUpgrade?.length
        ? `Connected, but these worksheets need new columns: ${data.needsUpgrade.join(', ')}. Click "Upgrade sheet structure" (adds columns only; never deletes data).`
        : `Connected to Google Sheets. ${data.sheets} worksheets verified. Drive attachments folder: ${data.driveConfigured ? 'configured' : 'not configured'}. No customer records were changed.`;
      $('#upgrade-sheets').hidden = !data.needsUpgrade?.length;
    } catch (e) { $('#integrations-status').textContent = e.message; }
    finally { $('#check-sheets').disabled = false; }
  });
  $('#upgrade-sheets').addEventListener('click', async () => {
    if (!confirm('Add any missing worksheets and columns to the Google Sheet? Existing rows and columns are never changed or deleted.')) return;
    $('#upgrade-sheets').disabled = true;
    try { const r = await request('/api/admin/integrations/upgrade', { method: 'POST' }); $('#integrations-status').textContent = `Sheet structure is up to date (version ${r.schemaVersion}).`; $('#upgrade-sheets').hidden = true; }
    catch (e) { $('#integrations-status').textContent = e.message; }
    finally { $('#upgrade-sheets').disabled = false; }
  });
  $('#integration-form').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      await request('/api/data/integration', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ apiBaseUrl: $('#integration-origin').value.trim() }) });
      $('#integrations-status').textContent = 'Public API address saved. Publish the site files to update a separately hosted website.';
    } catch (error) { $('#integrations-status').textContent = error.message; }
  });
  document.addEventListener('admin:tab', e => {
    if (e.detail === 'integrations') integrations();
  });
})();
