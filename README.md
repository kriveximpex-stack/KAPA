# Stationery B2B website + authenticated dashboard

```
stationery-b2b/
├── start-dashboard.bat     ← double-click on Windows
├── start-dashboard.sh      ← macOS / Linux
├── dashboard/              ← LOCAL ONLY. Never pushed.
│   ├── server.js           (authenticated Node.js gateway; loopback by default)
│   ├── public/             (dashboard UI)
│   └── backups/            (auto-created: last 30 versions of each data file)
└── site/                   ← THIS is the git repo you push to GitHub
    ├── index.html, products.html, 404.html
    ├── assets/css, assets/js, assets/images (+ uploads/)
    └── data/  site.json · categories.json · products.json · carousel.json
```

**How the dashboard stays private:** only the `site/` folder is a git repository. The dashboard sits
outside it, so git cannot see or push it.

---

## What the dashboard manages

| Dashboard section | What the owner can do | Details |
| --- | --- | --- |
| Overview | New enquiries, recent activity, setup checklist | [enquiries.md](docs/enquiries.md) |
| Enquiries | Search, filter, sort, edit details, change status, export CSV, create a quotation | [enquiries.md](docs/enquiries.md) |
| Quotations | Build quotations (CTN × price, charges, your own tax lines), preview, PDF, status | [pricing-quotations.md](docs/pricing-quotations.md) |
| Attachments | Preview and download customer files stored privately in Google Drive | [attachments.md](docs/attachments.md) |
| Products / Categories / Homepage carousel / Company details | As before | this README |
| Product Pricing | Optional price per CTN and MOQ; show or hide prices on the website | [pricing-quotations.md](docs/pricing-quotations.md) |
| Instagram Reels Collection | 9:16 reel grid with pop-up playback, custom thumbnails, drag-and-drop order | [reels.md](docs/reels.md) |
| Enquiry Form Settings | Add, remove, rename and reorder fields; required fields; validation rules; live preview | [enquiry-form.md](docs/enquiry-form.md) |
| Theme Settings | Colours, fonts, logo, header/footer style, corners, cards, with contrast checks and live preview | [theme.md](docs/theme.md) |
| Website Settings | Show or hide home sections, announcement bar, SEO text, contact band text | [theme.md](docs/theme.md) |
| Integrations | Google Sheets/Drive status, sheet structure upgrade, public API address | [google-setup.md](docs/google-setup.md) |
| Publish to GitHub | As before | this README |

Settings use **Save draft → Preview → Publish changes** (plus *Cancel changes* and *Reset to default*). Publishing updates the
website files in `site/` and, when configured, keeps a copy in Google Sheets. **Publish to GitHub** then puts it live.

Customers get a mobile-first enquiry drawer with **[ − ] [ n ] CTN [ + ]** quantity buttons, the form you configured with
inline validation (email, Indian mobile, PIN code and more), and optional JPG/PNG/PDF attachments up to 15 MiB each.
WhatsApp and email enquiry buttons still work even without Google.

**Dashboard sign-in is currently OFF** (`DASHBOARD_AUTH=off`). The dashboard opens without a login, but only on the computer
running it (`http://localhost:4000`). Set `DASHBOARD_AUTH=google` before letting anyone else reach it; see
[google-setup.md](docs/google-setup.md). Google Sheets, Drive and Apps Script are not connected until you follow that guide.

Commands (from `stationery-b2b/`): `npm ci` once, then `npm start` (real dashboard), `npm run demo` (sandbox: Google simulated
in memory, changes discarded), `npm test` (server and Apps Script tests), `npm run test:ux` (browser usability and accessibility
tests, see [ux-testing.md](docs/ux-testing.md)). Security, retention and operations: [operations.md](docs/operations.md).

The original static-publishing instructions below still apply. Keeping the dashboard outside the public `site/` folder is not a
substitute for authentication. Never put customer data or private prices in `site/`.

## 1. Requirements (one-time)
- **Node.js 22.16+ and npm** – https://nodejs.org (LTS)
- **Git** – https://git-scm.com
- A **GitHub** account

## 2. One-time GitHub setup
1. On GitHub, create a new **empty** repository (e.g. `apex-stationery-site`). Don't add a README.
2. Open a terminal **inside the `site` folder** and run:
   ```bash
   git init -b main
   git add -A
   git commit -m "Initial website"
   git remote add origin https://github.com/<your-username>/<repo-name>.git
   git push -u origin main
   ```
   The first push opens a GitHub sign-in window (Git Credential Manager). After that, pushes from
   the dashboard work without asking again.
3. Turn on hosting: GitHub repo → **Settings → Pages** → *Source: Deploy from a branch* →
   Branch **main**, folder **/ (root)** → Save. Your site appears at
   `https://<your-username>.github.io/<repo-name>/` within a couple of minutes.
4. *(Optional)* Custom domain: in **Settings → Pages → Custom domain**, enter e.g.
   `www.yourcompany.com`, then add the DNS records GitHub shows you at your domain registrar.

## 3. Everyday workflow
1. First run `npm ci` (Google setup is optional and can come later). Then double-click **start-dashboard.bat** (or run `./start-dashboard.sh`). It opens http://localhost:4000
2. Edit content:
   - **Products** – add / edit / copy / delete, upload images, toggle *Featured* and *Visible*
   - **Categories** – add, reorder, edit images
   - **Homepage carousel** – add slides, reorder with ↑ ↓, show/hide
   - **Company details** – name, contacts, WhatsApp number, About text, "Why choose us"
3. Click **↗ Preview website** to check the result locally.
4. Go to **Publish to GitHub**, type a short description, click **Commit & push**.
   The live site updates in about 1–2 minutes.

Every save is written immediately to `site/data/*.json`; nothing goes live until you publish.

## 4. Enquiry channels
Visitors add products to an **Enquiry list**, enter their name/company/quantities, and send it via
**WhatsApp** or **email** to the number/address in *Company details*. These two messaging actions still work on a static host. The new **Submit enquiry** action requires the configured Node gateway and Google Sheets. It confirms success only after the enquiry is saved.

## 5. Tips
- Image sizes: products square (~800×800), categories 4:3 (~800×600), slides ~1600×700.
  Compress images (e.g. squoosh.app, WebP/JPG) to under ~300 KB each.
- **Publish → Remove unused images** deletes uploads no longer used by any item.
- Made a mistake? Previous versions of every data file are in `dashboard/backups/`, and every
  published version is in your GitHub history.
- To change colours and fonts, use **Theme Settings** (don't edit `theme.css` by hand; publishing regenerates it).
- Different port: `PORT=5000 node --env-file-if-exists=.env dashboard/server.js` (Windows: `set PORT=5000` first).

## 6. Alternative: keep everything in one repo
If you want the dashboard version-controlled too (privately), keep `site/` as the public repo above
and put the whole `stationery-b2b` folder in a **separate private** repo with `site/` in its
`.gitignore`. Don't put the dashboard in the public site repo.
