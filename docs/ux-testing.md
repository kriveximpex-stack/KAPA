# Internal user-friendliness (UX) tests

`npm run test:ux` runs browser tests in headless Chromium (Playwright) against the real dashboard/gateway from
`tests/support/harness.js`: sign-in off, a temporary copy of `site/`, and the real Apps Script code in an in-memory
Sheets/Drive double. `tests/ux/helpers.js` publishes realistic sample content into that temporary site only: reels on with
6 items, prices on, a published form, an announcement bar, one enquiry and one quotation. The real `site/data` files are
never changed. All external network is blocked, and `https://www.instagram.com/**` gets a tiny stub page.

Run it:

```sh
npm run test:ux                                         # all UX test files, one at a time
node --test --test-concurrency=1 tests/ux/layout.test.js
npm run test:all                                        # npm test, then the UX suite
```

## Summary of all UX tests

| File | Tests | What it guards | Time (approx.) |
| --- | --- | --- | --- |
| `tests/ux/layout.test.js` | UX 0–4 (18) | No sideways scrolling, 44px tap targets, legible text, custom theme still fits a phone | 120 s |
| `tests/ux/accessibility.test.js` | A0–A6 (11) | axe WCAG scan, labelled fields, clear form errors, dialogs, keyboard use | 60 s |
| `tests/ux/flows.test.js` | F1–F5 (16) | Phone enquiry in few steps, CTN quantity box, page weight, missing/broken data files, console errors, reduced motion, dashboard clarity and confirmations, theme contrast safety | 80 s |

Last full run (2026-12-11, headless Chromium): `npm run test:ux` 45/45 passing in 239 s; `npm test` 98/98 passing. Each file starts its own app and Chromium, so a file can be run on its own. Test names describe the UX promise, so a
failure reads as the problem a visitor or the owner would meet.

## Layout, tap targets and legibility (`tests/ux/layout.test.js`)

Viewports: 360×740 (small Android), 390×844 (iPhone), 768×1024 (tablet), 1280×800 (laptop). The phone sizes use touch
emulation and a 2× device pixel ratio.

| Test | What it checks |
| --- | --- |
| UX 0 | Self-check. The overflow, tap-target and legibility checkers must report a deliberately broken element, so a broken checker cannot pass silently. |
| UX 1 | No sideways scrolling at every viewport on: the home page, the enquiry drawer (including the version with validation errors), product details, the reel player, the catalogue and the open mobile menu. Also every dashboard tab (15 tabs). On phones each tab is reached through the ☰ Menu button, the way a person would. The check fails if the page scrolls sideways, if a visible element sticks out of the viewport without a clipping parent, or if a box scrolls sideways (wide dashboard data tables may scroll inside their own wrapper). |
| UX 2 | Customer site at 360 and 390 px: every visible button, link, field and chip (home, open menu, drawer, product pop-up, reel pop-up, catalogue, footer) is at least 44×44 CSS px. Dashboard: at least 40×40 px on every tab and in the menu. Exemptions, written down in `smallTargets()`: inline links inside running text (WCAG 2.5.8), checkboxes measured together with their label, screen-reader-only and honeypot controls, and closed off-screen menus. Each run lists any exempt links it found (currently none). |
| UX 3 | Phones: visible customer text is at least 14px computed. The exception is `.tag` category pills (uppercase, bold, letter-spaced), which must be at least 12px. Reading text has a line-height of at least 1.3. Every customer and dashboard input, select and textarea is at least 16px, because iOS Safari zooms the page when a smaller field is focused. |
| UX 4 | A custom theme still fits a 360px phone: Playfair Display headings, Poppins body text, the maximum 24px radius and the brand header, published with `/api/admin/docs/theme/publish`. The test confirms the theme reached the page, checks home, drawer, product pop-up, catalogue and menu, then restores the original theme. |

