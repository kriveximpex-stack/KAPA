# Enquiry management and Overview

## What it does

- **Dashboard → Enquiries** lists every online enquiry saved in Google Sheets. For each one you see the reference, date, customer name and company, email and phone (tap to email or call; the email link is URL-encoded, so a stored address can only ever be the single recipient and cannot add CC, subject or body), the requested products with quantities in CTN, how many files the customer attached, and the status.
- You can **search** (name, company, email, phone, city, products, message or enquiry ID), **filter** by status and by date range, and **sort** (newest, oldest, name, company, status). 25 enquiries load at a time. **Load more** shows the next 25.
- You can **change the status** straight from the list. The change is saved immediately. If saving fails, the old status comes back and you see a message.
- **Details** opens everything about one enquiry:
  - all the details the customer filled in, labelled the way the form looked **when they sent it**. Renaming or removing a form field later never hides old answers.
  - the products table and the total number of cartons
  - the attached files with **Preview** and **Download**
  - **Edit customer details** to correct a typo or add a missing phone number
  - **Create quotation**, which starts a quotation pre-filled from the enquiry
- **Export CSV** downloads the enquiries that match the current filters as a spreadsheet file that opens in Excel or Google Sheets.
- **Manage statuses** lets you rename, add, remove and reorder the statuses (for example New → Contacted → Quotation Sent → Negotiation → Converted → Closed).
- **Overview** is the first page of the dashboard. It shows:
  - the number of new enquiries, enquiries in the last 7 and 30 days, the total, and the number of quotations
  - the five latest enquiries
  - a **setup checklist**: Google Sheets connected, Drive folder for customer files, enquiry form published, theme published, reels added, prices set up. Each item has a button that opens the right page.
  - a **View website** button

## How the owner uses it

1. Open **Enquiries**. New enquiries have the blue **New** status.
2. Type in **Search**, or pick a status, a date range or a sort order. **Clear filters** shows everything again.
3. When you have called or emailed the customer, change the status in the list, for example to **Contacted**.
4. Click **Details** (or the enquiry reference) to see everything. Press **Esc** or **✕** to close.
5. To correct customer details, click **Edit customer details**, change the values and press **Save details**.
   - The first time an enquiry is edited, the values the customer originally sent are kept in Google Sheets (column `Original Field Values JSON`). They are never overwritten, and the details window shows "Customer originally wrote: …" under each changed value.
   - If someone else changed the same enquiry in the meantime (another browser tab, or a quotation marked as sent), you see "This enquiry was changed elsewhere … Reload it". Press **Reload enquiry** and make your change again.
6. **Export CSV** downloads the enquiries matching your current filters.
7. **Manage statuses**:
   - **New** is always first, because every new enquiry starts as New. It cannot be renamed or removed.
   - Use **↑ ↓** to reorder, **Remove** to delete a status from the list, and **+ Add status** to add one (at most 20 statuses, each up to 40 characters, no duplicates).
   - Renaming or removing a status **does not change enquiries that already have it**. They keep the old name, which is still shown and can be changed to a current status.
   - If you remove a status that enquiries are using, you are asked to confirm first.

If Google Sheets is not connected, both pages say so and offer an **Open Integrations** button. The Overview checklist still works.

## Google / Apps Script setup

1. Copy the updated `apps-script/Enquiries.gs` into the Apps Script project. It adds the operations `enquiries.get`, `enquiries.update` and `enquiries.stats`, and the new `enquiries.list` with search and filters. `enquiries.submit` is unchanged.
2. **Deploy → Manage deployments → Edit → New version**.
3. In the dashboard, open **Integrations → Verify Sheets connection**. If it offers **Upgrade sheet structure**, click it. No new columns are needed. Schema version 2 already has `Revision`, `Original Field Values JSON`, `Updated By` and `Attachment Count`.

The status list is saved on this computer (`dashboard/private`, never published) and copied into the `Website_Settings` sheet under the key `admin_settings`.

## Data and contracts (for developers)

- **Store document** `admin-settings` (`dashboard/features/enquiries.js`): `{ enquiryStatuses: string[] }`.
  - It has 1–20 entries, each trimmed to at most 40 characters, unique (ignoring case), with `'New'` first.
  - It has no `publicFile`, and `sheetsKey` is `admin_settings`.
  - Use the generic `/api/admin/docs/admin-settings/...` routes.
