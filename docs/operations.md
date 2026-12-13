# Operations, security boundaries and verification

## Preserved behavior

The homepage, catalogue, categories, featured products, product details, carousel, WhatsApp/email actions, content editor, asset uploads, backups, and Git publishing controls remain. Their routes now require authenticated administrator sessions where privileged. A login setup message replaces anonymous editing. The existing Git publishing implementation still needs a separately configured site repository/remote.

No existing catalogue JSON or customer enquiry history was migrated or deleted by this phase. `integration.json` is new public configuration. Do not place private pricing, customer data, drafts, credentials, or private attachments under `site/`: the entire folder can be published by the legacy Git workflow. Public catalogue filtering applies to Node responses; a raw JSON file published to static hosting is still public.

## Retry and recovery

An enquiry has a random submission key. The browser stores only that key and a SHA-256 payload digest in sessionStorage to survive a refresh. Customer fields and credentials are not persisted there. Product selections retain the existing localStorage behavior.

The server validates product IDs against the catalogue and supplies canonical names, integer CTN quantities, and checks every customer field against the currently published enquiry form (its version must match, otherwise the customer is asked to refresh). Apps Script verifies input again. Customer strings are written as literal cells, preventing spreadsheet formula execution; JSON snapshots preserve exact original values.

Apps Script serializes writes with ScriptLock. It reserves an Enquiries row in Pending state, writes items with deterministic IDs, then marks the row Complete. Retries with the same submission key and payload recover missing items or return the existing completed ID. Different payloads using that key return a conflict. It never deletes rows to retry. Historical catalog changes during a retry can cause a conflict; review the existing record instead of automatically issuing a new key.

Do not report success after a timeout. Retry the same enquiry; the upstream write may have completed. Pending rows are hidden from the normal completed-enquiry list. Inspect incomplete submissions as an operator; do not delete an item or change submission keys to force completion. Attachments follow the same rule: Drive files are created only after the enquiry row exists, and retries resume or skip completed files (see attachments.md). There is no scheduled reconciliation job; `Uploading`/`Failed` attachment rows and `Pending` enquiry rows are visible to an operator in the sheet.

## Security boundaries

- **Dashboard sign-in is OFF by default (`DASHBOARD_AUTH=off`), at the owner's request.** It is only accepted for a loopback-bound server with a localhost `APP_ORIGIN`, and only for requests whose Host header is `localhost`/`127.0.0.1:<port>` from a loopback address. Writes still need the CSRF token and a loopback Origin. Anyone with access to the computer can use the dashboard, so switch to `DASHBOARD_AUTH=google` before any shared or remote use.

- Administrator login uses Google verification plus allowlists in both Node and Apps Script. Every existing privileged API is gated. Mutations require an exact Origin and CSRF token.
- Every admin API request, including GETs, is refused (403) when the browser marks it `Sec-Fetch-Site: cross-site` or `same-site` (for example an `<img src>` or `fetch` from another website or another localhost port) or when it carries an `Origin` that is not the dashboard's. Admin actions that write anything (for example generating a quotation PDF, which saves a Drive copy) are POSTs with CSRF.
- Private APIs use no-store responses; Google tokens never reach the browser. Errors avoid secrets, private URLs and upstream stack traces.
- Public submissions use exact-origin CORS, bounded JSON, a signed expiring form token, a honeypot, minimum form age, per-address/contact limits and a global hourly cap. These mitigate basic spam; they are not proof of a human visitor or full denial-of-service protection.
- Limits and sessions are single-process/in-memory. Restart resets limits and sessions. Forwarded IP headers are intentionally not trusted. Per-address limits use the IPv4 address or the IPv6 /64 prefix, so rotating addresses inside one /64 does not reset them. Buckets are kept per family (public, submit, upload, login, ...), at most 10,000 each; a full family drops its oldest bucket rather than refusing new clients, so a flood of public traffic cannot block administrator sign-in. Behind a proxy, callers share an address bucket; configure a trusted edge/shared limiter before broad public deployment or multiple replicas. Add a server-verified anti-bot challenge if abuse requires it.
- Apps Script's replay ledger persists in Script Properties and is checked under a lock. A reachable signed dispatcher can still consume quota on rejected requests; keep operations bounded and monitor quotas.
- Public marketing images are separate from future customer attachments. SVG responses are sandboxed to prevent script execution when opened directly. This is not a general asset sanitization or malware scanner.
- Saving products (`PUT /api/data/products`) keeps only the public product fields (id, name, sku, category, image, description, moq, packSize, origin, specs, featured, active); any other key is dropped before `site/data/products.json` is written, because that file is published as is. Products switched to *not visible* are hidden on the website but **stay in the published `products.json`** (readable in the public repository). Keep unannounced or private product data out of the product list.
- The static server denies dot paths and resolved paths outside its root. Production must still isolate the public webroot from backups, credentials, customer data and Git internals.

## Retention and deletion recommendation

Choose and publish a business-appropriate retention period before collecting real customer information; no arbitrary automatic expiry is enabled. Restrict spreadsheet, script-project and Drive permissions to required operators. Keep dated private backups and test restoration before migrations. Log operational outcomes without customer message bodies or tokens.

A future authenticated deletion workflow should identify an enquiry, its items, attachment references, PDFs and any retention obligations, require an explicit administrator confirmation, delete associated private Drive files, and record a minimal non-sensitive audit event. Apply the same policy to backups. No automatic customer deletion or retention purge is performed.

Recommended policy (adapt with your accountant/legal adviser; Indian DPDP Act obligations may apply):
- Keep enquiries that did not convert for **24 months** from the last update, then delete the Enquiries, Enquiry_Items and Attachments rows and the Drive files.
- Keep quotations and enquiries linked to orders for as long as your tax/accounting records require (often 8 years in India), then delete them the same way.
- Review once a quarter: filter by date in the dashboard, export CSV for your records if needed, delete in the spreadsheet and the Drive folder, then empty Drive's bin.
- Honour customer deletion requests within 30 days, including attachments and quotation PDFs, and keep a minimal note (date, enquiry ID, "deleted on request") without personal data.
- Dashboard backups (`dashboard/backups`, `dashboard/private`) contain no customer records, but CSV exports do: store them privately and delete them on the same schedule.

## Tests

```sh
npm ci
npm test
```

`gateway.test.js` starts isolated HTTP servers with temporary content and injected Google doubles. It checks unauthorized APIs, OAuth state/nonce/allowlists, session logout, CSRF, safe public catalogue projection, enquiry validation and forwarding, rate limits, upstream failures, and attachment-validator boundaries.

`apps-script.test.js` runs the actual `.gs` sources in a VM with a SpreadsheetApp double. It checks additive setup, sheet mapping, historical-value preservation, authentication/signatures/replay, duplicate/conflicting submissions, partial-write recovery, formula-safe values and private retrieval.

`browser-fixture.js` is an optional isolated local UI fixture bound to loopback port 4101. It simulates Google login and storage; **never deploy this fixture**. Stop it after checking the browser UI. It does not configure or replace the real server's authentication.

Live Google OAuth consent, real Sheets writes, permissions, Apps Script execution limits and Drive uploads must be verified separately using `google-setup.md`. Feature test suites: enquiry-form, attachments, enquiries, reels, theme, pricing, quotations, auth-off and foundation `*.test.js`; browser usability tests in `tests/ux` (`npm run test:ux`, see ux-testing.md). All of them use in-memory Google doubles that run the real `.gs` code, so they prove application logic, not Google permissions or quotas.