Measured on this run (headless Chromium, 18/18 passing, about 120 s for the file):
- Sideways overflow is 0px on every checked screen and tab at all 4 viewports.
- Undersized tap targets went from 38 per phone viewport (site) to 0, and from about 60 (dashboard) to 0. No inline-link exemptions were needed.
- Legibility findings per phone viewport went from at least 69 to 0 (the checker shows at most 15 per category, so the real number was higher), and headings went from line-height 1.25 to 1.3 on phones.

### Fixes made because of these tests
- **Site, phones (≤ 860px), in `style.css`, `enquiry.css`, `pricing.css` and `reels.css`:**
  - 44px minimum height for the brand link, the ☰ menu button, the header enquiry button, `.btn-sm` (Details / + Enquiry), the category chips, the product pop-up close button and the footer email/phone links.
  - Carousel dots now have a 44×44 transparent hit area with the same small dot drawn inside it.
  - Small text raised to 14px: SKU/MOQ meta lines, price unit, MOQ pill, drawer helper/hint/error/status text, the estimate note, reel captions and the footer bottom line.
  - Category tags raised to 12px.
  - Headings use line-height 1.3.
  - Wider screens keep the original look.
- **Dashboard (`admin.css`):** the sidebar now scrolls (`overflow-y: auto`). At 1280×800 the 15-tab list was taller than the screen, so the last tabs (for example "Publish to GitHub") could not be reached.
- **Dashboard, phones (`ui.css`):**
  - On/off switches keep their look but get a 40px-tall tap area through a transparent border.
  - The small ↑/↓ reorder buttons are at least 40px wide.
  - All fields in the main area are 16px, which fixes the 14px commit-message field.
- **Test harness:** dashboard waits use an in-flight request counter. Playwright's `networkidle` never fired again after the dashboard's preview iframes navigated. Overlays are measured only after their close transition finishes.

### Known gaps
- Only Chromium is used. There is no real iOS Safari or WebKit, no real Android device and no VoiceOver/TalkBack testing. Touch is emulated.
- No real slow-network or CPU-throttled testing. Google Fonts are blocked, so UX 4 lays out text with the fallback font stack, not Poppins' real (wider) metrics.
- Content is the sample data. Very long product names, captions or company names, and other languages, are covered only as far as the sample text goes.
- Dashboard tap targets are only checked at phone sizes. Tablet and laptop sizes are not checked.
- Tap-target size is measured on the element's own box. Spacing between neighbouring targets, the other half of WCAG 2.5.8, is not checked.
- The legibility checks cover font size and line-height only. Contrast is covered by the separate axe-based checks, where present.

## Accessibility: WCAG scan, forms, dialogs and keyboard (`tests/ux/accessibility.test.js`)

Run it on its own with `node --test --test-concurrency=1 tests/ux/accessibility.test.js` (11 tests, about 60 s).

