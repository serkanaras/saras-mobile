const CACHE = "saras-m-0.6.0";
const FILES = ["./", "index.html", "style.css", "app.js", "mobile.js", "config.js", "schema.json", "manifest.json", "icon.svg"];
self.addEventListener("install", e => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))); });
self.addEventListener("activate", e => e.waitUntil(
  caches.keys().then(k => Promise.all(k.filter(x => x !== CACHE).map(x => caches.delete(x))))));
self.addEventListener("fetch", e => {
  if (new URL(e.request.url).origin !== location.origin) return;  // Google istekleri önbelleğe alınmaz
  e.respondWith(fetch(e.request).then(r => {
    const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
