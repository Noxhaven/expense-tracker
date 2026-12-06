/* Expense Tracker — offline app shell. Expense records stay in localStorage / IndexedDB, not in this cache. */
importScripts('./lib/sw-strategy.js');

const CACHE_NAME = 'expense-tracker-shell';
const SHELL = ['./index.html', './manifest.webmanifest', './sw.js', './lib/sw-strategy.js'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (!shouldHandleFetch(event.request, self.location.origin)) return;
  event.respondWith(resolveShellRequest(event.request, {
    fetchImpl: (req) => fetch(req),
    openCache: () => caches.open(CACHE_NAME),
    match: (req) => caches.match(req),
    isShell: isShellRequest(event.request.url, SHELL),
    fallbackUrl: './index.html',
  }));
});
