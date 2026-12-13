# Product pricing and quotations

Two optional features. Prices are **private by default**. The website only shows a price if you switch pricing on, choose to
show prices publicly, and leave that product's own "Show on website" switch on. There is no online payment.

## Product Pricing (dashboard → Catalogue → Product Pricing)

1. **Website price settings**
   - *Enable pricing*: the main switch. When it is off, the website shows no prices, product buttons say **+ Request quote**
     and the enquiry drawer's submit button says **Request quote**. Your saved prices are kept.
   - *Show prices publicly*: when it is off, your prices are used only for quotations and the website shows none.
   - *Show estimate*: shows customers an estimated order value in their enquiry list.
   - A summary line says, in plain words, what the website will show.
2. **Prices**: type a price per carton (CTN) next to a product to add one, and clear it to remove the price. Set the MOQ in cartons
   (default 1). *Price on* uses the price. *Show on website* lets customers see it. Search, the "with/without a price" filter and the
   bulk buttons (show/hide listed prices, set MOQ for listed) only affect the products currently listed. Wrong values (for example
   `12.345` or `0`) are marked straight away and must be fixed before you save.
3. The **Live preview** shows the products page with your unpublished prices.
4. **Save draft** keeps your work. **Publish prices** updates `site/data/pricing.json`. Then use *Publish to GitHub* to update the
   live website.

What customers see when prices are public: "₹1,250 / CTN" and "MOQ 5 CTN" on product cards and in the product window, and
"Price on request" for products that have no public price. The enquiry drawer shows each line's estimate, an **Estimated order
value** total, and the note "Estimate only – excludes taxes and delivery. Final prices in our quotation." If the quantity is below
the MOQ, a hint appears, but customers can still send the enquiry.

### Data

| Where | What |
|---|---|
| `dashboard/private/published/pricing.json` (+ drafts) | Full copy, including hidden prices. Never published. |
| `site/data/pricing.json` | Public projection. Exactly `{ "enabled": false }` unless both global switches are on. Otherwise it holds only prices that are on **and** public, for active products: `{ pricePerCtn, moqCtn }`. Saving Products (content editor) rewrites this file straight away from the published pricing, so hiding or deleting a product removes its price without republishing pricing (showing it again brings the saved price back). |
| Google Sheets → **Product_Pricing** | One row per Product ID (`pricing.sync`, apps-script/Pricing.gs). Removed prices keep their row, marked not enabled and not public. Rows are never deleted. |
| Google Sheets → **Website_Settings** `pricing_settings` | The three switches and the currency. |

Validation (server-side, Node and Apps Script): price > 0 and ≤ 1,00,00,000 with at most 2 decimals; MOQ is a whole number ≥ 1;
switches must be true or false; currency INR only. Prices for products that no longer exist are dropped, and the dashboard shows a
notice before they are removed. `products.json` never contains prices.

## Quotations (dashboard → Customers → Quotations)

- **+ New quotation**, or **Create quotation** on an enquiry (the Enquiries section calls
  `window.AdminQuotations.createFromEnquiry(enquiry)`). Starting from an enquiry pre-fills the customer details, the products and
  quantities (CTN), and the unit prices from your private Product Pricing. The address is built from a custom form field whose
  label contains "Address" (not an email/web address) plus City, State and PIN; GSTIN comes from a custom field labelled "GSTIN"
  or "GST" / "GST No." (labels as saved with the enquiry, else the current form). Lines without a saved price are listed so you can fill
  them in. The draft is only saved when you click **Save quotation**.
- The editor has these parts: customer, your company (from Quotation settings), quotation date and "valid until", product lines
  (product picker or a custom item, quantity in CTN, unit price, live line totals), additional charges (for example delivery), taxes,
  notes, and terms. **No tax is ever added automatically.** Use your tax presets or *+ Custom tax*. Each tax is calculated on
  subtotal + charges.
- **Preview** shows the printable quotation. **Download PDF** creates a PDF with Google (Apps Script). If Google is not connected,
  use **Print / Save as PDF** (the browser print dialog, which prints only the quotation).
- **Status**: Draft → Sent / Accepted / Rejected / Expired (each change asks you to confirm first). Marking a quotation **Sent** also
  changes the linked enquiry's status to **Quotation Sent**, but only if *Quotation Sent* is still in your enquiry status list
  (Manage statuses) and the enquiry's current status comes before it in that list (with the default list: *New* or *Contacted*).
  If you renamed or removed *Quotation Sent*, the enquiry is left unchanged. When the validity
  date has passed on a Sent quotation, the list and the editor suggest marking it Expired. Data is never changed automatically.
