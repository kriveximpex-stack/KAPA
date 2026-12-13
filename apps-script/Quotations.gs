/*
 * Quotations (docs/pricing-quotations.md).
 *
 * All money is RECOMPUTED here in integer paise – totals sent by the dashboard are ignored:
 *   line      = quantity × unit price (paise, exact)
 *   subtotal  = Σ lines;  charges = Σ additional charges
 *   each tax  = round-half-up((subtotal + charges) × rate% )   (rates have at most 2 decimals)
 *   grand     = subtotal + charges + Σ taxes
 * No tax is ever assumed: a quotation has only the tax lines the administrator added.
 * Quotation IDs are <PREFIX>-<YYYY>-<NNNN>, numbered per year by a Script Property counter under the script lock.
 * Item rows use deterministic Item IDs (<Quotation ID>-<n>); surplus rows from older revisions are blanked and marked
 * REMOVED – rows of other quotations are never touched and no row is ever deleted.
 */
var OPERATIONS = OPERATIONS || {};
OPERATIONS['quotations.save'] = { admin: true, lock: true, maxBytes: 200000, run: function (p, actor) { return saveQuotation_(p, actor); } };
OPERATIONS['quotations.list'] = { admin: true, lock: false, run: function (p) { return listQuotations_(p); } };
OPERATIONS['quotations.get'] = { admin: true, lock: false, run: function (p) { return getQuotation_(quotationId_(p && p.quotationId)); } };
OPERATIONS['quotations.status'] = { admin: true, lock: true, run: function (p, actor) { return setQuotationStatus_(p, actor); } };
OPERATIONS['quotations.pdf'] = { admin: true, lock: true, maxBytes: 700000, run: function (p, actor) { return quotationPdf_(p, actor); } };
// Read-only enquiry lookup used to prefill a quotation (does not modify Enquiries).
OPERATIONS['quotations.enquiry'] = { admin: true, lock: false, run: function (p) { return quotationEnquiry_(p); } };

var QUOTE_STATUSES_ = ['Draft', 'Sent', 'Accepted', 'Rejected', 'Expired'];
var QUOTE_ID_ = /^[A-Z]{1,6}-\d{4}-\d{4,6}$/;
var QUOTE_MAX_SUBTOTAL_ = 1e13; // paise (₹1,00,00,00,00,000) – keeps every sum an exact integer

function quotationId_(v) { if (typeof v !== 'string' || !QUOTE_ID_.test(v)) throw new Error('INVALID'); return v; }
function quoteObj_(v) { return !!v && typeof v === 'object' && Object.prototype.toString.call(v) === '[object Object]'; }
/** Number with at most 2 decimals in [min, max] → integer hundredths (paise / basis points). */
function hundredths_(v, min, max) {
  if (typeof v !== 'number' || !isFinite(v) || v < min || v > max) throw new Error('INVALID');
  var n = Math.round(v * 100);
  if (Math.abs(n - v * 100) > 1e-6) throw new Error('INVALID');
  return n;
}
function quoteDate_(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error('INVALID');
  var d = new Date(v + 'T00:00:00Z');
  if (isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw new Error('INVALID');
  return v;
}
function dateOut_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  return String(v || '').slice(0, 10);
}
function quoteEmail_(v) { text_(v, 200, false); if (v && !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(v)) throw new Error('INVALID'); return v || ''; }
function party_(o, nameRequired) {
  if (!quoteObj_(o)) throw new Error('INVALID');
  return { name: text_(o.name, 160, nameRequired).trim(), company: text_(o.company, 160, false).trim(), address: text_(o.address, 500, false).trim(),
    phone: text_(o.phone, 40, false).trim(), email: quoteEmail_(o.email ? String(o.email).trim() : ''), gstin: text_(o.gstin, 20, false).trim() };
}
/** round-half-up(base × bp / 10000) without leaving the exact-integer range. */
function taxOf_(base, bp) { var q = Math.floor(base / 10000), r = base % 10000; return q * bp + Math.floor((r * bp + 5000) / 10000); }

