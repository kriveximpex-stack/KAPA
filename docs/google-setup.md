# Google setup (Sheets, Drive, Apps Script)

This repository contains the integration code, not a working Google deployment. No spreadsheet ID, folder ID, OAuth
credential or Apps Script deployment is included, and none has been tested against real Google services. Never put credentials in
chat, in `site/`, in a spreadsheet cell, in browser storage or in Git.

Until you finish these steps, the website and dashboard still work. Visitors can send enquiries by WhatsApp or email. The online
**Submit enquiry** button, customer file uploads, the enquiry list, quotations and the Sheets copies of your settings stay switched off.

## 1. Install and run on your computer

You need Node.js **22.16 or newer** and npm. From the `stationery-b2b/` folder:

```sh
npm ci
cp .env.example .env
npm start            # real dashboard at http://localhost:4000 (site preview at /preview/)
npm run demo         # optional sandbox: Google is simulated in memory and all changes are thrown away on exit
```

The launch scripts (`start-dashboard.sh` / `.bat`) also read `.env`. `.env` is ignored by Git.

## 2. Dashboard sign-in: currently OFF

As requested, `DASHBOARD_AUTH=off` is the default. The dashboard opens without a login, **but only on the computer running it**:

- The server refuses to start in this mode unless `HOST` is `127.0.0.1`/`localhost` and `APP_ORIGIN` is a `localhost` address.
- Requests whose `Host` header is not `localhost:<port>` are refused. This blocks reverse proxies, tunnels and public port-forwarding
  URLs. VS Code port forwarding to `localhost:4000` on your own machine works.
- Every change still needs the dashboard's anti-forgery token and a matching browser Origin.
- Apps Script still checks who the administrator is. Add the `LOCAL_ADMIN_EMAIL` value (default `local-admin@localhost`) to the
  Apps Script `ADMIN_EMAILS` property (step 5), or admin features such as the enquiry list will be refused.

**Test environments with a preview URL** (for example a forwarded `https://4000--….` address): set `APP_ENV=test`,
`DASHBOARD_AUTH=off`, `HOST=0.0.0.0` and `APP_ORIGIN` to the exact preview address. Sign-in stays off for that one address
only (other host names are refused), the dashboard shows a yellow "Test mode" banner, and the server prints a warning.
Anyone who can open the preview address can make changes, so use test data only. `APP_ENV=production` refuses to start with
sign-in off. Variables already set in your shell override `.env`: start with plain `npm start`, not `DASHBOARD_AUTH=google npm start`.

**Before the dashboard is reachable by anyone else**, switch to Google sign-in: set `DASHBOARD_AUTH=google`, then follow step 3.

## 3. Google sign-in (when you turn it on)

1. In a Google Cloud project, configure the OAuth consent screen and create an OAuth **Web application** client.
   Register the exact redirect URI `${APP_ORIGIN}/auth/callback`.
2. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `ADMIN_EMAILS` (a comma-separated allowlist) in `.env`, plus `DASHBOARD_AUTH=google`.
3. Restart the server and sign in. The server verifies Google's ID token (signature, audience, expiry), plus the state cookie, PKCE,
   nonce, verified email and allowlist. Tokens stay on the server. Sessions last 8 hours and end when the server restarts.

Reference: https://developers.google.com/identity/gsi/web/guides/verify-google-id-token

## 4. Where the online enquiry API runs

GitHub Pages can host the storefront but cannot run this Node gateway, which receives online enquiries and uploads. To accept
online enquiries from the public internet, run the gateway on an HTTPS host with `DASHBOARD_AUTH=google`, set `APP_ORIGIN` to that
address and `PUBLIC_SITE_ORIGINS` to the storefront's address, then enter the gateway address in **Dashboard → Integrations → Public
enquiry API address** and publish. Sign-in-off mode is for local use only, so it cannot serve public visitors. Hosting, TLS,
backups and shared rate limiting are deployment work that this repository does not provide.

## 5. Spreadsheet and Apps Script

1. Use a dedicated **private** spreadsheet owned by the business account. If you reuse one, make a backup first. Never publish it
   to the web or share it by link.
