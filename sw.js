// Service worker: keeps a copy of the app on the device so it opens offline.
// Strategy: try the network first (so you always get the latest version when online),
// fall back to the saved copy when offline or when the network is very slow.
// Food databases, barcode lookups and GitHub sync are never cached here.

const CACHE = "floppy-app-v1";
const FILES = [
  "./",
  "index.html",
  "css/styles.css",
  "js/app.js",
  "js/api.js",
  "js/foods.js",
  "js/sync.js",
  "js/vendor/barcode-detector.js",
  "js/vendor/zxing-exported.js",
  "js/vendor/zxing_reader.wasm",
  "manifest.webmanifest",
  "icon.svg",
  "icons/icon-180.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/maskable-512.png",
];
const NETWORK_TIMEOUT_MS = 4000;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(FILES.map((f) => new Request(f, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("floppy-app-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return; // APIs go straight to the network
  event.respondWith(networkFirst(event, req));
});

async function networkFirst(event, req) {
  const cache = await caches.open(CACHE);
  const network = fetch(req).then((res) => {
    if (res.ok && res.type === "basic") cache.put(req, res.clone());
    return res;
  });
  event.waitUntil(network.catch(() => {})); // let a slow download finish and refresh the saved copy
  const timeout = new Promise((resolve) => setTimeout(resolve, NETWORK_TIMEOUT_MS, null));
  try {
    const res = await Promise.race([network, timeout]);
    if (res) return res;
  } catch (e) { /* offline */ }
  const saved = (await cache.match(req, { ignoreSearch: true })) || (req.mode === "navigate" ? await cache.match("index.html") : null);
  if (saved) return saved;
  return network; // nothing saved: wait for the network after all
}