/** Validates a quotation and recomputes every amount. Returns the clean quotation with paise totals. */
function validateQuotation_(q) {
  if (!quoteObj_(q)) throw new Error('INVALID');
  var out = {
    enquiryId: text_(q.enquiryId, 120, false).trim(),
    customer: party_(q.customer, true),
    company: party_(q.company, true),
    quotationDate: quoteDate_(q.quotationDate),
    validityDate: quoteDate_(q.validityDate),
    currency: q.currency === undefined ? 'INR' : q.currency,
    status: q.status === undefined ? 'Draft' : q.status,
    notes: text_(q.notes, 2000, false),
    terms: text_(q.terms, 2000, false)
  };
  if (out.enquiryId && !/^[A-Za-z0-9_-]{1,120}$/.test(out.enquiryId)) throw new Error('INVALID');
  if (out.currency !== 'INR' || QUOTE_STATUSES_.indexOf(out.status) < 0 || out.validityDate < out.quotationDate) throw new Error('INVALID');
  if (!Array.isArray(q.items) || !q.items.length || q.items.length > 100) throw new Error('INVALID');
  var subtotal = 0;
  out.items = q.items.map(function (it) {
    if (!quoteObj_(it)) throw new Error('INVALID');
    var pid = it.productId == null ? '' : it.productId;
    if (typeof pid !== 'string' || (pid && !/^[A-Za-z0-9_-]{1,100}$/.test(pid))) throw new Error('INVALID');
    if (typeof it.quantity !== 'number' || it.quantity % 1 || it.quantity < 1 || it.quantity > 1000000) throw new Error('INVALID');
    if (it.unit !== undefined && it.unit !== 'CTN') throw new Error('INVALID');
    var unit = hundredths_(it.unitPrice, 0, 10000000), line = it.quantity * unit;
    subtotal += line;
    if (subtotal > QUOTE_MAX_SUBTOTAL_) throw new Error('INVALID');
    return { productId: pid, productName: text_(it.productName, 200, true).trim(), quantity: it.quantity, unit: 'CTN', unitPaise: unit, linePaise: line };
  });
  var charges = q.charges == null ? [] : q.charges, taxes = q.taxes == null ? [] : q.taxes;
  if (!Array.isArray(charges) || charges.length > 20 || !Array.isArray(taxes) || taxes.length > 10) throw new Error('INVALID');
  var chargeTotal = 0;
  out.charges = charges.map(function (c) {
    if (!quoteObj_(c)) throw new Error('INVALID');
    var amount = hundredths_(c.amount, 0, 10000000);
    chargeTotal += amount;
    return { label: text_(c.label, 80, true).trim(), amountPaise: amount };
  });
  var base = subtotal + chargeTotal, taxTotal = 0;
  out.taxes = taxes.map(function (t) {
    if (!quoteObj_(t)) throw new Error('INVALID');
    var bp = hundredths_(t.ratePercent, 0, 100), amount = taxOf_(base, bp);
    taxTotal += amount;
    return { label: text_(t.label, 60, true).trim(), ratePercent: bp / 100, amountPaise: amount };
  });
  out.subtotalPaise = subtotal; out.chargesPaise = chargeTotal; out.taxPaise = taxTotal; out.grandPaise = base + taxTotal;
  return out;
}
var rupees_ = function (paise) { return paise / 100; };

function nextQuotationId_(prefix, year, table) {
  var props = PropertiesService.getScriptProperties(), key = 'QUOTATION_SEQ_' + prefix + '_' + year;
  var n = Number(props.getProperty(key) || 0), id;
  do { n++; id = prefix + '-' + year + '-' + ('000' + n).slice(-Math.max(4, String(n).length)); } while (find_(table, 'Quotation ID', id));
  props.setProperty(key, String(n));
  return id;
}

