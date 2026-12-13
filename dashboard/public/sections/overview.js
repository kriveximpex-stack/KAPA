/* sections/overview.js – Overview (#overview-root): enquiry stat tiles, recent enquiries, quotations count and a setup checklist
 * for the owner. Loads /api/admin/overview (one Apps Script call) and degrades gracefully when Google Sheets is not configured. */
(function () {
  'use strict';
  const { h, api, onTab } = window.AdminUI;
  const root = document.getElementById('overview-root');
  if (!root) return;
  let loading = false;
  const go = (tab) => () => window.AdminTabs?.show(tab);
  const when = (iso) => { const d = new Date(iso); return iso && !Number.isNaN(d.getTime()) ? d.toLocaleDateString() : '—'; };
  const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-');

  async function load() {
    if (loading) return;
    loading = true;
    if (!root.children.length) root.replaceChildren(h('p', { class: 'muted', role: 'status' }, 'Loading overview…'));
    try {
      // Quotations are optional: a 404/503 just hides the tile.
      const [data, quotes, integ] = await Promise.all([
        api('GET', '/api/admin/overview'),
        api('GET', '/api/admin/quotations?limit=1').catch(() => null),
        api('GET', '/api/admin/integrations').catch(() => null),
      ]);
      render(data, quotes, integ);
    } catch (e) {
      root.replaceChildren(h('div', { class: 'card' }, h('p', { class: 'warn', role: 'alert' }, `The overview could not be loaded: ${e.message}`),
        h('button', { class: 'btn', type: 'button', onclick: load }, 'Try again')));
    } finally { loading = false; }
  }

  function tile(value, label, tab, hint) {
    return h('button', { class: 'stat ov-stat', type: 'button', onclick: tab ? go(tab) : null, disabled: !tab, title: hint || null },
      h('strong', {}, value == null ? '—' : String(value)), h('small', {}, label));
  }

  function render(d, quotes, integ) {
    const s = d.stats;
    const hasQuotes = quotes && typeof quotes.total === 'number';
    const tiles = s || hasQuotes ? h('div', { class: 'stats ov-stats', role: 'group', 'aria-label': 'Key numbers' },
      s ? [tile(s.byStatus?.New || 0, 'New enquiries', 'enquiries', 'Enquiries waiting for a reply'), tile(s.last7Days, 'Enquiries in the last 7 days', 'enquiries'),
        tile(s.last30Days, 'Last 30 days', 'enquiries'), tile(s.total, 'All enquiries', 'enquiries')] : null,
      hasQuotes ? tile(quotes.total, 'Quotations', 'quotations') : null) : null;

    let note = null;
    if (!d.sheetsConfigured) note = h('div', { class: 'ov-note' }, h('p', {}, 'Google Sheets is not connected yet, so online enquiries cannot be saved or shown. Customers can still contact you by WhatsApp and email.'),
      h('button', { class: 'btn sm', type: 'button', onclick: go('integrations') }, 'Open Integrations'));
    else if (d.statsError) note = h('div', { class: 'ov-note' }, h('p', {}, `Enquiry numbers are not available right now: ${d.statsError}`),
      h('button', { class: 'btn sm', type: 'button', onclick: load }, 'Try again'), ' ', h('button', { class: 'btn sm', type: 'button', onclick: go('integrations') }, 'Open Integrations'));

    const recent = h('div', { class: 'card ov-recent' }, h('div', { class: 'ov-card-head' }, h('h2', {}, 'Latest enquiries'),
      h('button', { class: 'btn sm', type: 'button', onclick: go('enquiries') }, 'View all')),
      !s ? h('p', { class: 'muted' }, 'Enquiries appear here once Google Sheets is connected.')
        : !s.recent.length ? h('p', { class: 'muted' }, 'No enquiries yet. They appear here as soon as a customer sends the form on your website.')
          : h('ul', { class: 'ov-list' }, s.recent.map((e) => h('li', {},
            h('button', { class: 'ov-enquiry', type: 'button', onclick: () => (window.AdminEnquiries ? window.AdminEnquiries.open(e.enquiryId) : window.AdminTabs?.show('enquiries')) },
              h('span', { class: 'ov-name' }, h('strong', {}, e.name || 'Customer'), e.company ? h('span', { class: 'muted' }, ` · ${e.company}`) : null),
              h('span', { class: 'muted small' }, `${when(e.submittedAt)} · ${e.products} product${e.products === 1 ? '' : 's'}, ${e.cartons} CTN`)),
            h('span', { class: `chip-status enq-st enq-st-${slug(e.status)}` }, e.status)))));

    const drive = integ ? integ.uploadsEnabled : d.uploadsEnabled;
    const checks = [
      { ok: d.sheetsConfigured && !d.statsError, label: 'Google Sheets connected', help: d.sheetsConfigured ? (d.statsError ? 'Configured, but not answering. Check the connection.' : 'Online enquiries are saved to your spreadsheet.') : 'Needed to receive online enquiries.', tab: 'integrations', action: 'Check connection' },
      { ok: !!drive, label: 'Google Drive folder for customer files', help: drive ? 'Customers can attach photos and PDFs.' : 'Optional. Lets customers attach photos and PDFs (see the Attachments guide).', tab: 'attachments', action: 'Open Attachments', optional: true },
      { ok: !!d.form?.published, label: 'Enquiry form reviewed and published', help: d.form?.published ? `Form version ${d.form.version}${d.form.hasDraft ? ' – you have unpublished changes' : ''}.` : 'Check the questions customers are asked, then press Publish.', tab: 'form-settings', action: 'Open form settings' },
      { ok: !!d.theme?.published, label: 'Website colours and fonts published', help: d.theme?.published ? (d.theme.hasDraft ? 'You have unpublished theme changes.' : 'Your theme is live.') : 'Optional. Pick your brand colours.', tab: 'theme', action: 'Open Theme Settings', optional: true },
      { ok: (d.reels?.count || 0) > 0 && d.reels?.enabled, label: 'Instagram reels added', help: d.reels?.count ? `${d.reels.count} reel${d.reels.count === 1 ? '' : 's'}${d.reels.enabled ? ' shown on the homepage' : ' added, but the section is switched off'}.` : 'Optional. Show product videos on the homepage.', tab: 'reels', action: 'Open Reels', optional: true },
      { ok: !!d.pricing?.enabled, label: 'Product prices set up', help: d.pricing?.enabled ? `${d.pricing.priced} product price${d.pricing.priced === 1 ? '' : 's'}${d.pricing.publicVisible ? ', shown on the website' : ', private (quotations only)'}.` : 'Optional. Prices are used for quotations and, if you choose, shown on the website.', tab: 'pricing', action: 'Open Product Pricing', optional: true },
    ];
    const done = checks.filter((c) => c.ok).length;
    const checklist = h('div', { class: 'card ov-checklist' },
      h('div', { class: 'ov-card-head' }, h('h2', {}, 'Setup checklist'), h('span', { class: 'muted' }, `${done} of ${checks.length} done`)),
      h('ul', { class: 'ov-checks' }, checks.map((c) => h('li', { class: c.ok ? 'done' : '' },
        h('span', { class: 'ov-mark', 'aria-hidden': 'true' }, c.ok ? '✓' : c.optional ? '○' : '!'),
        h('span', { class: 'ov-check-text' }, h('strong', {}, c.label), h('span', { class: 'visually-hidden' }, c.ok ? ' – done.' : ' – not done yet.'), h('small', { class: 'help' }, c.help)),
        h('button', { class: 'btn sm', type: 'button', onclick: go(c.tab) }, c.ok ? 'Open' : c.action)))),
      h('p', { class: 'help' }, 'After changing website settings, use “Publish to GitHub” to update the live site.'));

    root.replaceChildren(
      h('div', { class: 'row ov-actions' },
        h('a', { class: 'btn primary', href: '/preview/', target: '_blank', rel: 'noopener' }, '↗ View website'),
        h('button', { class: 'btn', type: 'button', onclick: go('enquiries') }, '📨 Enquiries'),
        h('button', { class: 'btn', type: 'button', onclick: load }, '↻ Refresh')),
      ...[note, tiles, h('div', { class: 'ov-grid' }, recent, checklist)].filter(Boolean)); // replaceChildren would print "null"
  }

  onTab('overview', load);
  if (!window.AdminTabs || window.AdminTabs.current() === 'overview') load();
})();
