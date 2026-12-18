// Service worker: makes the app open instantly and work offline (e.g. on the subway).
// Bump VERSION whenever app files change so phones pick up the new version.
const VERSION = "commute-v6";
const SHELL = [
  "./",
  "index.html",
  "style.css",
  "app.js",
  "logic.js",
  "live.js",
  "manifest.webmanifest",
  "timetable.json",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/apple-touch-icon.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  const isTimetable = new URL(req.url).pathname.endsWith("/timetable.json");
  if (isTimetable) {
    // Network first (fresh timetable), fall back to the saved copy when offline.
    e.respondWith(
      fetch(req).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put("timetable.json", copy)); }
        return res;
      }).catch(() => caches.match("timetable.json"))
    );
    return;
  }
  // App files: answer from cache instantly, refresh the cache in the background.
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      const fresh = fetch(req).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
        return res;
      }).catch(() => cached);
      return cached || fresh;
    })
  );
});
