/*
 * Product pricing mirror (docs/pricing-quotations.md). The dashboard is the source of truth; publishing
 * the 'Product Pricing' section upserts one Product_Pricing row per Product ID. Products whose price was
 * removed keep their row (history) but are marked not enabled and not public. Rows are never deleted.
 */
var OPERATIONS = OPERATIONS || {};
OPERATIONS['pricing.sync'] = { admin: true, lock: true, maxBytes: 1500000, run: function (p) { return syncPricing_(p); } };

function pricingNumber_(v, min, max) {
  if (typeof v !== 'number' || !isFinite(v) || v < min || v > max || Math.abs(Math.round(v * 100) - v * 100) > 1e-6) throw new Error('INVALID');
  return Math.round(v * 100) / 100;
}
function syncPricing_(p) {
  if (!p || p.currency !== 'INR' || !Array.isArray(p.items) || p.items.length > 5000) throw new Error('INVALID');
  var seen = {}, clean = p.items.map(function (it) {
    if (!it || typeof it.productId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(it.productId) || seen[it.productId]) throw new Error('INVALID');
    seen[it.productId] = true;
    if (it.pricePerCtn <= 0 || typeof it.enabled !== 'boolean' || typeof it.publicVisible !== 'boolean' || typeof it.moqCtn !== 'number' || it.moqCtn % 1 || it.moqCtn < 1 || it.moqCtn > 1000000) throw new Error('INVALID');
    return { id: it.productId, name: text_(it.productName, 200, false), price: pricingNumber_(it.pricePerCtn, 0.01, 10000000), moq: it.moqCtn, enabled: it.enabled, pub: it.publicVisible };
  });
  var table = table_('Product_Pricing'), now = new Date().toISOString(), existing = {};
  var live = {};
  rows_(table).forEach(function (r) {
    var id = String(value_(table, r.row, 'Product ID'));
    if (id && !existing[id]) { existing[id] = r.n; live[id] = value_(table, r.row, 'Pricing Enabled') !== false || value_(table, r.row, 'Publicly Visible') !== false; }
  });
  clean.forEach(function (it) {
    var record = { 'Product ID': it.id, 'Product Name': it.name, 'Price per CTN': it.price, 'Minimum Order Quantity': it.moq, 'Pricing Enabled': it.enabled, 'Publicly Visible': it.pub, Currency: 'INR', 'Last Updated': now };
    if (existing[it.id]) patch_(table, existing[it.id], record); else append_(table, record);
  });
  var removed = 0;
  Object.keys(existing).forEach(function (id) {
    if (seen[id] || !live[id]) return;
    patch_(table, existing[id], { 'Pricing Enabled': false, 'Publicly Visible': false, 'Last Updated': now });
    removed++;
  });
  SpreadsheetApp.flush();
  return { saved: clean.length, disabled: removed };
}
