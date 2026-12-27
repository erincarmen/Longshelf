/* Long Shelf service worker: makes the app open without a connection.

   Your books are not in here. They live in localStorage, which this file can't touch.

   The page is network-first: online you get whatever index.html is on GitHub, and the saved
   copy is used only if the network fails or takes over 3 seconds. Cache-first would open a bit
   faster, but would keep showing the old app whenever VERSION wasn't bumped after an upload.

   VERSION: you don't need to bump it for a new index.html. Bump it to throw away the saved
   page, sync code, manifest and icons and start fresh. Saved covers are kept. */
const VERSION = "2";

// Every site under <user>.github.io shares one cache storage, so only names with this prefix are ours.
const PREFIX = "long-shelf-";
const SHELL = `${PREFIX}shell-v${VERSION}`;
const COVERS = `${PREFIX}covers-v1`;

const PAGE_TIMEOUT = 3000;
const MAX_COVERS = 400;
const COVER_FRESH_FOR = 7 * 24 * 60 * 60 * 1000;   // don't re-download a saved cover more than weekly
const SAVED_AT = "x-saved-at";

const inScope = (path) => new URL(path, self.registration.scope).href;
const PAGE = inScope("./");
const ASSETS = [
  "sync.js",
  "manifest.json",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
  "icons/apple-touch-icon.png"
].map(inScope);

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    await cache.add(new Request(PAGE, { cache: "reload" }));
    // A missing extra file shouldn't cost you offline support.
    await Promise.allSettled(ASSETS.map((url) => cache.add(new Request(url, { cache: "reload" }))));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const old = (await caches.keys()).filter((name) => name.startsWith(PREFIX) && name !== SHELL && name !== COVERS);
    await Promise.all(old.map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  const address = url.origin + url.pathname;

  if (request.mode === "navigate") {
    if (address === PAGE || address === inScope("index.html")) event.respondWith(page(event));
  } else if (ASSETS.includes(address)) {
    event.respondWith(asset(event, address));
  } else if (request.destination === "image" && isCoverHost(url)) {
    event.respondWith(cover(event));
  }
  // Anything else (book searches, a future sync backend) goes straight to the network, untouched.
});

const isCoverHost = (url) => url.protocol === "https:" &&
  (url.hostname === "covers.openlibrary.org" || url.hostname.endsWith(".mzstatic.com"));

// Cache trouble (full storage, private browsing) counts as "nothing saved", never as an error.
async function lookUp(cacheName, key) {
  try { return await (await caches.open(cacheName)).match(key, { ignoreVary: true }); } catch { return undefined; }
}
async function save(cacheName, key, response) {
  try { await (await caches.open(cacheName)).put(key, response); } catch { /* the page still has its copy */ }
}

/* ---------- The page: network first, saved copy after 3 seconds ---------- */
async function page(event) {
  // "no-cache" asks GitHub whether the file changed, instead of trusting the browser's 10-minute copy.
  const network = fetch(event.request.url, { cache: "no-cache" }).then((response) => {
    if (response.ok) event.waitUntil(save(SHELL, PAGE, response.clone()));
    return response;
  });
  event.waitUntil(network.catch(() => {}));      // a slow answer still gets saved for next time

  const timeout = new Promise((resolve) => setTimeout(resolve, PAGE_TIMEOUT));
  const quick = await Promise.race([network.catch(() => undefined), timeout]);
  if (quick?.ok) return quick;
  return (await lookUp(SHELL, PAGE)) || network;
}

/* ---------- Sync code, manifest and icons: saved copy now, refresh behind it ---------- */
async function asset(event, address) {
  const network = fetch(event.request).then((response) => {
    if (response.ok) event.waitUntil(save(SHELL, address, response.clone()));
    return response;
  });
  event.waitUntil(network.catch(() => {}));
  return (await lookUp(SHELL, address)) || network;
}

/* ---------- Covers: saved copy now, refresh behind it if it's over a week old ---------- */
async function cover(event) {
  const { request } = event;
  const saved = await lookUp(COVERS, request.url);
  if (saved) {
    const age = Date.now() - Number(saved.headers.get(SAVED_AT));
    if (age > COVER_FRESH_FOR) {
      event.waitUntil(fetch(request).then((response) => saveCover(request.url, response)).catch(() => {}));
    }
    return saved;
  }
  const response = await fetch(request);
  if (canSave(response)) event.waitUntil(saveCover(request.url, response.clone()));
  return response;
}

// The app reads cover pixels to pick spine colors, which needs a "cors" response. "Opaque" ones
// would break that and are billed at several MB each against storage, so they are never saved.
const canSave = (response) => response.type === "cors" && response.status === 200 &&
  (response.headers.get("content-type") || "").startsWith("image/");

async function saveCover(url, response) {
  if (!canSave(response)) return;
  try {
    const headers = { "content-type": response.headers.get("content-type"), [SAVED_AT]: String(Date.now()) };
    await save(COVERS, url, new Response(await response.blob(), { headers }));
    await trimCovers();
  } catch { /* the download was cut off; try again next time */ }
}

let trimming = null;
function trimCovers() {
  trimming ??= (async () => {
    try {
      const cache = await caches.open(COVERS);
      const keys = await cache.keys();            // oldest first
      await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_COVERS)).map((key) => cache.delete(key)));
    } catch { /* trimmed next time */ }
  })().finally(() => { trimming = null; });
  return trimming;
}
