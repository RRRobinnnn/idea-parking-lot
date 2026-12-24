"use strict";
const shell = "parking-shell-v6.0";
const assets = ["/", "/index.html", "/app.js", "/style.css", "/garage.css", "/garage.js", "/controls.js", "/controls.css", "/connections.js", "/coupe.webp", "/deck.webp", "/compact.webp", "/fleet.webp", "/qr.js", "/icon.svg", "/features.js", "/docx.js", "/manifest.webmanifest"];
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(shell).then((cache) => cache.addAll(assets)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((key) => key.startsWith("parking-shell-") && key !== shell).map((key) => caches.delete(key))
  )).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (event) => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || !assets.includes(url.pathname)) return;
  // Cache only the public app shell. Account data stays out of shared HTTP caches.
  event.respondWith(caches.open(shell).then(async (cache) => {
    if (request.mode === "navigate") {
      try { return await fetch(request); }
      catch { return cache.match("/"); }
    }
    return (await cache.match(url.pathname)) || fetch(request);
  }));
});