/** The admin's configured enquiry status list (sent by the dashboard), or null for older callers. */
function quoteEnquiryStatuses_(v) {
  if (v == null) return null;
  if (!Array.isArray(v) || v.length > 20 || v.some(function (x) { return typeof x !== 'string' || x.length > 40; })) throw new Error('INVALID');
  return v;
}
/**
 * Marks a linked enquiry 'Quotation Sent' when it is still at an earlier stage (only Status, Last Updated, Revision, Updated By).
 * statuses = the configured list: nothing happens when 'Quotation Sent' was renamed or removed; "earlier" means listed before it.
 * Without a list (older dashboard) the fixed rule applies: only New or Contacted enquiries change.
 */
function markEnquiryQuoted_(enquiryId, statuses) {
  if (!enquiryId) return false;
  var enquiries = table_('Enquiries'), found = find_(enquiries, 'Enquiry ID', enquiryId);
  if (!found) return false;
  var status = String(value_(enquiries, found.row, 'Enquiry Status') || '');
  if (statuses) {
    var target = statuses.indexOf('Quotation Sent'), at = statuses.indexOf(status);
    if (target < 0 || at < 0 || at >= target) return false;
  } else if (status !== 'New' && status !== 'Contacted') return false;
  // Bump Revision so an admin editing this enquiry elsewhere gets a 'changed elsewhere' (STALE) warning.
  var revision = Number(value_(enquiries, found.row, 'Revision') || 1) + 1;
  patch_(enquiries, found.n, { 'Enquiry Status': 'Quotation Sent', 'Last Updated': new Date().toISOString(), Revision: revision, 'Updated By': 'quotation' });
  return true;
}

function saveQuotation_(p, actor) {
  if (!quoteObj_(p)) throw new Error('INVALID');
  var enquiryStatuses = quoteEnquiryStatuses_(p.enquiryStatuses);
  var q = validateQuotation_(p.quotation), table = table_('Quotations'), items = table_('Quotation_Items');
  var prefix = typeof p.prefix === 'string' && /^[A-Z]{1,6}$/.test(p.prefix) ? p.prefix : 'Q';
  var now = new Date().toISOString(), id, n, revision, previousStatus = '';
  if (p.quotation.quotationId) {
    id = quotationId_(p.quotation.quotationId);
    var found = find_(table, 'Quotation ID', id);
    if (!found) throw new Error('NOT_FOUND');
    var current = Number(value_(table, found.row, 'Revision') || 0);
    if (p.quotation.revision !== current) throw new Error('STALE');
    previousStatus = String(value_(table, found.row, 'Quotation Status') || '');
    n = found.n; revision = current + 1;
  } else {
    id = nextQuotationId_(prefix, q.quotationDate.slice(0, 4), table);
    revision = 1;
  }
  var record = {
    'Quotation ID': id, 'Enquiry ID': q.enquiryId, 'Customer Details': JSON.stringify(q.customer), 'Company Details': JSON.stringify(q.company),
    'Quotation Date': q.quotationDate, 'Validity Date': q.validityDate, Subtotal: rupees_(q.subtotalPaise), Tax: rupees_(q.taxPaise),
    'Tax Configuration JSON': JSON.stringify(q.taxes.map(function (t) { return { label: t.label, ratePercent: t.ratePercent, amount: rupees_(t.amountPaise) }; })),
    'Additional Charges': rupees_(q.chargesPaise), 'Additional Charges JSON': JSON.stringify(q.charges.map(function (c) { return { label: c.label, amount: rupees_(c.amountPaise) }; })),
    'Grand Total': rupees_(q.grandPaise), 'Quotation Status': q.status, Currency: q.currency, Revision: revision, Notes: q.notes, Terms: q.terms,
    'Last Updated': now, 'Updated By': actor.email
  };
  if (n) patch_(table, n, record); else append_(table, record);
  SpreadsheetApp.flush();
  // Replace this quotation's item rows by deterministic Item ID.
  var mine = {};
  rows_(items).forEach(function (r) { if (String(value_(items, r.row, 'Quotation ID')) === id) mine[String(value_(items, r.row, 'Item ID'))] = r.n; });
  q.items.forEach(function (it, i) {
    var itemId = id + '-' + (i + 1);
    var row = { 'Quotation ID': id, 'Item ID': itemId, 'Product ID': it.productId, 'Product Name': it.productName, Quantity: it.quantity,
      'Unit Price': rupees_(it.unitPaise), 'Line Total': rupees_(it.linePaise), 'Quantity Unit': 'CTN', 'Line Order': i + 1 };
    if (mine[itemId]) { patch_(items, mine[itemId], row); delete mine[itemId]; } else append_(items, row);
  });
  Object.keys(mine).forEach(function (itemId) {
    patch_(items, mine[itemId], { 'Product ID': '', 'Product Name': '', Quantity: '', 'Unit Price': '', 'Line Total': '', 'Quantity Unit': 'REMOVED', 'Line Order': '' });
  });
  var enquiryUpdated = q.status === 'Sent' && previousStatus !== 'Sent' ? markEnquiryQuoted_(q.enquiryId, enquiryStatuses) : false;
  SpreadsheetApp.flush();
  var saved = getQuotation_(id);
  saved.enquiryUpdated = enquiryUpdated;
  return saved;
}