- **Admin routes** (auth, plus CSRF/Origin for PATCH):
  - `GET /api/admin/enquiries?q&status&from&to&sort=date|name|company|status&dir=asc|desc&offset&limit≤100` → `{ enquiries, total, nextOffset, statusCounts, statuses }`.
    - `from`/`to` take `YYYY-MM-DD` (a UTC day) or full ISO timestamps. The dashboard sends the start and end of the owner's local day.
    - `statusCounts` respects the search and date filters but ignores the status filter.
  - `GET /api/admin/enquiries/:id` → `{ enquiry, statuses }`. Here `enquiry.originalFields` is present once the enquiry has been edited.
  - `PATCH /api/admin/enquiries/:id` `{ revision, status?, fields? }`:
    - `status` must be in the current status list.
    - `fields` values are validated with the published form's rules (`checkField`). Dropdown answers are accepted as text up to 200 characters, so old answers stay editable. Optional values may be cleared with `''`. The name cannot be cleared. Phone numbers must also match the Apps Script pattern.
    - A stale `revision` returns **409** "changed elsewhere … Reload".
  - `GET /api/admin/enquiries/export.csv?<same filters>` → CSV with a UTF-8 BOM and CRLF line endings. Every cell is quoted (RFC 4180). Cells starting with `= + - @`, tab or CR (also after leading spaces) get a `'` prefix. Headers:
    - fixed columns: `Enquiry ID, Submitted, Status`
    - then the **dynamic field columns**: the union of every exported enquiry's own snapshot, keyed by stable field id. The newest label wins, and duplicate labels get ` (field id)`.
    - then `Products` ("Name x5 CTN; …"), `Total CTN`, `Attachments` (file names), `Form version` and `Last updated`.
    - The response is sent with `Content-Disposition: attachment` and `Cache-Control: no-store`.
  - `GET /api/admin/overview` → `{ sheetsConfigured, uploadsEnabled, stats|null, statsError|null, form, theme, website, reels, pricing }`. It makes one Apps Script call (`enquiries.stats`) and never fails because of Sheets.
  - Without Sheets, the enquiry routes answer **503** `{ error, code: 'SHEETS_NOT_CONFIGURED' }`.
- **Apps Script** (`apps-script/Enquiries.gs`):
  - **`enquiries.list`** does one bulk read of `Enquiries`, `Enquiry_Items` and `Attachments` (`rows_`/`value_`, no TextFinder per row) and shows only `Submission State = Complete`.
    - Each record is `{ enquiryId, submittedAt, lastUpdated, status, revision, fields, fieldSnapshot, formVersion, updatedBy, edited, items:[{productId, productName, quantity, unit, notes}], attachments:[{attachmentId, fileName, fileType, fileSize, state, uploadedAt}] }`.
    - Drive file IDs are never returned.
    - It stays backward compatible with `{ offset, limit: 25 }`. With `export: true` the limit can be up to 5000; this is used only by the CSV route.
    - Rows saved before dynamic forms (no `Field Values JSON`) fall back to the core columns.
  - **`enquiries.get`** `{ enquiryId }` returns one complete enquiry. Missing or pending enquiries give `NOT_FOUND`.
  - **`enquiries.update`** `{ enquiryId, revision, status?, statuses?, fields? }` runs under the script lock:
    - `STALE` if the revision differs.
    - `status` must be in the `statuses` list sent by the gateway (or equal the current status).
    - Field keys must be in the record's snapshot or be core ids. Core ids added this way get a default label in the snapshot.
    - Values are checked like a submission (email, Indian or international phone, PIN code, types and lengths).
    - It writes `Original Field Values JSON` only if it is empty, then updates the mapped columns, `Field Values JSON`, `Revision + 1`, `Last Updated` and `Updated By` (the administrator's email). All writes are formula-safe through `patch_`.
  - **`enquiries.stats`** → `{ total, byStatus, last7Days, last30Days, recent:[5 × { enquiryId, submittedAt, status, name, company, products, cartons }] }`.
- **Dashboard hooks**:
  - `window.AdminEnquiriesEnhanced = true`. The old Phase 2 table code in `phase2.js` has been removed.
  - `window.AdminEnquiries = { reload(), open(enquiryId) }`.
  - It uses `window.AdminAttachments.open(id)` and `window.AdminQuotations.createFromEnquiry(enquiry)` when they exist. The quotation button is hidden otherwise.

## Tests

`tests/enquiries.test.js` runs the real gateway and the real `.gs` code. It covers:

- search, status filter, date range, every sort and pagination
- hidden pending rows
- attachments joined without Drive IDs
- historical snapshot labels after renaming and archiving a form field
- 409 on a stale revision
- status validation in Node and in Apps Script
- original values preserved across edits
- the editable status list
- CSV formula safety, quoting, the BOM, dynamic and duplicate-label columns, and filters
- admin-only access and CSRF
- the overview with Sheets, without Sheets and when Apps Script fails

## Limitations

- Every list, search and export reads the whole `Enquiries`, `Enquiry_Items` and `Attachments` sheets once. This is fast for thousands of rows, but very large sheets (tens of thousands of rows) will get slow. The export is capped at 5000 enquiries.
- Renaming a status does not rename it on existing enquiries (by design, to keep history). Change those enquiries' statuses by hand if needed.
- Marking a quotation as **Sent** (Quotations feature) changes the enquiry status to "Quotation Sent" only while that status exists in your list and the enquiry is at an earlier status in the list. It increases the enquiry's revision, so an open edit of that enquiry gets a "changed elsewhere" warning. If you rename "Quotation Sent", quotations no longer change enquiry statuses.
- Editing products or quantities of an enquiry is not supported. Use a quotation for revised quantities.
- Dates in the list follow the computer's locale. The CSV holds ISO timestamps in UTC.
- Real Google Sheets was not exercised. The tests run the real Apps Script code against an in-memory double.