- **Quotation settings**: company name, address, phone, email, GSTIN (taken from Company details at first), logo (PNG/JPG under
  400 KB is embedded in PDFs), default validity in days (15), number prefix (`Q` gives `Q-2026-0001`), default terms and tax
  presets. These are kept private (`dashboard/private`) and copied to Website_Settings as `quotation_settings`.

### Money rules (apps-script/Quotations.gs is authoritative)

All amounts are recalculated by Apps Script in whole paise. Totals sent by the browser are ignored. Node also removes them before
forwarding.

- line = quantity × round(unit price × 100)
- subtotal = sum of lines; charges = sum of charges
- each tax = round-half-up((subtotal + charges) × rate %)
- grand total = subtotal + charges + taxes

Example: 3 × ₹333.33 = ₹999.99; + delivery ₹150.50; GST 18 % = ₹207.09; grand total ₹1,357.58.

Limits: 1–100 lines, quantity 1–10,00,000 whole cartons, unit price 0–1,00,00,000 (2 decimals), products subtotal at most
₹1,00,00,00,00,000 (1e13 paise, so every sum stays an exact integer; checked by the dashboard, Node and Apps Script), ≤ 20 charges, ≤ 10 taxes with rates
from 0 to 100 %, text length limits, valid dates with "valid until" not before the quotation date, and status in the list above.

### Sheets layout

- **Quotations**: one row per quotation. Customer/Company Details, Tax Configuration JSON and Additional Charges JSON are stored as
  JSON. Totals are numbers, plus Currency, Revision, Last Updated, Updated By, Notes, Terms and PDF File ID.
- **Quotation_Items**: rows use deterministic Item IDs `<Quotation ID>-<n>`. When a quotation is saved with fewer lines, its surplus
  rows are blanked and marked `REMOVED`. Other quotations' rows are never touched and no row is ever deleted.
- Numbers are sequential per prefix and year, using the Script Property `QUOTATION_SEQ_<PREFIX>_<YEAR>` under the script lock.
- Each save checks the **Revision**. If someone else saved first, you get "This record was changed elsewhere. Reload it and try
  again."
- All customer text is written formula-safe (`'=…`) and returned unchanged.

### API (admin only: session + CSRF/Origin for writes)

`GET/POST /api/admin/quotations` (list `?q=&status=&offset=&limit=` / create), `GET/PUT /api/admin/quotations/:id`
(PUT needs `revision`), `POST /api/admin/quotations/:id/status {status, revision}`, `POST /api/admin/quotations/:id/pdf` (CSRF; creates the PDF and saves a private Drive copy, so it is not a GET)
(`application/pdf`, `Content-Disposition: attachment; filename="Quotation-<id>.pdf"`, no-store),
`POST /api/admin/quotations/from-enquiry/:enquiryId` (returns `{ quotation, missingPrices }`; nothing is saved).
Settings use the generic document routes: `/api/admin/docs/quotation-settings`.

## Google / Apps Script setup

1. Copy `apps-script/Pricing.gs` and `apps-script/Quotations.gs` into the Apps Script project, next to the other `.gs` files,
   and deploy a **new version** of the web app.
2. The Product_Pricing, Quotations and Quotation_Items sheets are already part of the schema. If *Verify Sheets connection*
   reports missing columns, click *Upgrade sheet structure*. It only adds columns.
3. PDFs are made with `Utilities.newBlob(html).getAs('application/pdf')`. No extra setup is needed.
4. Optional private Drive copy of each PDF: set the Script Property `DRIVE_FOLDER_ID` (the same private folder used for customer
   attachments). The PDF is uploaded with the `drive.file` and `script.external_request` scopes already listed in
   `apps-script/appsscript.json`, and its File ID is stored in the PDF File ID column. The file is never shared and no link is shown.
5. The administrator email (or `LOCAL_ADMIN_EMAIL` while dashboard sign-in is off) must be in the `ADMIN_EMAILS` Script Property.

## Limitations

- INR only. No payments, invoices or GST e-invoicing. Taxes are simple percentage lines on subtotal + charges.
- Quotations need Google Sheets. Without it you can prepare and print a quotation, but you cannot save or list it.
- Server PDFs embed only PNG/JPEG logos up to 400 KB. Google's HTML-to-PDF conversion supports only basic CSS, so the browser
  print view and the PDF look similar but not identical.
- The quotation list loads up to 100 rows per page from the sheet, and search is a simple text match. This is enough for small B2B
  volumes.
- Unit prices pre-filled from Product Pricing use the **published** price list (prices that are switched on, public or not).
