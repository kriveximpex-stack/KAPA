# Instagram Reels Collection

A gallery of your Instagram reels on the homepage. Visitors tap a reel card to watch it in a pop-up window; the official
Instagram player loads only at that moment (no Instagram script, nothing preloaded), so the page stays fast.

## Using it (dashboard → Instagram Reels Collection)

1. **Add a reel** – in Instagram tap *Share → Copy link* and paste it. Links to `/reel/`, `/reels/`, `/p/` and `/tv/` are accepted;
   tracking parameters (`?igsh=…`) are removed automatically. Each reel can only be added once.
2. **Thumbnail** – click *Upload thumbnail* (a tall 9:16 screenshot of the reel works best). Without a thumbnail, a coloured card
   with a play icon and the caption is shown, so there are never broken images.
3. **Caption** (optional, 150 characters) – shown on the card and used as the image description for screen readers.
4. **Order** – drag the ⠿ handle (mouse or finger), use the ↑ ↓ buttons, or focus the handle and press the arrow keys.
5. **Show / Remove** – the *Show* switch hides a reel without deleting it; *Remove* deletes it from the list (asks first).
6. **Section settings** – on/off switch, heading, description, how many reels are shown before *View more*, and columns for
   computers (2–6), tablets (2–4) and phones (1–3).
7. The **Live preview** on the right shows your unpublished changes. Click a reel there to try the video window.
8. **Save draft** keeps your work without changing the website. **Publish changes** writes `site/data/reels.json`, then use
   *Publish to GitHub* to update the live website.

## Data and Google Sheets

- Draft and full copy: `dashboard/private/` (never published). Public file: `site/data/reels.json`. It contains only visible reels
  and the fields the website needs (`id, url, shortcode, thumbnail, caption`).
- Publishing mirrors every reel into the **Instagram_Reels** sheet (Apps Script operation `reels.sync` in `apps-script/Reels.gs`),
  one row per Reel ID: URL, thumbnail reference, caption, display order, active, version, `Published` and last-updated time.
  If you remove a reel, its row is kept and marked **Removed**. Rows are never deleted. Section settings go to
  **Website_Settings** under the key `reels`.
- Setup: copy `apps-script/Reels.gs` into the Apps Script project with the other `.gs` files and deploy a new version. The
  Instagram_Reels sheet is already part of the schema. If it is missing, use *Upgrade sheet structure* in the dashboard.
- Validation runs in both Node (`dashboard/features/reels.js`) and Apps Script. Sheet cells are formula-safe.

## Optional automatic thumbnails (Meta oEmbed)

The dashboard never scrapes Instagram. If the server has `META_OEMBED_TOKEN` set (a Meta app token with *oEmbed Read*), a
**Get from Instagram** button appears and calls Meta's official `graph.facebook.com/instagram_oembed` endpoint from the server
(8-second timeout; the token never reaches the browser or any response). A thumbnail is used **only if** Meta returns
`thumbnail_url` from an Instagram/Facebook CDN host; the image is then saved as a normal upload, because CDN links expire.

As of December 2026, Meta's Graph API v27.0 reference for `instagram_oembed` lists only `html, provider_name, provider_url, type,
version, width`. `thumbnail_url` is no longer documented, so expect this button to usually reply "upload a custom
thumbnail". Custom uploads are the supported way to add thumbnails.

## Limitations

- The pop-up uses `https://www.instagram.com/reel/<code>/embed/`. Private, deleted or age-restricted reels, and browsers that
  block third-party content, cannot play there. The pop-up always shows **Open on Instagram**, and a fallback message
  appears if the player hasn't loaded after about 8 seconds. Browsers cannot see inside Instagram's frame, so an
  embed that loads but shows an error page still counts as loaded. For that case a hint under the player
  points to the button.
- Up to 60 reels. Changes reach the live site only after *Publish to GitHub*.
