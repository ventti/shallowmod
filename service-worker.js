// Public application assets only. Music downloads and sync/App Check traffic
// always go straight to the network, never to Cache Storage. Shell files are
// network-first so deployments are seen promptly; versioned CDN libraries are
// cache-first. The CDN's lazy components become available offline after use.
// Bump this when changing the worker or its shell list to replace the old cache.
const CACHE = "shallowmod-v18";
const PREFIX = "shallowmod-";
const SHELL = [
  "./",
  "./privacy.html",
  "./manifest.webmanifest",
  "./favicon.ico",
  "./favicon.svg",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png",
  "./data/index.json",
  "./data/tags-index.json",
  "./assets/ptplay",
  "./assets/ust.wasm",
  "./css/app.css",
  "./css/mod.css",
  "./js/app.js",
  "./js/archive.js",
  "./js/appearance.js",
  "./js/artwork.js",
  "./js/avatars.js",
  "./js/browse.js",
  "./js/charts.js",
  "./js/curation-ui.js",
  "./js/composer-colors.js",
  "./js/device-info.js",
  "./js/firestore-fetch.js",
  "./js/gestures.js",
  "./js/help.js",
  "./js/install.js",
  "./js/ionic-config.js",
  "./js/live-share-core.js",
  "./js/media-session.js",
  "./js/mod.js",
  "./js/module-info.js",
  "./js/passkey.js",
  "./js/pixelavatar.js",
  "./js/player.js",
  "./js/playlist-format.js",
  "./js/render-worker.js",
  "./js/sample-worker.js",
  "./js/sample-store.js",
  "./js/sample-status.js",
  "./js/search-history.js",
  "./js/sceneorg.js",
  "./js/session-audio.js",
  "./js/sound-settings.js",
  "./js/spark-md5.js",
  "./js/sync-config.js",
  "./js/sync-crypto.js",
  "./js/sync-merge.js",
  "./js/sync-qr.js",
  "./js/sync-sheet.js",
  "./js/sync-store.js",
  "./js/sync.js",
  "./js/tag-service.js",
  "./js/tag-sheet.js",
  "./js/tags-core.js",
  "./js/tags-vocab.json",
  "./js/tags.js",
  "./js/ui.js",
  "./js/user-data.js",
  "./js/waveform-levels.js",
  "./icons/app-icon.svg",
  "./icons/shallowmod.svg",
];
const BASE = new URL("./", self.location.href);
const SHELL_URLS = new Set(SHELL.map((path) => new URL(path, BASE).href));
const CDN = /^\/npm\/(?:@ionic\/core@9\.0\.4|ionicons@7\.4\.0|@dicebear\/core@10\.7\.0|@dicebear\/styles@10\.6\.0|qrcode-generator@2\.0\.4|jsqr@1\.4\.0)\//;

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith(PREFIX) && name !== CACHE).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || request.cache === "no-store" || request.headers.has("range")) return;
  const url = new URL(request.url);
  if (url.origin === BASE.origin) {
    // Only our exact, published assets; never cache arbitrary same-origin URLs
    // or query strings. Hash fragments (including sync keys) aren't requests.
    const root = request.mode === "navigate" && (url.pathname === BASE.pathname || url.pathname === new URL("index.html", BASE).pathname);
    if (root) event.respondWith(networkFirst(request, BASE.href));
    else if (!url.search && SHELL_URLS.has(url.href)) event.respondWith(networkFirst(request, url.href));
  } else if (url.origin === "https://cdn.jsdelivr.net" && !url.search && CDN.test(url.pathname)) {
    event.respondWith(cacheFirst(request));
  }
});

async function networkFirst(request, key) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok && response.status === 200 && response.type === "basic") {
      try { await cache.put(key, response.clone()); } catch { /* quota or unstorable */ }
    }
    return response;
  } catch {
    return await cache.match(key) ?? new Response("Offline", { status: 503, statusText: "Offline" });
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response.ok || response.type === "opaque") {
      try { await cache.put(request, response.clone()); } catch { /* quota or unstorable */ }
    }
    return response;
  } catch {
    return new Response("Offline", { status: 503, statusText: "Offline" });
  }
}
