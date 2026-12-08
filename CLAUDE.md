# MOKDEX

App name: **MOKDEX** (renamed from "Pokemon App" on 2026-12-08; repos and URL kept as `pokemon-app`).
Private, single-user Pokémon TCG collection tracker. Static PWA on GitHub Pages. UK, British English, £.
£0 running cost: no paid APIs, no AI/vision keys, no servers, no build step.

## Repos
- `pokemon-app` (public): this code, served by GitHub Pages. Never commit secrets or collection data here.
- `pokemon-app-data` (private, created with an empty `{"schema":1,"cards":{}}`): only `collection.json`, read/written by the app through the GitHub Contents API
  with a fine-grained token (Contents: read & write, that repo only). The token is typed into the app once per
  device and kept in localStorage. It is never in this repo.

## Run locally
`python -m http.server 8765` then open http://localhost:8765 (or the `pokemon-app` entry in `.claude/launch.json`).
Icons/splash screens: `python tools/make-icons.py` (needs Pillow) rebuilds everything in `icons/` from the user's logo
`assets/mokdex-logo-source.png` (icon square + MOKDEX wordmark). Source is ~370px, so icons above that are upscaled;
a higher-res original would sharpen them.

## Structure
- `index.html`: shell, iOS meta tags, splash screen links
- `manifest.webmanifest`: name "MOKDEX", standalone, black
- `sw.js`: service worker. App files: cache-first from a per-version precache (fetched with `cache: reload` so the
  HTTP cache never leaks old files in); a new version = a new VERSION. `assets.tcgdex.net` images/logos: cache-first, kept.
  **Bump `VERSION` on every deploy**, and add any new file to `SHELL_FILES`. The page reloads itself once when a new
  service worker takes over (`controllerchange`) and checks for updates on `visibilitychange`, so phones update on next open.
- `css/app.css`: black/graphite monochrome iOS styling
- `js/app.js`: hash router (`#/`, `#/set/:id`, `#/missing/:id`, `#/scan`, `#/dupes`, `#/settings`), views, card sheet
- `js/tcgdex.js`: TCGdex client + IndexedDB cache (series index 1 day, set 7 days, stale data used offline)
- `js/store.js`: local collection (localStorage `pa.collection`), merge, backup import/export
- `js/db.js`: tiny IndexedDB key/value wrapper
- `js/merge.js`: pure merge logic (per card, per variant, promo separately; newest change wins)
- `js/sync-core.js`: GitHub Contents API read/merge/write with sha + retry on 409 (pure, fetch injected)
- `js/sync.js`: sync controller: token in localStorage `pa.ghToken`, when to sync, status
- `tests/sync.test.mjs`: `node --test tests/` runs merge/sync tests against a fake GitHub (14 tests)
- `js/chart.js`: daily collection-value snapshots (localStorage `pa.valueHistory`, this device only, max 730 days) and
  the SVG line chart with touch/hover tooltip used on the home summary
- `js/prices.js`: £ prices (TCGdex card detail pricing × ECB rate), cached 1 day in IndexedDB
- `js/scan.js`: scanner engine: card edge detection + crop, OCR strips, Tesseract.js workers, number parsing,
  image signatures (dHash), set / any-set matching. Loaded on demand from the Scan tab.
- `js/etbs.js`: ETB catalogue: every English ETB (XY → Mega Evolution) by TCGdex set id, its promo card ids, and
  subsets whose cards come in the same packs (Trainer Gallery, Shiny Vault, Classic Collection). `etbForCard()` decides the logged ETB.
- `tests/scan-bench.js`: in-browser bench (fake phone photos from TCGdex images): `run()` = engine, `runUi()` = through
  the Scan screen via Upload, `fakeCamera()` + `runLive()` = hover scanning with an animated fake camera (with foil shimmer)
- `tools/make-icons.py`: builds icons (square for iOS, rounded/transparent for PC/Android, maskable) and iPhone splash screens

## Decisions
- **TCGdex (verified 2026-12-08)**
  - `/v2/en/series` + `/v2/en/series/{id}` gives every set grouped by series (~25 calls, cached daily).
    Series sorted by `releaseDate` desc; sets within a series reversed from API order (newest first).
  - `/v2/en/sets/{id}`: `cardCount.official` (printed total) and `cardCount.total`; card list with `localId`, `name`, `image`.
  - Per-card variants are not in set detail. One GraphQL query (`cards(filters:{id:"<setId>-"}, pagination:{page,count:100})`
    → `variants { normal reverse holo firstEdition }`) gets a whole set in ~3 pages. The `id` filter is a substring match,
    so results are kept only if `id` starts with `<setId>-`. Falls back to per-card REST if GraphQL fails.
  - Images: `{image}/low.webp` (grid), `{image}/high.webp` (detail). Logos: `{logo}.webp`. CORS is open (`*`),
    so `crossorigin="anonymous"` works, which the scanner's image hashing will need.
