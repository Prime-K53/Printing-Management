/* Printing Management System — app-shell service worker.
 *
 * The application is backend-authoritative, so API traffic is never cached.
 * Only the shell (HTML, manifest, icons) and static build assets are cached,
 * giving an instant repeat launch and a readable offline fallback.
 */
const VERSION = 'v1';
const SHELL_CACHE = `pms-shell-${VERSION}`;
const RUNTIME_CACHE = `pms-runtime-${VERSION}`;

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', event => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      await Promise.allSettled(
        SHELL_ASSETS.map(url => cache.add(new Request(url, { cache: 'reload' })))
      );
      await self.skipWaiting();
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
    throw new Error('Offline and no cached app shell.');
  }
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(RUNTIME_CACHE);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then(response => {
      if (isCacheable(response)) {
        void cache.put(request, response.clone());
      }
      return response;
    })
    .catch(() => cached);
  return cached || network;
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Server data is authoritative — always go to the network.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket')) return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }

  // Only immutable build output is cached. Everything else (Vite dev modules,
  // SW itself, websockets, downloads) passes straight through to the network.
  const cacheablePath =
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/fonts/') ||
    url.pathname.startsWith('/icons/');
  if (!cacheablePath) return;

  event.respondWith(staleWhileRevalidate(request));
});