2. Create an Apps Script project (Extensions → Apps Script) and copy in **every** file from `apps-script/`:
   `Code.gs, Schema.gs, Security.gs, Settings.gs, Enquiries.gs, Form.gs, Attachments.gs, Reels.gs, Pricing.gs, Quotations.gs`.
   Then turn on *Project Settings → Show "appsscript.json"* and replace the manifest with `apps-script/appsscript.json`. It asks for
   three permissions:
   - `spreadsheets`: your spreadsheet
   - `drive.file`: only the files and folders the script itself creates
   - `script.external_request`: to call the Drive API for chunked uploads and downloads
3. Script Properties (Project Settings → Script Properties):

   | Property | Value |
   | --- | --- |
   | `SPREADSHEET_ID` | the spreadsheet's ID |
   | `GATEWAY_SECRET` | a generated secret, identical to `APPS_SCRIPT_SECRET` in `.env` |
   | `ADMIN_EMAILS` | administrator emails; while sign-in is off, include `LOCAL_ADMIN_EMAIL` (default `local-admin@localhost`) |
   | `SHEET_MAP_JSON` | optional: map logical sheet names to existing worksheet names |
   | `DRIVE_FOLDER_ID` | **do not type it in**: `setupDriveFolder` sets it |

   Generate secrets with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Create a different one for
   `ENQUIRY_TOKEN_SECRET` in `.env`.
4. Run **`setupSheets`** once from the editor. It creates any missing worksheets out of these nine, and appends any missing headers:
   Enquiries, Enquiry_Fields, Enquiry_Items, Attachments, Website_Settings, Instagram_Reels, Product_Pricing, Quotations,
   Quotation_Items. It never clears rows or rewrites existing columns.
5. Run **`setupDriveFolder`** once. It creates a private Drive folder **Enquiry Attachments** and stores its ID in `DRIVE_FOLDER_ID`.
   Don't share that folder. Uploaded files and stored quotation PDFs inherit its sharing.
6. **Deploy → New deployment → Web app**: *Execute as* the owning account, and access open enough for server-to-server calls
   (usually *Anyone*). This does not expose data: every request must carry a valid HMAC signature, a fresh timestamp and a one-time
   nonce, and admin operations also need an allowlisted administrator. If your Workspace policy forbids this mode, stop and choose an
   approved service-to-service design. Do not weaken the checks.
7. Copy the `/exec` URL into `APPS_SCRIPT_URL` in `.env`, set `APPS_SCRIPT_SECRET` and `ENQUIRY_TOKEN_SECRET`, and restart `npm start`.
8. **After any later change to the `.gs` files, deploy a new version** (Manage deployments → Edit → New version).

## 6. Check the connection from the dashboard

**Dashboard → Integrations → Verify Sheets connection.** It reports the nine worksheets and whether the Drive folder is configured.
If it offers **Upgrade sheet structure**, click it. This adds missing columns only and never changes existing data. Then:

1. **Enquiry Form Settings → Publish changes** once, to fill `Enquiry_Fields` with the current form.
2. Publish Theme, Website Settings, Reels and Pricing as needed. Each publish says whether the Google Sheets copy succeeded.
3. **Publish to GitHub** to update the live website files.

## 7. Live acceptance test (do this with test data before real customers)

1. Add two products, set 2 and 3 CTN with the + / − buttons, fill in the form, attach a JPG and a PDF, and submit. A reference
   number should appear.
2. In the spreadsheet: one Enquiries row (status New, PIN Code, State, snapshot JSON), two Enquiry_Items rows (2 and 3, CTN), and
   two Attachments rows in state Complete. The files should be in the Drive folder named `ENQ-…_<timestamp>_<original name>`.
3. Submit the same enquiry again in the same tab. The same reference should come back, with no new rows.
4. Try invalid email, phone and PIN, an empty required field, an SVG or a file over 15 MiB. Each should be refused with a clear message.
5. In the dashboard: search and filter the enquiry, change its status, edit a detail, preview and download both attachments,
   export CSV, create a quotation from the enquiry, download its PDF and mark it Sent (the enquiry becomes *Quotation Sent*).
6. Upload a file close to 15 MiB over a normal connection and confirm it completes. This has not been tested against real Drive.

## Limits to know

- Apps Script quotas apply (execution time, UrlFetch calls per day). Uploads use 4 MiB chunks, so a 15 MiB file takes 4 calls.
- Rate limits and sessions live in one Node process and reset when it restarts.
- No malware scanning of uploaded files. No automatic retention or deletion; see docs/operations.md.

References: https://developers.google.com/apps-script/guides/web · https://developers.google.com/apps-script/guides/services/quotas ·
https://developers.google.com/drive/api/guides/manage-uploads
