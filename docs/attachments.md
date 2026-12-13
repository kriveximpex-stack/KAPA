# Customer attachments (private Google Drive)

## What it does

- Customers can attach up to **5 files** to an enquiry: **JPG, JPEG, PNG or PDF**, each up to **15 MiB** (15,728,640 bytes).
- Each file starts uploading as soon as the customer chooses it. They see the name, the size, a progress bar, and then "Ready to send" or an error with a **Retry** button. A **×** button (44 px) removes a file before sending. On a phone the picker offers the camera and the gallery.
- Files are stored **privately** in your Google Drive, in the folder **Enquiry Attachments**. They are never shared and never put on the public website.
- Each Drive file is named `EnquiryID_Timestamp_OriginalName`, for example `ENQ-…_20261211T101500Z_Price_list.pdf`.
- Each file gets a row in the `Attachments` sheet: ID, enquiry, file name, type, size, upload date, checksum, state (`Uploading`, `Complete` or `Failed`) and a short error text. The enquiry row gets `Attachment References` (a JSON list of attachment IDs) and `Attachment Count`.
- If a file cannot be copied to Drive, **the enquiry is still saved**. The customer is told which files failed and gets a **Retry upload** button. Retrying sends only the missing files and never creates a second enquiry or a duplicate file.

## How the owner uses it

1. Open **Dashboard → Attachments** to see every file: enquiry ID, customer, file name, type, size, upload date and status.
2. Type in **Search** to find a customer, company, file name or enquiry ID. Click an enquiry ID to show only that enquiry's files, and **Show all files** to go back.
3. **Preview** opens images and PDFs inside the dashboard. Esc or ✕ closes the preview. **Download** saves the original file.
4. Files marked **Failed** did not reach Drive. The customer can press "Retry upload", or you can ask them to send the file on WhatsApp or by email.
5. If the page says customers cannot attach files, the Drive folder is not set up yet (see below). Files you have already received are still listed.

The "Reference images or PDF" field itself (label, help text, required or not, hidden or shown) is edited in **Enquiry Form Settings**.

## Google / Apps Script setup (one time)

1. Copy `apps-script/Attachments.gs`, the updated `apps-script/Code.gs` and `apps-script/appsscript.json` into the Apps Script project. To see `appsscript.json`, turn on *Project Settings → Show "appsscript.json" manifest file in editor*. It adds two permissions:
   - `https://www.googleapis.com/auth/drive.file`: the script can see **only** files and folders it created itself, not the rest of your Drive.
   - `https://www.googleapis.com/auth/script.external_request`: the script can call the Drive API (UrlFetchApp).
2. In the editor, choose the function **`setupDriveFolder`** and press **Run**. Accept the new permissions. It creates a private folder called **Enquiry Attachments** in your Drive and saves its ID in the Script Property `DRIVE_FOLDER_ID`. If `DRIVE_FOLDER_ID` is already set, it changes nothing.
   - Do not paste in the ID of a folder you made by hand. With the `drive.file` permission, the script cannot see folders it did not create.
   - Do not share the folder. Files inherit the folder's sharing.
3. **Deploy → Manage deployments → Edit → New version** so the web app runs the new code and permissions.
4. In the dashboard, open **Integrations → Verify Sheets connection**. It should say "Drive attachments folder: configured", and the status line should say "Customer uploads: enabled" (it refreshes within a minute). If it offers **Upgrade sheet structure**, click it.

Nothing else is needed on the dashboard computer. No Drive credentials are stored there.

## How it works (for developers)

Sending a 15 MiB file in a single Apps Script request is unreliable, because it is about 20 MB of base64 and runs into memory and time limits. So the upload goes in three steps:

1. **Browser → gateway.** `site/assets/js/uploads.js` mounts into the form's file field (`StationeryEnquiryForm.onFileField`). It POSTs the raw file to `POST /api/public/uploads` with these headers:
   - `Content-Type`: the file type
   - `X-File-Name`: the file name, URI-encoded
   - `X-Upload-Token`: the form token from `/api/public/config`

   The server (`dashboard/features/attachments.js`) then:
   - streams the file to `dashboard/private/upload-staging/<uploadId>/` with a hard byte cap, so anything over 15 MiB gets a 413 while it is still arriving
   - checks the magic bytes and the extension against the type (`validateFile` in `dashboard/lib/drive.js`)
   - computes a SHA-256 checksum and returns `{ uploadId, name, size, type, checksum }`

   Limits: 20 uploads per IP per 10 minutes, and 2 GiB of uploads per hour overall. Staged files expire after 2 hours and are swept every 10 minutes. If the customer picks the same file again in the same visit, the browser reuses its earlier upload. Files with the same content are stored once per enquiry.
