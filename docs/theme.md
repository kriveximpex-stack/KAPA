# Theme Settings and Website Settings

Two dashboard sections that let the owner change how the public website looks and which parts it shows, with no code editing.
Both use the usual **Save draft → Preview → Publish** flow. Nothing changes on the live website until you publish, and then
*Publish to GitHub*.

## Theme Settings (dashboard → 🎨 Theme Settings)

| Setting | What it changes |
| --- | --- |
| Main brand colour | Hero background, enquiry button, links, contact band, announcement bar |
| Accent colour | Enquiry counter, slide dots, highlight side bars |
| Page background / shaded section background | Normal and every-second section background, card background |
| Body text / headings | Paragraph and heading colours |
| Button colour / button text | Main buttons such as “+ Enquiry” and “Browse products” |
| Heading font / body text font | Chosen from a fixed list (see below) |
| Top bar (header) | Light, dark or brand colour. Text colour is chosen automatically (white or near-black, whichever reads better) |
| Bottom bar (footer) | Dark, light or brand colour. Text colour is chosen automatically |
| Product & category cards | Soft shadow, outline only, or flat |
| Corner roundness | 0–24 px (cards, buttons, pop-ups). This is the only size you can change, so the mobile layout cannot break |
| Logo | Uploaded image shown 40 px tall in the header next to the company name. *Remove logo* shows the default icon again |

- Every colour has a colour picker and a text box for codes like `#1e3a8a`.
- **Readability badges** appear under each colour group: *AA pass · 10.35:1* or *Fails · 2.1:1 (needs 4.5:1)*. The checks use WCAG 2
  contrast: body text on the page and shaded backgrounds and button text on the button colour need at least 4.5:1, and headings need 3:1.
  The link colour check is advice only. You can **save a draft** with failing colours, but **Publish is refused**, and the message says
  which pair to fix.
- **Live preview** shows your home page with the draft theme as you change it. *Phone* shows it 390 px wide, and *Computer* shows a
  1280 px page scaled down to fit.
- *Reset to default* loads the original look as a draft. Publish to apply it.

### Fonts and privacy
Fonts without “Google Fonts” in their name are already on the visitor’s device: *Device default*, *Segoe UI / system* (the original) and
*Georgia*. They load instantly and send nothing to anyone. Inter, Poppins, Roboto, Lato, Montserrat, Open Sans, Merriweather and
Playfair Display come from Google Fonts. Only when one of them is chosen does `theme.css` start with
`@import url("https://fonts.googleapis.com/css2?…&display=swap")`, and each visitor’s browser then contacts Google, which can see their
IP address. Mention this in your privacy notice if you use one.

### What publishing writes
- `site/data/theme.json`: the theme values (public, no secrets).
- `site/assets/css/theme.css`: generated. It contains `:root { --primary-color … --card-border }` plus the variable names that
  `style.css` uses (`--primary`, `--primary-600`, `--accent`, `--ink`, `--text`, `--bg`, `--bg-alt`, `--radius`, `--muted`, `--line`). It is loaded after
  all other stylesheets. Do not edit it by hand, because the next publish replaces it. Only validated values reach it: `#rrggbb` colours, fonts from the
  allow-list, fixed style choices and a whole-number radius.
- Google Sheets **Website_Settings**, row `theme` (JSON, version, updated by).

`style.css` reads every themed colour, font and radius from these variables and falls back to the original values. With the default theme
the site looks the same as before. A Playwright screenshot comparison at 1280 px and 390 px differed in 0.001–0.02 % of pixels: the ☰
icon and the enquiry counter number changed from `#000` and `#111` to `#0f172a`.

## Website Settings (dashboard → 🧭 Website Settings)
- **Home page sections:** switch Product categories, Featured products, Instagram reels, About us and the Contact band on or off.
  Content is kept. Turning off About or Contact also hides the matching menu link. The reels section shows only when it is
  switched on here **and** in *Instagram Reels Collection* and has visible reels.
- **Announcement bar:** up to 140 characters, with an optional link. The link must be a page of this site (`products.html`,
  `#contact`) or a full `https://` address. `javascript:`, `http:`, `//…` and similar links are refused. Visitors can close the bar, and it stays
  closed for the rest of their browser session. The bar is a labelled region with a 44 px close button.
- **Text overrides:** contact band heading (80) and text (300), and the catalogue page introduction (300). Leave a box empty to keep the standard text.
- **Search engines:** page title (70) and description (160) for the home page. On the products page the title becomes
  “Product catalogue | your title”.
- The live preview can show the Home or Products page.
- Publishing writes `site/data/website.json` and the Website_Settings row `website`.

## How the website applies it
`site/assets/js/site-settings.js` loads `data/website.json` and `data/theme.json` (for the logo) after the catalogue has loaded and
applies them on both pages. If a file is missing, nothing changes. For dashboard previews it exposes:
- `window.StationeryTheme.apply(themeDraft)`: sets the theme variables inline on `<html>`, loads the chosen Google font and swaps the logo.
- `window.StationerySiteSettings.apply(websiteDraft)`: can be called again and again. It restores the original texts when a field is emptied.

The top part of `site-settings.js` (font list, defaults, contrast maths, CSS variable rules) has no DOM code. The server
(`dashboard/features/theme.js`) `require`s it, so the dashboard badges, the publish check and the generated CSS use the same code.

## Google setup
Nothing new. Both documents use the existing `settings.sync` operation (`apps-script/Settings.gs`) into the **Website_Settings**
sheet. If Google Sheets is not configured, publishing still updates the website files and the dashboard says that no Sheets copy was made.

## Limitations
- The SEO title and description are set by JavaScript. Google runs JavaScript, but some other crawlers and link previews read only the
  original `<title>`/`<meta>` in the HTML.
- Very dark page backgrounds are supported for text, cards, chips, the drawer and the modal. A few feature stylesheets (enquiry
  form inputs, pricing, reels) still use their own light colours.
- The Apps Script side only checks the key and size of the settings JSON (generic `settings.sync`). Full validation is done by the Node gateway,
  which is the only writer.
- *Clean up unused images* (an older dashboard tool) checks only products, categories, carousel and company data. It could delete an
  uploaded logo, so re-upload the logo if that happens.
