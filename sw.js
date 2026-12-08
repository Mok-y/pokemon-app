// Service worker: app shell offline, TCGdex card images cached on first view.
// Bump VERSION on every deploy so phones pick up the new files.
const VERSION = 'v0.10.2';
const SHELL = `pa-shell-${VERSION}`;
const IMAGES = 'pa-images-v1';
const SHELL_FILES = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/db.js', 'js/store.js', 'js/tcgdex.js', 'js/prices.js', 'js/merge.js', 'js/sync.js', 'js/sync-core.js', 'js/scan.js', 'js/etbs.js', 'js/chart.js',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/favicon-32.png',
];

self.addEventListener('install', (event) => {
  // cache: 'reload' skips the browser's HTTP cache (GitHub Pages allows 10 minutes), so a new
  // version never precaches the previous version's files.
  event.waitUntil(caches.open(SHELL)
    .then((c) => c.addAll(SHELL_FILES.map((f) => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('pa-shell-') && key !== SHELL) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Card images, set logos and the pinned OCR engine + language data never change: cache first, keep forever.
  if (url.hostname === 'assets.tcgdex.net' || url.hostname === 'cdn.jsdelivr.net' || url.hostname === 'tessdata.projectnaptha.com') {
    event.respondWith((async () => {
      const cache = await caches.open(IMAGES);
      const hit = await cache.match(req, { ignoreVary: true });
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok || res.type === 'opaque') cache.put(req, res.clone()).catch(() => {});
      return res;
    })());
    return;
  }

  // App files: served from this version's cache (instant, works offline). New versions arrive as a
  // new service worker (VERSION bump), which precaches a complete, matching set of files.
  if (url.origin === self.location.origin) {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL);
      const hit = await cache.match(req, { ignoreSearch: true }) || (req.mode === 'navigate' && await cache.match('index.html'));
      if (hit) return hit;
      const res = await fetch(req, { cache: 'no-cache' });
      if (res.ok && !url.pathname.includes('/icons/splash-')) cache.put(req, res.clone()).catch(() => {});
      return res;
    })());
  }
  // Everything else (TCGdex API, GitHub API) goes straight to the network; the app caches API data itself.
});