| Test | What it checks |
| --- | --- |
| A0 | Self-check. The axe scan, the label audit and the focus-indicator probe must each report deliberately broken markup (an unlabelled input, an image without alt text, a button with `outline: none`). |
| A1 | axe-core (tags `wcag2a`, `wcag2aa`, `wcag21aa`) at 390×844 and 1280×800 finds no **serious** or **critical** problems on: the home page, the product pop-up, the reel player, the enquiry drawer (empty and showing validation errors) and the catalogue. Failures list the rule id, the CSS target and axe's reason. |
| A2 | The same scan on all 15 dashboard tabs at 1280×800, plus the product editor and the enquiry details pop-ups. Preview iframes are skipped here because A1 scans the site itself. |
| A3 | Every form field in the enquiry drawer, the catalogue, every dashboard tab and the product editor has an accessible name **and** a visible label. A field counts as visibly labelled if it has a visible `<label>` or `aria-labelledby` text. It also counts if its accessible name contains visible text that labels it: the table column header of a grid cell, or label text in the same field group (WCAG 2.5.3, label in name). Written exemptions: search boxes, where the visible placeholder shows the purpose, and filter dropdowns, whose current choice ("All statuses") shows what they filter. The quantity box in each enquiry row is also exempt, because the product name and the "CTN" unit next to it label it visibly. |
| A4 | An invalid enquiry at 390×844. Every invalid field gets `aria-invalid="true"` and a visible message linked with `aria-describedby`. An error summary appears with one link per problem, and focus moves to the first invalid field. Wrong email, mobile and PIN entries each get a plain-language message with an example ("Enter a valid 6-digit PIN code, e.g. 400001."), with no jargon. An error clears as soon as the field becomes valid. |
| A5 | Dialogs at 390 and 1280: enquiry drawer, product pop-up and reel player. Each one is opened from the keyboard. Focus must move inside, and the mouse wheel over the backdrop must not scroll the page behind. Escape closes it, focus returns to the button that opened it, and the scroll lock is released. On phones the header "Enquiry list" button sits inside the ☰ menu, which closes when the drawer opens, so focus goes back to the ☰ Menu button. The dashboard product editor and enquiry details must also be named modal dialogs (`role="dialog"`, `aria-modal`, a label), with focus in, Escape and focus back. |
| A6 | Keyboard only, at 1280×800. The test Tabs through the whole home page until focus leaves the page. It must reach the Products link, the header enquiry button, a carousel arrow, a category card, "Details", "+ Enquiry" and a reel card. Every Tab stop must look different when focused (outline, box-shadow, border, background or underline compared with the same element unfocused), and the focused element must be on screen once the smooth scroll ends. Space on "+ Enquiry" adds the product, Enter on a reel opens the player, and Enter on the enquiry button opens the drawer. At 390×844, the ☰ Menu button shows focus, opens with Enter, and the next Tab lands on a visible menu link. |

Measured on this run (headless Chromium, 11/11 passing):
- Serious/critical axe findings went from 2 low-contrast elements on the site (WhatsApp button, footer note) and 17 findings on the dashboard (low-contrast grey text on all 15 tabs, the unlabelled product category filter, and the unlabelled image inputs in the product editor) to 0.
- Label problems went from 32 fields to 0.
- Dialog problems went from 9 to 0: the product pop-up had no focus handling and no scroll lock; the drawer did not lock scrolling and on phones lost the trigger; the dashboard editor was not a dialog and did not return focus; the enquiry details pop-up returned focus to nothing.
- The home page has 40 Tab presses and 34 distinct Tab stops. All of them have a visible focus indicator.
- Re-verified on 2026-12-11: 11/11 passing in 57 s (headless Chromium); `npm test` 98/98 passing.

### Fixes made because of these tests
- **Site:**
  - The product pop-up is now a real modal dialog (`role="dialog"`, `aria-modal`, labelled by the product name). Focus moves to Close on open and stays inside while Tabbing. Escape or Close returns focus to the "Details" button that opened it. The page behind no longer scrolls (`html.scroll-locked`).
  - The enquiry drawer also locks background scrolling. Its focus-return check now works for the fixed-position header button: `offsetParent` is always null for fixed elements, so focus used to jump to the ☰ button.
  - Escape on the page now closes the open pop-up through its proper close function, so focus and the scroll lock are restored.
  - Enquiry form errors clear while the visitor types, not only when they leave the field.
  - Contrast: the WhatsApp button changed from #25d366 to #15803d, so white text now reaches 5.0:1 (it was 2.0:1). The footer note now uses the footer's own muted colour instead of the page grey (3.9:1 on the dark footer).
  - The catalogue search box has an accessible name.
- **Dashboard:**
  - The muted text colour changed from #64748b to #5b6779, which is 5.2:1 on the grey page (it was 4.3:1).
  - The product editor is a labelled modal dialog. Its ✕ button has a name, and focus returns to "+ Add …" or "Edit" on close.
  - Enquiry details return focus to the same row's button even after the row was re-rendered.
  - The product search and category filter have names. The image field is a labelled group whose upload and path inputs have names.
  - Pricing MOQ fields are named after their visible "MOQ (CTN)" column, and the bulk MOQ box has a visible "MOQ (CTN)" label.
  - The Website Settings "Preview page" dropdown has a visible label.

