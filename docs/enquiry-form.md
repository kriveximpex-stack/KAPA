# Dynamic enquiry form and CTN quantities

## What it does

- The owner decides which details customers fill in when they send an enquiry (**Dashboard → Enquiry Form Settings**).
- The enquiry drawer on the homepage and the products page shows those fields. Each field has a visible label, a required marker, help text and the right mobile keyboard. The browser checks answers with the same rules as the server.
- Every product in the enquiry list has a quantity stepper: **[ − ] [ 5 ] CTN [ + ]**. Quantities are whole cartons from 1 to 1,000,000. Lists saved by older versions of the site (for example `"5 cartons"`) are converted automatically, here to 5. Anything that cannot be read becomes 1.
- Online submissions are saved to Google Sheets (`Enquiries` + `Enquiry_Items`) together with a **snapshot of the field labels**. Renaming or removing a field later never changes or breaks old enquiries.
- WhatsApp and email still work without Google. Their message lists every product with its `N CTN` quantity and every field the customer filled in. Only the name is required for these.

## How the owner uses it

1. Open **Enquiry Form Settings**.
2. Use **Edit** on a field to change its label, answer type, whether it is required, the answer check (email, Indian mobile, international phone, Indian PIN code), example text, help text, minimum/maximum length or value, and the dropdown choices (one per line).
3. Use **Show** to hide a field without deleting it. Change the order by dragging the ⠿ handle, by focusing the handle and pressing ↑/↓, or with the ↑ ↓ buttons.
4. Use **+ Add field** for your own questions, for example a GST number.
5. The **Live preview** on the right shows the real website form with your unpublished changes, and you can type in it to try the checks.
6. Use **Save draft** to keep working later, and **Publish changes** to put the form on the website files and copy it to Google Sheets (`Enquiry_Fields`). Then use **Publish to GitHub** to update the live site. **Cancel changes** throws the draft away. **Reset to default** loads the original form as a draft.

Rules the dashboard enforces (on the server, not only in the browser):

- Built-in fields (name, company, email, mobile, PIN code, city, state, requirements, reference files) can be hidden but not removed. Their type can change only to a compatible one: city can be text or a dropdown, state a dropdown or text, and requirements long or short text. **Your name** must stay switched on and required.
- At most one file upload field (the built-in "Reference images or PDF").
- Labels are 1–80 characters. A dropdown has up to 100 choices of up to 100 characters each. The maximum length is at most 4000.
- If "Customers must give an email address or a mobile number" is on, at least one of those two fields must be shown.
- The email check (site form, gateway `dashboard/lib/validation.js`, Apps Script `Enquiries.gs`, dashboard enquiry edit) refuses `?`, `&`, `%` and `#` anywhere in the address. These are URL characters: with them an "address" such as `a?cc=someone@evil.com&subject=…` would add a CC, subject and body to the owner's reply link. Real customer addresses do not use them.
- Removing a field that was published before only **archives** it: it is kept, hidden, and listed under "Removed fields" with a **Restore** button. Fields that were never published are deleted.
- New fields get a permanent ID from the server (`f_` + 8 characters). IDs never change, even when the label does.

## Data and contracts (for developers)

- Store document `form` (`dashboard/features/enquiry-form.js`): `{ version, requireContact, fields:[{ id, label, type, required, validation, order, active, options, placeholder, help, minLength, maxLength, min, max, core, archived? }] }`. The server increments `version` on every publish. The private full copy is kept in `dashboard/private/published/form.json`. The public projection (active fields only, sorted, no internal flags) is written to `site/data/form.json`. A default `site/data/form.json` (version 1) ships with the site.
- `GET /api/public/config` → `{ enquiriesEnabled, token, quantityUnit:'CTN', formVersion, form, uploads }`. The browser uses `form` from this response when it is available, because it is the version the server validates against. It falls back to `data/form.json`, and then to the default form built into `enquiry.js`.
- `POST /api/public/enquiries` body: `{ submissionKey, formVersion, fields:{id:value}, items:[{productId, quantity}], attachments:[uploadId], token, website }`. `validateEnquiry` (dashboard/lib/validation.js) checks this against the **published** form:
  - It rejects unknown or inactive field ids and enforces types and rules.
  - It ignores client labels, prices and names.
  - If `formVersion` does not match, the response is **409** `{ code:'FORM_OUTDATED', formVersion }`. The browser then reloads the form, keeps what the customer typed and asks them to check and resend.
- Forwarded to Apps Script `enquiries.submit`: `{ submissionKey, formVersion, fields, fieldSnapshot:{id:{label,type}}, items:[{productId, productName, quantity, unit:'CTN', notes}], attachmentCount }`. Apps Script checks the payload again and maps core ids to columns: name → Customer Name, company → Company Name, email → Email, phone → Phone Number, pincode → PIN Code, city → City, state → State, message → Customer Message. All values go into `Field Values JSON`, and the snapshot goes into `Field Snapshot JSON` and `Form Version`. Writes stay idempotent (submission key + payload hash) and formula-safe.
- Apps Script `form.sync` (apps-script/Form.gs) upserts one `Enquiry_Fields` row per Field ID. Rows for fields no longer in the form get `Active=false` and the publication state `Removed`. Rows are never deleted.
- Site hooks (`site/assets/js/enquiry.js`): `window.StationeryEnquiryForm` = `{ render(container, config, {values}), validate, read, entries, check, apply(config), preview(config), onFileField(cb), DEFAULT_FORM }`.
  - `onFileField(cb)` calls `cb(containerElement, field)` for each `<div class="file-field" data-field-id>`, including ones re-rendered later. The attachments feature uses it to mount its upload widget.
  - On submit, the form sends `window.StationeryUploads?.getUploadIds?.() || []` as `attachments`.
  - After a successful save, the event `stationery:submitted` `{enquiryId}` is fired.
- Enquiry list items in localStorage (`enquiryList`) have `qty` as an **integer**. The `stationery:enquiry` `{list}` event fires on every quantity change, so price estimates can update live.

## Apps Script / Google setup

1. Copy `apps-script/Form.gs` and the updated `apps-script/Enquiries.gs` into the Apps Script project, then deploy a new version of the web app.
2. In the dashboard, open **Integrations** and click **Verify Sheets connection**. If it offers **Upgrade sheet structure**, click it. No new columns are needed beyond schema version 2.
3. Publish the form once from **Enquiry Form Settings** to fill `Enquiry_Fields` with the current labels.

## Limitations

- The file field is a placeholder ("being enabled") until the attachments feature mounts its upload widget.
- Customers' typed details are kept only in memory. They are not saved when the page is reloaded, on purpose, so no personal data is stored in the browser.
- A customer whose page shows an older form gets a 409 and must check the form and press Submit again. Their values are kept.
- The archive keeps removed fields in the private dashboard copy and in Sheets. The public `form.json` contains only active fields.
