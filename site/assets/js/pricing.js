/* pricing.js – optional product prices (docs/pricing-quotations.md).
 * Reads the PUBLIC projection data/pricing.json ({ enabled:false } or { enabled, currency, showEstimate, items:{ id:{ pricePerCtn, moqCtn } } }).
 * - Enabled: fills every [data-price-slot] with "₹1,250 / CTN · MOQ 5 CTN" (or "Price on request") and shows a per-line and total
 *   estimate in the enquiry drawer (#enquiry-estimate). MOQ is a hint only – it never blocks an enquiry.
 * - Disabled: no prices anywhere; product buttons read "+ Request quote" and the drawer submit button "Request quote".
 * No payment processing. window.StationeryPricing.render(publicPricing) is used by the dashboard live preview.
 */
(function () {
  'use strict';
  const S = () => window.Stationery;
  const ESTIMATE_NOTE = 'Estimate only – excludes taxes and delivery. Final prices in our quotation.';
  let P = { enabled: false }, previewing = false, started = false;

  const valid = (p) => !!p && typeof p === 'object' && p.enabled === true && p.items && typeof p.items === 'object';
  const fmt = (rupees) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: Number.isInteger(rupees) ? 0 : 2, maximumFractionDigits: 2 }).format(rupees);
  const priceOf = (id) => {
    if (!valid(P) || !Object.prototype.hasOwnProperty.call(P.items, id)) return null;
    const it = P.items[id], price = Number(it && it.pricePerCtn);
    return Number.isFinite(price) && price > 0 ? { price, moq: Number.isInteger(it.moqCtn) && it.moqCtn > 1 ? it.moqCtn : 1 } : null;
  };
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

  /* ---------- Price slots (cards + product modal) ---------- */
  function fillSlots(root) {
    (root || document).querySelectorAll('[data-price-slot]').forEach((slot) => {
      slot.replaceChildren();
      slot.hidden = !valid(P);
      if (!valid(P)) return;
      const pr = priceOf(slot.dataset.priceSlot);
      if (!pr) { slot.append(el('span', 'price-request', 'Price on request')); return; }
      const amount = el('span', 'price-amount', fmt(pr.price));
      amount.append(el('span', 'price-unit', ' / CTN'));
      slot.append(amount);
      if (pr.moq > 1) slot.append(el('span', 'price-moq', `MOQ ${pr.moq.toLocaleString('en-IN')} CTN`));
    });
    relabel(root);
  }

  /* ---------- Button labels (text only – ids and attributes are untouched) ---------- */
  function setLabel(node, text) {
    if (!node) return;
    if (node.dataset.pricingLabel === undefined) node.dataset.pricingLabel = node.textContent;
    node.textContent = text == null ? node.dataset.pricingLabel : text;
  }
  function relabel(root) {
    const quote = !valid(P);
    (root || document).querySelectorAll('button[data-add]').forEach((b) => setLabel(b, quote ? '+ Request quote' : null));
    setLabel(document.getElementById('submit-enquiry'), quote ? 'Request quote' : null);
  }

  /* ---------- Enquiry drawer estimate ---------- */
  function estimate() {
    const box = document.getElementById('enquiry-estimate'), items = document.getElementById('enquiry-items');
    if (!box || !items || !S()) return;
    const list = S().loadEnquiry();
    const rows = items.querySelectorAll('.enq-row');
    const show = valid(P) && P.showEstimate !== false;
    let total = 0, priced = 0, unpriced = 0;
    list.forEach((it, i) => {
      const row = rows[i];
      row?.querySelectorAll('[data-pricing-line]').forEach((n) => n.remove());
      // Read the quantity being typed (input events may arrive before main.js stores it).
      const input = items.querySelector(`[data-qty="${i}"]`);
      const typed = input && /^\d+$/.test(input.value) ? Number(input.value) : NaN;
      const qty = typed >= 1 ? Math.min(typed, 1000000) : Math.max(1, Number(it.qty) || 1);
      const pr = priceOf(it.id);
      if (!pr) { unpriced++; return; }
      const linePaise = qty * Math.round(pr.price * 100);
      total += linePaise; priced++;
      const info = row?.querySelector('.enq-info');
      if (!info) return;
      if (show) info.append(el('small', 'enq-price', `${qty.toLocaleString('en-IN')} CTN × ${fmt(pr.price)} = ${fmt(linePaise / 100)}`));
      if (qty < pr.moq) info.append(el('small', 'enq-moq-hint', `Minimum order is ${pr.moq.toLocaleString('en-IN')} CTN. You can still send this enquiry.`));
      info.querySelectorAll('.enq-price, .enq-moq-hint').forEach((n) => n.setAttribute('data-pricing-line', ''));
    });
    box.replaceChildren();
    box.hidden = !(show && priced);
    if (box.hidden) return;
    const head = el('div', 'est-total');
    head.append(el('span', '', 'Estimated order value'), el('strong', '', fmt(total / 100)));
    box.append(head);
    if (unpriced) box.append(el('p', 'est-note', `${unpriced} ${unpriced === 1 ? 'item is' : 'items are'} priced on request and not included.`));
    box.append(el('p', 'est-note', ESTIMATE_NOTE));
  }

  function apply(pricing) {
    P = valid(pricing) ? pricing : { enabled: false };
    document.documentElement.classList.toggle('pricing-on', valid(P));
    fillSlots(document);
    estimate();
  }

  function start() {
    if (started) return;
    started = true;
    S().getJSON('pricing').then((p) => { if (!previewing) apply(p); }).catch(() => { if (!previewing) apply({ enabled: false }); });
  }

  document.addEventListener('stationery:rendered', (e) => { fillSlots(e.detail && e.detail.root); if (e.detail && e.detail.kind === 'grid') estimate(); });
  document.addEventListener('stationery:enquiry', estimate);
  document.addEventListener('input', (e) => { if (e.target.closest && e.target.closest('#enquiry-items')) estimate(); });
  document.addEventListener('stationery:ready', start);
  if (S() && S().ready) start();

  window.StationeryPricing = {
    /** Dashboard preview: render a public pricing projection and ignore the published file from now on. */
    render(publicPricing) { previewing = true; apply(publicPricing); },
    format: fmt,
    get current() { return P; },
  };
})();