- **Main vs master set**: main = numeric `localId` ≤ `official`. Master set (v0.10.0) = every card in every finish
  (normal / reverse holo / holo / 1st edition), as collectors count it: Pitch Black (me05) = 84 main, 194 master.
  Set page counts finish slots (`masterSlots`), tiles show N/R/H pills (filled = owned), the master Missing list
  is one row per missing card × finish (eBay search adds "reverse holo").
  - Set page layout toggle (`pa.setLayout`, default `master`): "Master set · every finish" shows one tile per card ×
    finish in set order, grouped one row per card (`groupHtml`: "001 Tropius 1/2" heading, its finishes side by side,
    so pairs never split; Pitch Black = 120 rows, 194 tiles), each tile with its own owned state, finish caption and foil sheen; tapping opens the card sheet with that finish highlighted. "One per card" = old grid. Sets with `official = 0` count every card as main.
  - TCGdex flags sv/me "Rare" cards as normal + holo + reverse, but they're only printed holo: `variantList` drops
    `normal` for sv/me Rares (gives Pitch Black 194, not 199). Set cache key `set2:` (cards carry `rarity`).
- **Collection format** (`schema: 1`): `cards[cardId] = { s, l, q: {variant: qty}, qt: {variant: ms}, promo, etb, pt, t }`.
  `qt`/`pt` = when each quantity / the promo tag last changed; `t` = last change of anything. Entries stay when qty
  hits 0 (tombstone) so removals merge correctly. Merge is field by field: each variant's qty and the promo tag take
  the newest change, so edits to different variants on two devices both survive. Old entries without qt/pt use `t`.
- **Sync (v0.4.0)**: read contents (sha) → merge local+remote → PUT with sha only if remote needs changes → on 409/422
  re-read and retry (4 tries). Never overwrites: a corrupt/foreign remote file stops sync with an error, nothing written.
  Offline queue = `pa.dirty` flag + full merge (no op log needed). Triggers: 2.5 s after an edit, app start, `online`,
  returning to the app (if dirty or >20 s since last sync), Sync now. Edits made mid-sync are folded in and re-synced.
  Files >1 MB are read via the git blobs API. Verified live 2026-12-08 against pokemon-app-data via the gh CLI
  (upload, second-device pull, 409 on stale sha, 422 without sha, CORS `*`); repo reset to empty afterwards.
