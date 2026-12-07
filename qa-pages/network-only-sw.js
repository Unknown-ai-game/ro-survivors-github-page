// Scope is /qa/ only. No CacheStorage writes or changes to the normal worker.
self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", event => {
  const request = event.request;
  if (new URL(request.url).origin !== self.location.origin || !["GET", "HEAD"].includes(request.method)) {
    event.respondWith(Response.error());
    return;
  }
  event.respondWith(fetch(new Request(request, { cache: "no-store" })));
});
