const release = "__NLPPRO_RELEASE__";
const staticFiles = ["__NLPPRO_FILES__"];
const scope = new URL(self.registration.scope);
const cachePrefix = "nlppro:" + scope.href + ":";
const cacheName = cachePrefix + release;
const staticURLs = staticFiles.map(name => new URL(name, scope).href);
const entry = new URL("index.html", scope).href;

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    const requests = staticURLs.map(url => new Request(url, {cache: "reload"}));
    await cache.addAll(requests);
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith(cachePrefix) && name !== cacheName)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== scope.origin) return;
  const localPage = request.mode === "navigate" &&
    (url.pathname === scope.pathname || url.pathname === new URL(entry).pathname);
  const cachedKey = localPage ? entry : url.href;
  if (!staticURLs.includes(cachedKey)) return;

  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return (await cache.match(cachedKey)) || fetch(request);
  })());
});
