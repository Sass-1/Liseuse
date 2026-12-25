// Service worker : l'app s'ouvre même sans réseau.
// ⚠️ Change VERSION à chaque mise en ligne d'une modification.
const VERSION = 'v7';
const CACHE = 'liseuse-' + VERSION;
const SHELL = [
  './',
  'index.html',
  'css/style.css',
  'js/app.js',
  'js/db.js',
  'js/drive.js',
  'js/reader.js',
  'js/engine-pdf.js',
  'js/engine-epub.js',
  'js/store.js',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
  'vendor/pdfjs/pdf.min.js',
  'vendor/pdfjs/pdf.worker.min.js',
  'vendor/epubjs/epub.min.js',
  'vendor/epubjs/jszip.min.js',
];

self.addEventListener('install', (e) => {
  // cache: 'reload' contourne le cache HTTP (GitHub Pages garde les fichiers 10 min)
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

// Fichiers de l'app : réponse immédiate depuis le cache, mise à jour en arrière-plan.
// Les appels à Google (connexion, Drive) ne passent jamais par ici.
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;

  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = (await cache.match(req, { ignoreSearch: true }))
      || (req.mode === 'navigate' ? await cache.match('./') : undefined);
    const network = fetch(req, { cache: 'no-cache' })
      .then((res) => {
        if (res.ok && res.type === 'basic') cache.put(req, res.clone());
        return res;
      })
      .catch(() => null);
    if (cached) {
      e.waitUntil(network);
      return cached;
    }
    return (await network) || new Response('Hors ligne', { status: 503 });
  })());
});
