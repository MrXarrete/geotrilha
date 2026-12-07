// GeoTrilha — service worker: guarda o app para funcionar offline.
// Mapas, PDFs e dados ficam no IndexedDB (não passam por aqui).
const VERSION = 'geotrilha-v1.0.0';
const ASSETS = [
  './', './index.html', './styles.css', './manifest.webmanifest',
  './app.js', './state.js', './db.js', './util.js', './ui.js', './geo.js', './dem.js', './tiles.js', './crs.js',
  './pdfmap.js', './features.js', './forms.js', './photos.js', './modes.js', './track.js', './io.js',
  './leaflet.js', './leaflet.css', './proj4.js', './piexif.js', './pdf-lib.min.js', './pdf.min.js', './pdf.worker.min.js',
  './jszip.min.js', './togeojson.umd.js', './shp.min.js',
  './icon-192.png', './icon-512.png', './icon-maskable-512.png', './icon-180.png',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' })))));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('geotrilha-') && k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('message', (e) => { if (e.data === 'skipWaiting') self.skipWaiting(); });
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // tiles e serviços externos: rede direta
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => {
      if (hit) return hit;
      return fetch(req).catch(() => (req.mode === 'navigate' ? caches.match('./index.html') : Response.error()));
    })
  );
});