2. **Submit.** `POST /api/public/enquiries` includes `attachments: [uploadId…]`. The server checks the list before anything is saved: at most 5, unique, staged and not expired. Duplicate content is dropped. Then Apps Script `enquiries.submit` saves the enquiry.
3. **Gateway → Drive, through Apps Script.** This happens only after the enquiry row exists. For each file:
   - `attachments.begin` creates or resumes a Drive **resumable upload session** with `UrlFetchApp` and `ScriptApp.getOAuthToken()`.
     - The file is created privately, has `appProperties.attachmentId` set, and goes in the `DRIVE_FOLDER_ID` folder.
     - The session URL is kept in the Script Property `upload:<attachmentId>`. It expires and is never returned to Node.
     - The `Attachments` row is set to `Uploading`.
     - The attachment ID is fixed: `enquiryId-<first 12 hex characters of sha256>`.
   - `attachments.chunk` sends 4 MiB pieces as base64. Each piece is a multiple of 256 KiB and is PUT with `Content-Range`.
   - `attachments.complete` checks the size in Drive, then sets the row to `Complete` with the Drive file ID and upload date, and adds the attachment to the enquiry's references.
   - Each file gets up to 3 attempts in one request. After that, `attachments.fail` sets the row to `Failed` with generic error text, and the staged file is kept.

   The response is `201 { enquiryId, attachments:[{name, ok}] }`, or 200 for a duplicate retry.
   - **Retry:** the same `submissionKey` gives a duplicate enquiry. Complete files are skipped and missing ones are resumed. Only when Drive says the session is gone (404/410) does `begin` start again, and it first looks in Drive for a file with that `attachmentId`, so no second file is created. Any other Drive answer to the resume check (429/5xx) is reported as `BUSY` and the gateway retries with the same session.
   - Staged bytes are kept after `Complete` until the 2-hour expiry sweep. The staging metadata records every enquiry the upload was sent with. So when the browser reuses an earlier upload for a new enquiry (same file picked again in the same visit, or a file removed and the enquiry resent), the file is sent to Drive again for the new enquiry: it gets its own attachment ID, Drive file and row.

**Admin access:**

- `GET /api/admin/attachments?enquiryId=&q=&offset=` calls Apps Script `attachments.list`. Rows are joined with the customer name and company. Drive IDs and links are never sent to the browser.
- `GET /api/admin/attachments/:id/content[?download=1]` streams the file in 4 MiB pieces through `attachments.read`, which uses Drive `alt=media` with a `Range` header. Response headers:
  - `Content-Type` from the record (`image/jpeg`, `image/png` or `application/pdf` only)
  - an RFC 5987 `Content-Disposition`
  - `nosniff`
  - `Cache-Control: no-store`
  - `Cross-Origin-Resource-Policy: same-origin`
  - CSP `sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'`
- Requests marked `Sec-Fetch-Site` cross-site or same-site are refused. Sign-in mode rules apply as usual: loopback only with sign-in off, a Google session otherwise.
- **PDF preview trade-off:** Chrome's built-in PDF viewer does not render inside a CSP `sandbox`. So *inline* PDF previews are sent with `default-src 'none'` but without `sandbox`. Downloads and images are always sandboxed. A PDF opened inline cannot run page scripts under `default-src 'none'`, but it does rely on the browser's PDF viewer being safe.
- `window.AdminAttachments.open(enquiryId)` opens the section filtered to one enquiry, for the Enquiries section to link to.
- `module.exports.uploadsEnabled(ctx)` is true when Sheets is configured and Apps Script `attachments.status` reports `driveConfigured`. The result is cached for 60 s and refreshed in the background. It is used by `/api/admin/integrations` and as `uploads.enabled` in `/api/public/config`.

`dashboard/lib/drive.js` `uploadPrivate()` is an **unused alternative**: a direct Node → Drive upload that needs a refresh token on this computer. It is kept for reference only.

## Tests

`tests/attachments.test.js` runs the real gateway and the real `.gs` code against an in-memory Drive double (`tests/support/drive-double.js`, wired into `gas-double.js`; `startApp({ drive: true })` or `npm run demo`). The double implements resumable sessions, `Content-Range` chunks returning 308 or 200, status queries, `files.list` by `appProperties`, `files.get` with `alt=media` and `Range`, and folder creation. The tests cover:

- file types by magic bytes
- the exact 15 MiB limit
- 3-chunk reassembly
- file names
- sheet rows and enquiry references
- retry after a chunk failure without duplicates
- admin download bytes and headers
- unauthorized access
- staging expiry
- rate limits

**Real Google Drive was not exercised.** Quotas, permissions, real resumable-session behaviour and real network speeds are untested.

## Limitations

- Uploads go through the dashboard gateway, so the computer running it must be online and reachable from the website (`apiBaseUrl`).
- `dashboard/server.js` sets `server.requestTimeout = 30000` when started with `npm start`. A request body must arrive within 30 s, which cuts off uploads slower than about 0.5 MB/s, such as a 15 MiB file on slow mobile data. Raise it (for example to 10 minutes) if customers report failed uploads of large files. Tests and the demo do not set this limit.
- The submit request waits until the files are copied to Drive, which can take about a minute per large file. The browser allows 35 s plus 90 s per file. If that time runs out, the customer is told to retry, and the retry is safe.
- Staged files and rate limits are kept on one dashboard process (in memory and on the local disk). They are not shared between several servers.
- The customer's file list is kept in memory only. Reloading the page forgets the chosen files. Already staged copies expire after 2 hours.
- There is no malware scanning. Only the type, the magic bytes and the size are checked. Open customer files with the same care as email attachments.
- Deleting attachments, and retention rules, are not implemented. Remove files in Drive by hand if needed and mark the row in the sheet.
