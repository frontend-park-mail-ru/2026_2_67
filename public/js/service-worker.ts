/// <reference lib="webworker" />

declare const OFFLINE_ASSETS: string[];
declare const OFFLINE_VERSION: string;

const worker = globalThis as unknown as ServiceWorkerGlobalScope;
const cachePrefix = 'vibemarket-static-';
const cacheName = `${cachePrefix}${OFFLINE_VERSION}`;
const assets = new Set(OFFLINE_ASSETS);
const publicCacheName = `${cacheName}-public`;
const routes = new Set(['/', '/login', '/signup', '/profile', '/cart', '/checkout', '/orders', '/promocodes', '/recommendations']);

worker.addEventListener('install', (event: ExtendableEvent) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(OFFLINE_ASSETS))
    .then(() => worker.skipWaiting()));
});

worker.addEventListener('activate', (event: ExtendableEvent) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((key) => key.startsWith(cachePrefix) && key !== cacheName && key !== publicCacheName)
      .map((key) => caches.delete(key)),
  )).then(() => worker.clients.claim()));
});

worker.addEventListener('fetch', (event: FetchEvent) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== worker.location.origin) return;
  if (!request.headers.has('Authorization') && /^\/api\/v1\/(?:products(?:\/[1-9]\d*)?|categories\/?)$/.test(url.pathname)) {
    event.respondWith(caches.open(publicCacheName).then(async (cache) => {
      // Cache only anonymous public representations, never account-specific responses.
      const publicRequest = new Request(url.href, { credentials: 'omit', cache: 'no-store' });
      try {
        const response = await fetch(publicRequest);
        if (response.ok && response.headers.get('Content-Type')?.includes('application/json')) {
          await cache.put(url.href, response.clone());
          const keys = await cache.keys();
          for (const key of keys.slice(0, Math.max(0, keys.length - 100))) await cache.delete(key);
        }
        return response;
      } catch {
        const clients = await worker.clients.matchAll();
        clients.forEach((client) => client.postMessage({ offline: true }));
        return (await cache.match(url.href)) ?? new Response(JSON.stringify({ error: '???????? ?????????? ??????' }), {
          status: 503, headers: { 'Content-Type': 'application/json' },
        });
      }
    }));
    return;
  }
  if (url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate' && (routes.has(url.pathname) || /^\/products\/[1-9]\d*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)?$/.test(url.pathname))) {
    event.respondWith(fetch(request).catch(async () => {
      const cached = await (await caches.open(cacheName)).match('/index.html');
      return cached ?? Response.error();
    }));
  } else if (!url.search && assets.has(url.pathname)) {
    event.respondWith(caches.open(cacheName).then(async (cache) => {
      try {
        const response = await fetch(request);
        if (response.ok) await cache.put(request, response.clone());
        return response;
      } catch {
        return (await cache.match(request)) ?? Response.error();
      }
    }));
  }
});