function parseJSON_(v, fallback) { try { var x = JSON.parse(unformula_(v) || 'null'); return x === null ? fallback : x; } catch (e) { return fallback; } }
function quotationSummary_(table, row) {
  var get = function (h) { return unformula_(value_(table, row, h)); }, customer = parseJSON_(get('Customer Details'), {});
  return {
    quotationId: String(get('Quotation ID')), enquiryId: String(get('Enquiry ID') || ''), customerName: customer.name || '', customerCompany: customer.company || '',
    quotationDate: dateOut_(get('Quotation Date')), validityDate: dateOut_(get('Validity Date')), status: String(get('Quotation Status') || 'Draft'),
    grandTotal: Number(get('Grand Total') || 0), currency: String(get('Currency') || 'INR'), revision: Number(get('Revision') || 0),
    lastUpdated: String(get('Last Updated') || ''), hasPdf: !!get('PDF File ID')
  };
}
function getQuotation_(id) {
  var table = table_('Quotations'), found = find_(table, 'Quotation ID', id);
  if (!found) throw new Error('NOT_FOUND');
  var get = function (h) { return unformula_(value_(table, found.row, h)); }, items = table_('Quotation_Items');
  var out = quotationSummary_(table, found.row);
  out.customer = parseJSON_(get('Customer Details'), {});
  out.company = parseJSON_(get('Company Details'), {});
  out.taxes = parseJSON_(get('Tax Configuration JSON'), []);
  out.charges = parseJSON_(get('Additional Charges JSON'), []);
  out.subtotal = Number(get('Subtotal') || 0); out.tax = Number(get('Tax') || 0); out.chargesTotal = Number(get('Additional Charges') || 0);
  out.notes = String(get('Notes') || ''); out.terms = String(get('Terms') || ''); out.updatedBy = String(get('Updated By') || '');
  out.items = rows_(items).filter(function (r) {
    return String(value_(items, r.row, 'Quotation ID')) === id && value_(items, r.row, 'Quantity Unit') !== 'REMOVED';
  }).map(function (r) {
    var g = function (h) { return unformula_(value_(items, r.row, h)); };
    return { itemId: String(g('Item ID')), productId: String(g('Product ID') || ''), productName: String(g('Product Name') || ''), quantity: Number(g('Quantity')),
      unit: String(g('Quantity Unit') || 'CTN'), unitPrice: Number(g('Unit Price')), lineTotal: Number(g('Line Total')), order: Number(g('Line Order') || 0) };
  }).sort(function (a, b) { return a.order - b.order; });
  return out;
}