### Known gaps
- axe-core finds only part of WCAG. Only serious and critical findings fail the test, and moderate or minor ones (for example some heading-order notes) are not shown. Nothing replaces a real screen-reader pass: there is no VoiceOver (iOS/macOS), TalkBack or NVDA testing, and no real iOS Safari.
- The contrast checks use the default theme only. A custom theme published from the dashboard is not scanned with axe. `site-settings.js` picks readable text colours, but the test does not verify them.
- The dashboard scroll lock is checked only when the page behind is taller than the screen. In the seeded data it is not, so the dashboard editor and details pop-ups have no scroll-lock fix.
- Keyboard checks cover the home page at 1280 and the ☰ menu at 390. The catalogue Tab order, the dashboard Tab order, the reel "View more" flow and the file-upload picker are not walked key by key.
- The focus indicator check proves the style changes. It does not measure the indicator's contrast or size (WCAG 2.4.11/2.4.13).
- Error messages are checked for the built-in email, mobile and PIN rules only, not for custom fields added in Form Settings.

## Task flows, performance, robustness and the owner's dashboard (`tests/ux/flows.test.js`)

Run it on its own with `node --test --test-concurrency=1 tests/ux/flows.test.js` (16 tests, about 80 s).

| Test | What it checks |
| --- | --- |
| F1 | Task efficiency on a 390×844 phone. Starting on the home page, a visitor taps "+ Enquiry" on a product, opens the enquiry list (through ☰ if needed), taps + twice for 3 CTN, fills only the required fields plus one contact route, and submits. Every tap and typed field is counted. The visitor must see "Reference: …" within **12 interactions**. The test then reads the in-memory Google Sheet: the enquiry is in `Enquiries` and its `Enquiry_Items` row has quantity 3 and unit CTN. The script waits until 1.5 s have passed since the page loaded before submitting, because the public form refuses faster submissions as spam. This wait is not counted. |
| F1b | The CTN quantity box. The − button cannot go below 1. Typed or pasted values become sensible whole numbers: "2.5" becomes 2 (not 25), "-4" becomes 4, "0" becomes 1, "12abc" becomes 12 and "1,200" becomes 1200. Letters alone ("abc") keep the last good quantity. The box asks phones for the number keypad (`inputmode="numeric"`). |
| F2 | Performance hygiene on the home page at 390×844. Every image that starts below the first screen has `loading="lazy"`. There is no iframe and no request to instagram.com (or its CDNs) until a reel is opened, and opening one does load the player. The home page's own JS and CSS must stay within a **136 KB** budget (uncompressed). |
| F3 | Robustness. For each of `reels.json`, `pricing.json`, `website.json` and `form.json`, the file is answered with a 404 and then with broken JSON (8 tests, using `page.route`). The home page and the catalogue must still show products, a product can still be added, the enquiry form still shows its name field, and no script may crash. |
| F3b | No console errors or uncaught script errors at 390 and 1280 on the home page (including opening the product pop-up, the reel player and the drawer), the catalogue, the 404 page and all 15 dashboard tabs. Written exemption: Chromium's "request blocked" messages for the external requests the test aborts on purpose (fonts), and 404s for files a test deliberately removes. |
| F3c | With `prefers-reduced-motion: reduce` emulated, product cards, category cards, reel cards and buttons do not move on hover, and the homepage carousel does not change slide by itself (watched for 6.6 s, longer than its 6 s interval). As a self-check, the card lift must be visible without the setting, so the test cannot pass by measuring nothing. |
| F4 | The dashboard on a 390×844 phone, for a non-technical owner. The ☰ Menu opens and closes, and `aria-expanded` follows it. Every tab (15) can be reached through the menu, and the menu closes after a choice. Each section shows a visible heading and visible help or description text of at least 25 characters. |
| F4b | At 1280×800, buttons that delete or discard ask before acting: Delete for products and carousel slides, Remove reel, Reset to default, Cancel changes, and Remove unused images. The test cancels each dialog and checks that no data changed. Deleting a category that still has products is refused with a clear message ("Move or delete the 2 product(s) in this category first"), which also counts as safe. Publishing shows a success message in a `role="status"` element. |
| F5 | Theme safety. In Theme Settings the "Body text" colour is set to #dddddd on white and Publish is pressed. Publishing must be refused, with a visible message that names the colour ("Body text…"), gives the needed ratio ("needs at least 4.5:1") and contains no jargon (no "400", "JSON", "undefined" or "Error:"). The contrast checklist flags the colour before publishing, and the published theme does not change. |

