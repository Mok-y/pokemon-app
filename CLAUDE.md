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
- `js/merge.js`: pure merge logic (per card, per variant, promo separately; newest change wins)
- `js/sync-core.js`: GitHub Contents API read/merge/write with sha + retry on 409 (pure, fetch injected)
- `js/sync.js`: sync controller: token in localStorage `pa.ghToken`, when to sync, status
- `tests/sync.test.mjs`: `node --test tests/` runs merge/sync tests against a fake GitHub (14 tests)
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
- [ ] Stage 5: scanning (ETB mode OCR → image-hash fallback → any-set mode). ETB mode auto-records which ETB (set) each
      scanned card came from, and shows its price on the confirm screen.

## Next steps
1. User creates the fine-grained token, connects iPhone and PC, tests sync.
2. Stage 5: scanning (ETB mode first).