function listQuotations_(p) {
  p = p || {};
  var offset = p.offset === undefined ? 0 : p.offset, limit = p.limit === undefined ? 25 : p.limit;
  if (typeof offset !== 'number' || offset % 1 || offset < 0 || offset > 1000000 || typeof limit !== 'number' || limit % 1 || limit < 1 || limit > 100) throw new Error('INVALID');
  var term = text_(p.q, 100, false).trim().toLowerCase(), status = text_(p.status, 20, false);
  if (status && QUOTE_STATUSES_.indexOf(status) < 0) throw new Error('INVALID');
  var table = table_('Quotations');
  var all = rows_(table).reverse().map(function (r) { return { s: quotationSummary_(table, r.row), customer: parseJSON_(unformula_(value_(table, r.row, 'Customer Details')), {}) }; })
    .filter(function (x) {
      if (!x.s.quotationId || (status && x.s.status !== status)) return false;
      if (!term) return true;
      return [x.s.quotationId, x.s.enquiryId, x.customer.name, x.customer.company, x.customer.email, x.customer.phone].join(' ').toLowerCase().indexOf(term) >= 0;
    });
  var page = all.slice(offset, offset + limit).map(function (x) { return x.s; });
  return { quotations: page, total: all.length, nextOffset: offset + limit < all.length ? offset + limit : null };
}

function setQuotationStatus_(p, actor) {
  if (!quoteObj_(p)) throw new Error('INVALID');
  var enquiryStatuses = quoteEnquiryStatuses_(p.enquiryStatuses);
  var id = quotationId_(p.quotationId);
  if (QUOTE_STATUSES_.indexOf(p.status) < 0 || typeof p.revision !== 'number') throw new Error('INVALID');
  var table = table_('Quotations'), found = find_(table, 'Quotation ID', id);
  if (!found) throw new Error('NOT_FOUND');
  var current = Number(value_(table, found.row, 'Revision') || 0);
  if (p.revision !== current) throw new Error('STALE');
  var previous = String(value_(table, found.row, 'Quotation Status') || '');
  patch_(table, found.n, { 'Quotation Status': p.status, Revision: current + 1, 'Last Updated': new Date().toISOString(), 'Updated By': actor.email });
  var enquiryUpdated = p.status === 'Sent' && previous !== 'Sent' ? markEnquiryQuoted_(String(value_(table, found.row, 'Enquiry ID') || ''), enquiryStatuses) : false;
  SpreadsheetApp.flush();
  return { quotationId: id, status: p.status, revision: current + 1, enquiryUpdated: enquiryUpdated };
}

