# Pokemon App

Private, single-user Pokémon TCG collection tracker. Static PWA on GitHub Pages. UK, British English, £.
£0 running cost: no paid APIs, no AI/vision keys, no servers, no build step.

## Repos
- `pokemon-app` (public): this code, served by GitHub Pages. Never commit secrets or collection data here.
- `pokemon-app-data` (private, created with an empty `{"schema":1,"cards":{}}`): only `collection.json`, read/written by the app through the GitHub Contents API
  with a fine-grained token (Contents: read & write, that repo only). The token is typed into the app once per
  device and kept in localStorage. It is never in this repo.

## Run locally
`python -m http.server 8765` then open http://localhost:8765 (or the `pokemon-app` entry in `.claude/launch.json`).
Icons/splash screens: `node tools/make-icons.mjs` regenerates everything in `icons/`.

## Structure
- `index.html`: shell, iOS meta tags, splash screen links
- `manifest.webmanifest`: name "Pokemon App", standalone, black
- `sw.js`: service worker. App files: stale-while-revalidate. `assets.tcgdex.net` images/logos: cache-first, kept.
  **Bump `VERSION` on every deploy**, and add any new file to `SHELL_FILES`.
- `css/app.css`: black/graphite monochrome iOS styling
- `js/app.js`: hash router (`#/`, `#/set/:id`, `#/scan`, `#/settings`), views, card sheet
- `js/tcgdex.js`: TCGdex client + IndexedDB cache (series index 1 day, set 7 days, stale data used offline)
- `js/store.js`: local collection (localStorage `pa.collection`), merge, backup import/export
- `js/db.js`: tiny IndexedDB key/value wrapper
- `tools/make-icons.mjs`: dependency-free PNG generator for icons and iPhone splash screens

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
  The URL loads a search in a real browser (curl gets 403 from bot blocking). Filters not yet checked on the results page.
- **GitHub Pages**: free plan = public repo only; no access control on the site. The app is reachable by URL,
  but the collection is only readable with the token.

## Progress
- [x] Stage 1 (local): git, scaffold, icons/splash, manifest, service worker, CLAUDE.md
- [x] Stage 1 (remote): repos created under Mok-y (2026-12-08), Pages on `main` / root, `.nojekyll`. Live: https://mok-y.github.io/pokemon-app/
- [x] Stage 2: sets by series with logos and progress; set page with main/master stats, grid owned/missing,
      search by name or number, All/Owned/Missing filter, card sheet with per-variant quantities, promo + ETB tag,
      backup export/import (merge). Tested locally in a 375px viewport: add/remove, variants, secret rares,
      persistence across reload, base1 (holo/1st edition), svp (promos), no console errors.
- [ ] Stage 3: missing list (main/master toggle), eBay links, copy/share as text
- [ ] Stage 4: sync with pokemon-app-data (Contents API, sha-based writes, offline queue, merge on conflict), token setup
- [ ] Stage 5: scanning (ETB mode OCR → image-hash fallback → any-set mode)

## Next steps
1. User tests stage 2 on iPhone and PC.
2. Stage 3.
