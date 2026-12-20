/* Printing Management System — Offline-First App-Shell Service Worker (v2).
 *
 * Caching policy:
 * - App shell (/, /index.html, manifest, icons): precached & served offline as navigation fallback.
 * - Immutable versioned static assets (/assets/*, /fonts/*, /icons/*): cache-first.
 * - Authenticated API traffic (/api/*, /socket): NEVER stored in CacheStorage.
 *   Structured tenant-scoped business data lives exclusively inside IndexedDB.
 * - App updates NEVER delete IndexedDB or unsynchronized outbox mutations.
 */
const VERSION = 'v2';
const SHELL_CACHE = `pms-shell-${VERSION}`;
const RUNTIME_CACHE = `pms-runtime-${VERSION}`;

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', event => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      await Promise.allSettled(
        SHELL_ASSETS.map(url => cache.add(new Request(url, { cache: 'reload' })))
      );
      // Do not force-abort active sync transactions in older tabs unless requested.
    })()
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter(key => key.startsWith('pms-') && key !== SHELL_CACHE && key !== RUNTIME_CACHE)
          .map(key => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', event => {
  if (event.data === 'SKIP_WAITING') {
    void self.skipWaiting();
  } else if (event.data === 'CLEAR_RUNTIME_CACHE') {
    event.waitUntil(caches.delete(RUNTIME_CACHE));
  }
});

function isCacheable(response) {
  return Boolean(response) && response.status === 200 && response.type === 'basic';
}

async function networkFirstNavigation(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request);
    if (isCacheable(response)) {
      await cache.put('/index.html', response.clone());
    }
    return response;
  } catch {
    const cached = (await cache.match('/index.html')) || (await cache.match('/'));
    if (cached) return cached;
    return new Response(
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline — Printing Management System</title><style>body{font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f8fafc;color:#0f172a;padding:1.5rem;text-align:center}.card{max-width:400px;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:1.5rem}h1{font-size:1.125rem;margin:0 0 .5rem}p{font-size:.875rem;color:#475569;margin:0 0 1rem}button{background:#146b60;color:#fff;border:0;border-radius:8px;padding:.5rem 1rem;font-weight:600;cursor:pointer}</style></head><body><div class="card"><h1>You are offline</h1><p>This app needs to be opened once while online so it can save the workspace for offline use.</p><button onclick="location.reload()">Try again</button></div></body></html>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
  }
}

async function cacheFirstStatic(request) {
  const cache = await caches.open(RUNTIME_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (isCacheable(response)) {
      await cache.put(request, response.clone());
    }
    return response;
  } catch {
    return Response.error();
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never cache authenticated API calls, SSE streams, or mutations in CacheStorage.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket')) return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }

  // Cache-first for versioned static assets, fonts, icons, and manifest.
  const cacheablePath =
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/fonts/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname === '/manifest.webmanifest';
  if (!cacheablePath) return;

  event.respondWith(cacheFirstStatic(request));
});
