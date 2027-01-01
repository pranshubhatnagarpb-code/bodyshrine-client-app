// Minimal service worker: it exists only so browsers treat the portal as an
// installable app. It caches nothing and lets every request go to the network
// as normal, so new deployments show up straight away.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
