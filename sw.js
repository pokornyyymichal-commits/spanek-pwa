// Service worker: offline cache aplikace + push notifikace.
// Při každé změně souborů PWA zvyš VERSION, aby se cache obnovila.
const VERSION = "v10";
const CACHE = `spanek-${VERSION}`;
const SHELL = [
  "./",
  "index.html",
  "styles.css",
  "app.js",
  "config.js",
  "manifest.json",
  "icons/icon-192.png",
  "icons/apple-touch-icon.png",
  "icons/badge-72.png",
];

self.addEventListener("install", (event) => {
  // cache: "reload" = obejít HTTP cache (GitHub Pages posílá max-age=600), ať se uloží opravdu nová verze
  event.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith("spanek-") && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

// Soubory aplikace: stale-while-revalidate. API (jiný původ) jde vždy na síť.
self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const key = req.mode === "navigate" ? "index.html" : req;
    const cached = await cache.match(key, { ignoreSearch: true });
    const network = fetch(new Request(req.url, { cache: "no-cache", credentials: "same-origin" })).then((res) => {
      if (res.ok && res.type === "basic") cache.put(key, res.clone());
      return res;
    }).catch(() => null);
    if (cached) {
      event.waitUntil(network);
      return cached;
    }
    return (await network) || new Response("Offline", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  })());
});

// ---------------- Push ----------------
self.addEventListener("push", (event) => {
  let msg = {};
  try { msg = event.data ? event.data.json() : {}; } catch { msg = { body: event.data?.text() }; }

  const title = msg.title || "Spánek a absence";
  const options = {
    body: msg.body || "",
    tag: msg.tag || undefined,
    renotify: Boolean(msg.tag),
    icon: "icons/icon-192.png",
    badge: "icons/badge-72.png",
    data: { url: msg.url || "./" },
    timestamp: msg.ts || Date.now(),
  };

  // iOS vyžaduje, aby každý push zobrazil notifikaci – jinak může subscription zrušit.
  event.waitUntil((async () => {
    await self.registration.showNotification(title, options);
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    clients.forEach((c) => c.postMessage({ type: "refresh" }));
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "./", self.registration.scope).href;
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of clients) {
      if (new URL(c.url).origin === self.location.origin) {
        c.postMessage({ type: "navigate", url: target });
        c.postMessage({ type: "refresh" });
        return c.focus();
      }
    }
    return self.clients.openWindow(target);
  })());
});

// Když prohlížeč subscription obnoví sám (Chrome), přihlásí ji app.js při dalším startu.