Measured on this run (headless Chromium, 16/16 passing):
- F1: **8 interactions** from the home page to the confirmation (+ Enquiry → ☰ → Enquiry list → + → + → name → mobile → Submit), against a budget of 12. The sheet row shows 3 CTN.
- F2: the home page loads 11 own JS/CSS files totalling **114 KB uncompressed** (the largest are enquiry.js at 20.9 KB, main.js at 18.5 KB and site-settings.js at 16.6 KB). The budget is 136 KB, about 20% above that. There are 12 lazy images, no eager image below the first screen, and 0 Instagram requests before a reel click.
- F3/F3b: 0 crashes with any optional data file missing or broken, and 0 console errors on 3 customer pages and 15 dashboard tabs at 2 sizes.
- F3c: before the fix there were 4 motion problems with reduced motion on (product card, category card and button hover lifts, and carousel autoplay). After the fix there are 0.
- F1b: before the fix, 2 quantity problems: pasting "2.5" saved **25 CTN**, ten times the intended amount, and clearing the box reset the quantity to 1. After the fix there are 0.

### Fixes made because of these tests
- **Quantity box (`site/assets/js/main.js`):**
  - A decimal part is dropped instead of being joined to the whole number. Pasting "2.5" now gives 2 CTN; before, it gave 25.
  - Commas are still read as thousands separators.
  - Leaving the box empty, or with only letters, keeps the last saved quantity instead of resetting it to 1.
- **Reduced motion (`site/assets/css/style.css`):** with the device's reduce-motion setting on, cards and buttons no longer lift on hover, and their transitions and the carousel transitions are switched off. The default look is unchanged.
- **Carousel (`site/assets/js/main.js`):** the homepage carousel no longer advances on its own when reduce-motion is on. The arrows and dots still work.
- No dashboard or theme changes were needed. Confirmations, help text, publish messages and the contrast refusal were already in place, and these tests now guard them.

### Known gaps
- The interaction count is for the shortest path with the default form, which requires only a name and email or mobile. If the owner makes more fields required, the count goes up. The test fills whatever is marked required, but it fails if that pushes the count past 12.
- Fixed: typing "2.5" key by key used to give 25. The box now refuses a typed "." (with a "Only whole cartons (CTN) can be ordered" message) and ignores digits typed after it, so it stays 2. F1b now also types "2.5", "10.75", "1,200" and "36" one key at a time. This was checked in desktop Chromium only, not on a real phone keyboard.
- The page-weight budget counts the site's own uncompressed JS and CSS only. Images, fonts and the Instagram player are not counted, and nothing is measured over a real or throttled slow network.
- Robustness covers missing or broken optional JSON files. `products.json`, `categories.json` and `site.json` are required, and a broken one is not tested. A gateway that is down during submission is covered by the `npm test` suites, not here.
- Reduced motion is checked for hover lifts and carousel autoplay. Drawer and modal slide-ins already had reduced-motion rules and are not re-measured.
- Dashboard clarity is checked by the presence and length of help text, not by whether a person understands it. No usability session with the owner has been done.
- As for the other files: Chromium only, with no real iOS Safari, Android device, VoiceOver or TalkBack.
