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
- `js/app.js`: hash router (`#/`, `#/set/:id`, `#/scan`, `#/settings`), views, card sheet
- `js/tcgdex.js`: TCGdex client + IndexedDB cache (series index 1 day, set 7 days, stale data used offline)
- `js/store.js`: local collection (localStorage `pa.collection`), merge, backup import/export
- `js/db.js`: tiny IndexedDB key/value wrapper
- `js/prices.js`: £ prices (TCGdex card detail pricing × ECB rate), cached 1 day in IndexedDB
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
- **Main vs master set**: main = numeric `localId` ≤ `official`. Everything else (above the total, or lettered like TG01)
  is master-only. Sets with `official = 0` count every card as main.
- **Collection format** (`schema: 1`): `cards[cardId] = { s: setId, l: localId, q: {variant: qty}, promo, etb, t }`.
  `t` = last-change ms. Entries stay when qty hits 0 (tombstone) so removals merge correctly.
  Merge = per card, newest `t` wins; never drops a card.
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
- [ ] Stage 4: sync with pokemon-app-data (Contents API, sha-based writes, offline queue, merge on conflict), token setup
- [ ] Stage 5: scanning (ETB mode OCR → image-hash fallback → any-set mode). ETB mode auto-records which ETB (set) each
      scanned card came from, and shows its price on the confirm screen.

## Next steps
1. User tests stage 3 + prices on iPhone and PC.
2. Stage 4: sync (walk user through creating the fine-grained token).
