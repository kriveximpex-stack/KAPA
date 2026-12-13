# Phase 2 validation record — 2026-12-10

## Performed

- `npm test`: **18 tests passed**, zero failures. These execute the real Node gateway and Apps Script application code with injected Google/SpreadsheetApp doubles and temporary content.
- Node syntax checks passed for **19 JavaScript files**. Apps Script sources were parsed and executed by the VM tests.
- npm installation audit reported **zero known vulnerabilities** in the resolved dependency set at installation time.
- Browser fixture: homepage loaded four featured products; existing catalogue search for “Notebook” returned one product.
- Browser fixture: submitted two products with quantities 2 and 3; received an enquiry reference and saw both CTN quantities in the authenticated Enquiries view.
- Browser fixture: unauthorized dashboard navigation redirected to sign-in; simulated authorized Google login opened the existing dashboard and its preserved navigation sections.
- Browser fixture: Integrations displayed the mocked nine-sheet connection check result.
- Browser fixture: the existing company-details form saved through the new authenticated/CSRF-protected API. Only temporary fixture content was changed.
- Browser fixture: checked the dashboard, catalogue and enquiry drawer at a 390 × 844 viewport; no page-level horizontal overflow was detected. Dashboard console inspection reported no errors or warnings at the point checked.
- Compared the original `site.json`, `products.json`, `categories.json` and `carousel.json` with the supplied archive: all four remained byte-for-byte unchanged.
- Stopped the local fixture after testing. Started the real application without Google credentials; it explicitly reports locked administrator access and disabled online submission.

## Not performed / not operational yet

- No real Google OAuth sign-in or administrator-account authorization test.
- No Google spreadsheet was created, modified or inspected; no real enquiry was written to Google Sheets.
- No Apps Script deployment, consent policy, live quota/concurrency or Google permission verification.
- No real Google Drive uploads, downloads, file-permission checks, interrupted-upload recovery or 15 MiB network transfer. Only local attachment validation boundaries were tested.
- No GitHub publish or production deployment.
- No claim of full responsive coverage across all devices; the recorded mobile check used one viewport.
- Phase 3–9 features, including dynamic field publishing, customer uploads, Reels, theme controls, pricing and quotations, remain pending their respective approvals.

Complete the real configuration and live acceptance steps in [google-setup.md](google-setup.md) before enabling customer use.