/* ---------------- PDF ---------------- */
function qEsc_(v) { return String(v === undefined || v === null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
/** Indian digit grouping: 1234567.5 → 12,34,567.50 */
function inr_(rupees) {
  var paise = Math.round(Number(rupees || 0) * 100), neg = paise < 0; paise = Math.abs(paise);
  var whole = String(Math.floor(paise / 100)), frac = ('0' + (paise % 100)).slice(-2);
  var last = whole.slice(-3), rest = whole.slice(0, -3);
  if (rest) last = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + last;
  return (neg ? '-' : '') + last + '.' + frac;
}
function displayDate_(iso) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ''); return m ? m[3] + '/' + m[2] + '/' + m[1] : qEsc_(iso); }
function partyHtml_(title, o) {
  var lines = [o.name ? '<strong>' + qEsc_(o.name) + '</strong>' : '', o.company && o.company !== o.name ? qEsc_(o.company) : '', qEsc_(o.address).replace(/\n/g, '<br>'),
    o.phone ? 'Phone: ' + qEsc_(o.phone) : '', o.email ? 'Email: ' + qEsc_(o.email) : '', o.gstin ? 'GSTIN: ' + qEsc_(o.gstin) : ''];
  return '<td class="party"><div class="label">' + qEsc_(title) + '</div>' + lines.filter(function (l) { return l; }).join('<br>') + '</td>';
}
function quotationHtml_(q, logo) {
  var rows = q.items.map(function (it, i) {
    return '<tr><td>' + (i + 1) + '</td><td>' + qEsc_(it.productName) + '</td><td class="num">' + qEsc_(it.quantity) + ' CTN</td><td class="num">' + inr_(it.unitPrice) + '</td><td class="num">' + inr_(it.lineTotal) + '</td></tr>';
  }).join('');
  var totals = '<tr><td>Subtotal</td><td class="num">' + inr_(q.subtotal) + '</td></tr>';
  q.charges.forEach(function (c) { totals += '<tr><td>' + qEsc_(c.label) + '</td><td class="num">' + inr_(c.amount) + '</td></tr>'; });
  q.taxes.forEach(function (t) { totals += '<tr><td>' + qEsc_(t.label) + ' (' + qEsc_(t.ratePercent) + '%)</td><td class="num">' + inr_(t.amount) + '</td></tr>'; });
  totals += '<tr class="grand"><td>Grand total (INR)</td><td class="num">' + inr_(q.grandTotal) + '</td></tr>';
  var block = function (title, text) { return text ? '<h3>' + qEsc_(title) + '</h3><p class="pre">' + qEsc_(text).replace(/\n/g, '<br>') + '</p>' : ''; };
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Quotation ' + qEsc_(q.quotationId) + '</title><style>' +
    'body{font-family:Arial,Helvetica,sans-serif;color:#1f2937;font-size:11px;margin:24px}h1{font-size:20px;margin:0 0 4px}h3{font-size:12px;margin:16px 0 4px}' +
    'table{width:100%;border-collapse:collapse}.head td{vertical-align:top}.meta{text-align:right}.logo{max-height:60px;max-width:180px;margin-bottom:6px}' +
    '.party{width:50%;vertical-align:top;padding:8px 8px 8px 0}.label{font-size:10px;text-transform:uppercase;color:#6b7280;margin-bottom:4px}' +
    '.items th{background:#f3f4f6;text-align:left;padding:6px;border-bottom:1px solid #d1d5db}.items td{padding:6px;border-bottom:1px solid #e5e7eb}.num{text-align:right}' +
    '.totals{width:45%;margin-left:55%;margin-top:8px}.totals td{padding:4px 6px}.grand td{font-weight:bold;font-size:13px;border-top:2px solid #1f2937}.pre{white-space:pre-wrap}.muted{color:#6b7280}' +
    '</style></head><body>' +
    '<table class="head"><tr><td>' + (logo ? '<img class="logo" src="' + logo + '" alt=""><br>' : '') + '<h1>' + qEsc_(q.company.name) + '</h1></td>' +
    '<td class="meta"><h1>QUOTATION</h1>No. <strong>' + qEsc_(q.quotationId) + '</strong><br>Date: ' + displayDate_(q.quotationDate) + '<br>Valid until: ' + displayDate_(q.validityDate) +
    (q.enquiryId ? '<br><span class="muted">Enquiry ref: ' + qEsc_(q.enquiryId) + '</span>' : '') + '</td></tr></table>' +
    '<table><tr>' + partyHtml_('From', q.company) + partyHtml_('Quotation for', q.customer) + '</tr></table>' +
    '<table class="items"><thead><tr><th>#</th><th>Product</th><th class="num">Quantity</th><th class="num">Unit price (INR / CTN)</th><th class="num">Amount (INR)</th></tr></thead><tbody>' + rows + '</tbody></table>' +
    '<table class="totals">' + totals + '</table>' + block('Notes', q.notes) + block('Terms and conditions', q.terms) +
    '<p class="muted">All amounts in Indian Rupees (INR).</p></body></html>';
}
function quotationPdf_(p, actor) {
  if (!quoteObj_(p)) throw new Error('INVALID');
  var q = getQuotation_(quotationId_(p.quotationId));
  var logo = p.logo === undefined || p.logo === '' ? '' : p.logo;
  if (logo && (typeof logo !== 'string' || logo.length > 600000 || !/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+\/]+={0,2}$/.test(logo))) throw new Error('INVALID');
  var name = 'Quotation-' + q.quotationId + '.pdf';
  var pdf = Utilities.newBlob(quotationHtml_(q, logo), 'text/html', 'Quotation-' + q.quotationId + '.html').getAs('application/pdf').setName(name);
  var bytes = pdf.getBytes(), fileId = '', folder = PropertiesService.getScriptProperties().getProperty('DRIVE_FOLDER_ID');
  if (folder) {
    try { fileId = storeQuotationPdf_(folder, name, bytes, q.quotationId); } catch (e) { fileId = ''; }
    if (fileId) {
      var table = table_('Quotations'), found = find_(table, 'Quotation ID', q.quotationId);
      if (found) patch_(table, found.n, { 'PDF File ID': fileId });
      SpreadsheetApp.flush();
    }
  }
  return { fileName: name, base64: Utilities.base64Encode(bytes), savedToDrive: !!fileId };
}
/** Private Drive copy (drive.file scope): one-request resumable upload into DRIVE_FOLDER_ID. Never shared. */
function storeQuotationPdf_(folder, name, bytes, quotationId) {
  var auth = { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() };
  var start = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id', {
    method: 'post', contentType: 'application/json; charset=UTF-8', muteHttpExceptions: true, followRedirects: false,
    headers: { Authorization: auth.Authorization, 'X-Upload-Content-Type': 'application/pdf', 'X-Upload-Content-Length': String(bytes.length) },
    payload: JSON.stringify({ name: name, mimeType: 'application/pdf', parents: [folder], appProperties: { quotationId: quotationId }, description: 'Private quotation PDF. Do not share.' })
  });
  var all = start.getHeaders(), location = '';
  for (var k in all) if (Object.prototype.hasOwnProperty.call(all, k) && k.toLowerCase() === 'location') location = String(all[k]);
  if (start.getResponseCode() !== 200 || location.indexOf('https://www.googleapis.com/upload/drive/v3/files') !== 0) return '';
  var put = UrlFetchApp.fetch(location, { method: 'put', contentType: 'application/pdf', muteHttpExceptions: true, followRedirects: false,
    headers: { 'Content-Range': 'bytes 0-' + (bytes.length - 1) + '/' + bytes.length }, payload: bytes });
  if (put.getResponseCode() !== 200 && put.getResponseCode() !== 201) return '';
  return String(JSON.parse(put.getContentText()).id || '');
}