- **Promo tag**: per card `promo: true` + optional `etb: <setId>` ("which ETB" = which set's Elite Trainer Box).
- **eBay link** (stage 3): `https://www.ebay.co.uk/sch/i.html?_nkw={name}+{number}/{total}&LH_BIN=1&LH_PrefLoc=1&_sop=15`.
  Verified in a real browser: results page shows Buy It Now, "UK Only" and "Lowest price + P&P" applied (curl gets 403).
  Keyword search, so other printings with the same number can appear (e.g. Celebrations).
- **Prices (built in v0.3.0)**: TCGdex card detail has `pricing.cardmarket` (EUR: `trend`, `avg`, `low`,
  `avg7`, `avg30`, plus `-holo` keys = reverse/holo) and `pricing.tcgplayer` (USD, per variant). Plan: Cardmarket `trend`
  (closest market to the UK) × EUR→GBP from `api.frankfurter.dev` (ECB rates, free, no key, CORS `*`), shown as ≈ £.
  Prices are per card detail call (GraphQL has no pricing), so fetched on demand, 6 at a time, cached 1 day.
  Variant mapping: normal/holo → Cardmarket `trend` (→ `avg7` → `avg`); reverse → `trend-holo` (→ `avg7-holo` → `avg-holo`);
  0 counts as no price. Falls back to TCGplayer USD (`normal`/`holofoil`/`reverse-holofoil`/`1stEdition*`).
  Missing list prices each card by its first variant (standard printing). Full set of ~190 cards prices in ~10 s.
- **GitHub Pages**: free plan = public repo only; no access control on the site. The app is reachable by URL,
  but the collection is only readable with the token.

- **Hover scanning (v0.6.0)**
  - No shutter needed: ~7 looks a second at the guide (`lookAtFrame`: edges + 36×50 thumbnail + contrast check, so an
    empty table doesn't trigger). Two steady looks in a row (≈0.3 s) start a read. 1st read: only the set being opened
    (quick). 2nd: every set. 3rd: shows whatever it found. After a card is shown it waits for a different card.
    Shutter (read now) and Upload photo stay as backups.
  - Set being opened: picked ("Which ETB are you opening?") or learned from the last card read (`pa.scanSet`; lock = `pa.scanLock`).
  - ETB logged automatically (`js/etbs.js`): the card's own set's ETB; a promo → the box it ships in (if unknown and a box
    is being opened, that box). The confirm sheet has an ETB picker to override. Switch `pa.scanLogEtb` turns logging off.
  - The box's promo has no "123/191" to read, so after a failed in-set read the photo is compared with that ETB's promo
    pictures (`how: 'promo'`). Some promos (e.g. mep-009) have no TCGdex image and can only be typed/picked.
  - Foil guess (`foilGuess`): brightness of the artwork and of the attack/text area, each relative to the table beside
    the card (cancels camera exposure), over the frames seen while hovering. Body wobbling → reverse holo, art → holo.
    Threshold 0.03 and ratio 1.5 from simulated shimmer only (bench 24/24); the sheet shows "shine body / art" to tune
    on real cards. Pre-selects the variant; the user can tap another. Uploaded photos get no guess.
  - Confirm sheet also shows rarity (from the same cached TCGdex card call as the price; cache key `price2:`).
- **Camera & finish (v0.10.0)**
  - Camera asks for 4K; on iPhones it prefers the multi-lens "Back Triple/Dual Wide Camera" (auto-switches to macro
    up close; the plain wide lens can't focus nearer than ~15 cm). Lens picker (`#cam-lens`, `pa.camId`) and torch
    button appear only where the phone offers them. The read uses the sharpest still frame seen (`look.sharp`).
  - Crop stays 630 wide: tried up to 1260 and it caused cross-set misreads (OCR/hash tuned to 630).
  - Finish: normal vs holo comes from the card's data; only "reverse holo or not" is detected. Shimmer = brightness
    wobble (vs table) + colour (chroma) wobble per area; score = log(body/art). If the card has a reverse, the
    scanner says "Tilt the card a little…" and watches ≥14 frames (max +2 s). Every Add of a live scan stores
    `{s, w, rev}` in `pa.foilSamples` (last 100); with ≥3 reverse and ≥3 not, the cut-off is learned from them.
- **Duplicates (v0.7.0)**: a duplicate = more than one copy of the same card in the same finish (normal + reverse holo
  of one card are two different cards, as in a master set). Scan sheet: yellow "Duplicate · ×N" flag on the picture,
  banner and "Add duplicate" button, re-checked when the finish is changed; double buzz. Duplicates tab (`#/dupes`):
  spare copies (qty − 1 per finish), their £ value, by set or by price, −1 button (traded/sold, with Undo),
  Copy trade list / Share. Sort remembered in `pa.dupSort`.
- **UI polish & accessibility (v0.8.0)**, from `reports/Premium iPhone style PWA UI.md` (not committed):
  - The user does NOT want VoiceOver work (no spoken announcements / live regions / heading focus on navigation).
    Keep accessibility visual and touch: contrast, target sizes, focus rings, Reduce Motion, Increase Contrast.
  - Greys: `--text-3` #8e8e93 (6.4:1 on black; old #6e6e73 failed), `--outline` #6f6f74 for missing-card borders.
  - Tap targets ≥ 44px (segmented 44, sheet close 44, −1 48, Undo 44, switch labels 44). `:focus-visible` ring.
  - `prefers-reduced-motion` stops animations (spinner breathes instead); `prefers-contrast: more` lightens greys.
  - Sheets: `showSheet()`/`closeSheet()` make the page behind `inert`, focus the sheet title, return focus to the
    tapped card (found again by `data-id` if the grid was redrawn).
  - Toasts: kinds `ok` (green tick) / `dup` (yellow); with Undo they stay 10 s, paused while touched/focused.
    iPhone web apps can't vibrate (`haptic()` only works on Android), so feedback is visual.
  - Prices show their source and "updated …" (card sheet note, scan sheet line). `getPrice()` returns `at`.
- **iPhone feel (v0.9.0)**
  - Large titles: top-level pages (no back button) show a 34px `#large-title` in the page; the bar's small centred
    title fades in once it scrolls under the bar (`updateTopbar`, `.topbar.scrolled`). Back pages: small title only.
  - Home summary: collection value (hero number, change ▲/▼ + % over 30/90 days/all, `pa.valueRange`), value chart,
    cards / copies / sets started / duplicates. A snapshot is recorded whenever the home or Settings value finishes pricing.
  - Page transitions: View Transitions API (`document.startViewTransition`) on hashchange: deeper = push slide,
    back = pop slide, tab switch = fade; top bar and tab bar have their own transition names so they stay put.
    Skipped with Reduce Motion or no API (instant).
  - Sheets close by swiping down (grabber, or the sheet when scrolled to top; phone layout only; touch events so
    iOS scrolling doesn't cancel the drag): past 1/3 height or a flick closes, otherwise springs back.
  - Skeleton shapes (`skeletonRows/Grid/Set`) instead of spinners while sets/lists load.
  - Text size (Settings › Display, `pa.textSize` 0.9/1/1.15/1.3): CSS `zoom: var(--ts)` on `.view`, `.large-title`
    and the sheet's children (not the fixed sheet itself, which would push it off screen). Stat tiles wrap at large sizes.
  - Scanner fixes found while testing: a live read waits for ≥ 8 foil frames (max +1.2 s) so a very fast read still
    gets a reverse-holo guess; a distrusted in-set number (picture disagrees) now also searches every set before
    offering look-alikes (fixed cards from another set whose number exists in the set being opened).
- **Premium pass (v0.11.0)**
  - One accent: warm gold `--gold` #e6bd6a (11:1 on black), only for owned / complete / progress (bars, rings, qty badges,
    owned finish labels, switches, chart line, added tick). Everything else black/graphite with hairline edges, not grey boxes.
  - Set page header (v0.12.1): a two-colour glow (`setGlow`) from the set logo's own colours, skipping the logo's top
    third (the shared series badge); yellow/olive hues are pulled to amber. Falls back to the last cards' art if the logo
    has no colour. Cached per set in `pa.glow5.<setId>`. Main/Master progress rings
    (`ringHtml`, sweep in + count up on first paint), glass strip with Value / Missing.
  - Card sheet: big card (`.tilt`) that follows the finger in 3D with glare; foil sheen masked to the body (reverse) or
    picture (holo) for the finish shown (`data-fin`: tapped tile › owned › first; tapping a finish row switches it).
    At rest the foil drifts slowly and a soft light sweeps across (off with Reduce Motion).
    `.tilt` is excluded from swipe-to-close.
  - Motion: tiles press in, a newly owned master tile pops with a gold sweep (`just-owned`), stepper number bumps, home
    value counts up when prices are cached. All off with Reduce Motion. Sets without a logo show a gold monogram tile.
- **Set page & lists (v0.12.0)**
  - Master view has fixed finish columns (the set's own finishes, e.g. Normal | Reverse holo | Holo) with sticky column
    headings; a finish a card isn't printed in shows a faint dash. Sets with one finish fall back to the plain grid.
    Owned tiles: gold tick + qty badge (no caption). Pitch Black ≈ 25,000px tall (was 30,000).
  - One sticky bar: search + View button (sheet with Show All/Owned/Missing and Layout). Number index down the right
    edge (`#jump`, 12 labels, tap or slide) appears once the cards are on screen.
  - Missing / Duplicates: glass summary panel, compact sort + icon Copy/Share. Missing opens on master
    (`pa.missingScope2`, default follows `pa.setLayout`); every row names its finish (gold for foils).
- **Settings (v0.12.1)**: app header (icon, version), Cards / Copies / Value panel, Display, Backup and Card data as
  tappable rows, Sync last (collapsed "Keep iPhone and PC in step" row until set up; connected = status, Sync now, Disconnect rows).
- **ETB catalogue (researched 2026-12-08)**: Bulbapedia's Elite Trainer Box table read in a browser (it 403s fetch
  tools); every promo id/name then checked against TCGdex. XY and most SM/SwSh main-set boxes have no promo; every
  SV/ME box has one (Pokémon Center boxes: same number, stamped). Split boxes: sv01 014/013, sv04 065/066, sv05 097/098,
  me01 009/010, swsh1 ETB Plus SWSH076/077. Flowing Fists (MEP 127) isn't on TCGdex yet: add it when it is.
  Full report (not committed): `reports/Pokémon ETB promo cards.md`.
- **Scanning (v0.5.0)**
  - Tesseract.js 7.0.0 from jsDelivr (pinned; the service worker caches it and its language data cache-first).
  - Card found by its edges inside the guide frame (or whole uploaded photo), normalised to 630×880.
  - Number read from the bottom-left (SV/SwSh/SM), then a wider band, then bottom-right (older cards).
    Three preprocessed strips (adaptive thresholds dark/light + soft grey) × several page modes; stops early when
    plausible. ETB mode: plausible = in that set. Any-set: reads the whole region and votes; plausible = a real set total.
  - Parser tolerates a slash misread as 7/1/space and the rarity star read as a digit ("13071673", "130/1670").
  - Image signature: dHash of the art + whole card + art mean colour. Distance: right card ~15–26 on a phone photo,
    others 30+. A card is auto-picked only if the picture agrees (< 32, or < 45 when the total matched exactly)
    and clearly beats the next option; otherwise the sheet offers look-alikes and a type-in box.
  - ETB mode: if the number isn't in the chosen set (e.g. the box's promo), it checks every set automatically and
    says "not from the set you're opening". Logged ETB = the chosen set; promo sets add the promo tag.
  - Set signatures for ETB mode are built in the background (~10 s per set first time) and cached in IndexedDB.
  - TCG Pocket (`tcgp`, digital-only) is excluded from the ETB picker and any-set matching.
  - Bench (fake photos): engine 8/8 OCR, 8/8 image top-1; UI end-to-end 10/10 (incl. other-set and dark photos).
    Not yet tested on a real phone camera.

## Progress
- [x] Stage 1 (local): git, scaffold, icons/splash, manifest, service worker, CLAUDE.md
- [x] Stage 1 (remote): repos created under Mok-y (2026-12-08), Pages on `main` / root, `.nojekyll`. Live: https://mok-y.github.io/pokemon-app/
- [x] Stage 2: sets by series with logos and progress; set page with main/master stats, grid owned/missing,
      search by name or number, All/Owned/Missing filter, card sheet with per-variant quantities, promo + ETB tag,
      backup export/import (merge). Tested locally in a 375px viewport: add/remove, variants, secret rares,
      persistence across reload, base1 (holo/1st edition), svp (promos), no console errors.
- [x] Rename to MOKDEX + user's logo as icon/splash (v0.2.2)
- [x] Stage 3 (v0.3.0): `#/missing/:setId` with main/master toggle (remembered), sort by number/price, eBay link per card,
      cost to complete, Copy list (clipboard) and Share (iOS share sheet). Card sheet has eBay button.
- [x] Prices (v0.3.0): per-variant £ on card sheet, set value + missing count on set page, collection value in Settings.
      Still to do: price on the scan confirm screen (stage 5).
- [x] Stage 4 (v0.4.0): sync built and tested (unit tests, live API round trip, in-page fake GitHub for UI: connect,
      auto-upload, offline queue, conflict merge, bad/expired token). Waiting for the user to create their token.
- [x] Stage 5 (v0.5.0): Scan tab: ETB mode (set remembered, log-to-ETB switch) and Any set mode, rear camera with
      card guide, photo upload, confirm sheet (picture, number, set, £ price, variant, Add), Undo toast,
      "Not this card?" look-alikes, type-in number, search other sets.

- [x] v0.6.0: hover scanning (no shutter), automatic ETB from the catalogue, box promo by picture, reverse holo /
      holo guess from foil shimmer, rarity on the confirm sheet.
- [x] v0.7.0: duplicate warning on scan, Duplicates tab (spares, value, trade list, −1).
- [x] v0.8.0: quick wins from the UI report (contrast, tap sizes, focus, reduced motion, sheet focus/inert, 10 s Undo,
      added tick, price source/date). Full test 2026-12-08: unit 14/14, live hover 5/5, upload 9/12 auto + 2 right-first,
      1 weak case (very dark photo, no set chosen yet).
- [x] v0.9.0: large titles, home collection summary + value chart, slide transitions, swipe-down sheets, skeletons,
      text size setting. Bench: upload 11/12 auto (was 9/12), live hover 5/5 (also at largest text size).

- [x] v0.10.0: master set by finish (Pitch Black 194), finish pills, per-finish Missing list; camera 4K/macro lens/
      torch/sharpest frame; reverse-holo detection with tilt prompt and learning from confirmed adds.
      Bench: live hover 5/5 finish picks; upload 9–11/12 depending on run (v0.9 code gives the same misses here).

- [x] v0.10.1–0.10.2: master-set grid shows every finish as its own tile, one row per card, roomier spacing.

- [x] v0.11.0: premium pass (gold accent, set header art + rings, tilting foil card sheet, motion).

- [x] v0.12.0: finish columns + number index + one sticky bar on set page; Missing/Duplicates restyled, master default.

- [x] v0.12.1: header glow from the logo's colours, resting foil shine on the big card, tidier Settings.

## Next steps
1. User tests hover scanning with real cards on the iPhone (lens choice, torch). Reverse-holo detection learns from
   their confirmed adds; check after ~10 scans whether it picks right.
2. Confirm sync from the user's devices (no device commits in pokemon-app-data seen yet).
