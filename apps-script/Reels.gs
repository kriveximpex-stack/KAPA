/* Instagram Reels Collection: mirrors the published reel list into Instagram_Reels (one row per Reel ID).
 * Rows for reels removed from the dashboard are kept and marked 'Removed' – never deleted. */
var OPERATIONS = OPERATIONS || {};
var REEL_ID_ = /^r_[A-Za-z0-9]{10,24}$/;
var REEL_URL_ = /^https:\/\/www\.instagram\.com\/reel\/[A-Za-z0-9_-]{5,40}\/$/;

function reelThumb_(value) {
  value = text_(value, 1000, false);
  if (!value) return '';
  if (/[\s"'<>\\()`]/.test(value)) throw new Error('INVALID');
  if (/^https:\/\//i.test(value)) return value;
  if (value.charAt(0) === '/' || value.indexOf(':') >= 0 || value.split('/').indexOf('..') >= 0) throw new Error('INVALID');
  return value;
}

OPERATIONS['reels.sync'] = { admin: true, lock: true, maxBytes: 200000, run: function (p, actor) {
  if (!p || Object.prototype.toString.call(p.items) !== '[object Array]' || p.items.length > 60) throw new Error('INVALID');
  var seenIds = {}, seenUrls = {};
  var items = p.items.map(function (item) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !REEL_ID_.test(item.id) || seenIds[item.id]) throw new Error('INVALID');
    if (typeof item.url !== 'string' || !REEL_URL_.test(item.url) || seenUrls[item.url.toLowerCase()]) throw new Error('INVALID');
    if (typeof item.active !== 'boolean') throw new Error('INVALID');
    seenIds[item.id] = true; seenUrls[item.url.toLowerCase()] = true;
    return { id: item.id, url: item.url, thumbnail: reelThumb_(item.thumbnail), caption: text_(item.caption, 150, false), active: item.active };
  });
  var table = table_('Instagram_Reels'), now = new Date().toISOString(), existing = {};
  rows_(table).forEach(function (r) { var id = String(value_(table, r.row, 'Reel ID')); if (id) existing[id] = r; });
  var changed = 0, removed = 0;
  items.forEach(function (item, i) {
    var record = { 'Instagram Reel URL': item.url, 'Custom Thumbnail Reference': item.thumbnail, Caption: item.caption, 'Display Order': i + 1, Active: item.active, 'Publication State': 'Published' };
    var old = existing[item.id];
    if (old) {
      var same = Object.keys(record).every(function (k) { return String(unformula_(value_(table, old.row, k))) === String(record[k]); });
      if (same) return;
      record.Version = Number(value_(table, old.row, 'Version') || 0) + 1;
      record['Last Updated'] = now;
      patch_(table, old.n, record);
    } else {
      record['Reel ID'] = item.id; record.Version = 1; record['Last Updated'] = now;
      append_(table, record);
    }
    changed++;
  });
  Object.keys(existing).forEach(function (id) {
    if (seenIds[id] || REEL_ID_.test(id) === false) return;
    var r = existing[id];
    if (value_(table, r.row, 'Publication State') === 'Removed') return;
    patch_(table, r.n, { Active: false, 'Publication State': 'Removed', Version: Number(value_(table, r.row, 'Version') || 0) + 1, 'Last Updated': now });
    removed++;
  });
  SpreadsheetApp.flush();
  return { reels: items.length, changed: changed, removed: removed };
} };