/* ---------------- Enquiry lookup (read only) ---------------- */
function quotationEnquiry_(p) {
  if (!quoteObj_(p) || typeof p.enquiryId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(p.enquiryId)) throw new Error('INVALID');
  var table = table_('Enquiries'), found = find_(table, 'Enquiry ID', p.enquiryId);
  if (!found || value_(table, found.row, 'Submission State') !== 'Complete') throw new Error('NOT_FOUND');
  var get = function (h) { return unformula_(value_(table, found.row, h)); };
  var fields = parseJSON_(get('Field Values JSON'), {});
  var core = { name: 'Customer Name', company: 'Company Name', email: 'Email', phone: 'Phone Number', city: 'City', state: 'State', pincode: 'PIN Code' };
  Object.keys(core).forEach(function (k) { if (typeof fields[k] !== 'string' || !fields[k]) fields[k] = String(get(core[k]) || ''); });
  var snapshot = parseJSON_(get('Field Snapshot JSON'), {});
  var items = table_('Enquiry_Items');
  return {
    enquiryId: p.enquiryId, status: String(get('Enquiry Status') || ''), fields: fields, fieldSnapshot: quoteObj_(snapshot) ? snapshot : {},
    items: rows_(items).filter(function (r) { return String(value_(items, r.row, 'Enquiry ID')) === p.enquiryId; }).map(function (r) {
      var g = function (h) { return unformula_(value_(items, r.row, h)); };
      return { productId: String(g('Product ID') || ''), productName: String(g('Product Name') || ''), quantity: Number(g('Quantity')) || 1, unit: String(g('Quantity Unit') || 'CTN') };
    })
  };
}
