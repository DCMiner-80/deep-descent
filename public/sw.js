// Deep Descent service worker: caches the app shell so offline solo works with no connection.
// Classic script (no imports). The build replaces __DD_BUILD__ with a content hash.
const CACHE = 'dd-__DD_BUILD__';
const PRECACHE = [
  './',
  './index.html',
  './app.js',
  './app.css',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];
const NAV_TIMEOUT_MS = 4500;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // cache: 'reload' bypasses the HTTP cache so a new build never precaches old files.
    await cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith('dd-') && key !== CACHE).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

function isBypassed(pathname) {
  return pathname.startsWith('/api/') || pathname.startsWith('/auth/') || pathname.startsWith('/admin/') || pathname.startsWith('/s/');
}

async function fetchWithTimeout(request, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(request, { cache: 'no-store', signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function handleNavigate(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetchWithTimeout(request, NAV_TIMEOUT_MS);
    if (response && response.ok) { await cache.put('./index.html', response.clone()); return response; }
    // A broken origin (for example HTTP 502) still gets the cached shell when we have one.
    if (response && response.status >= 500) {
      const cached = (await cache.match('./index.html')) || (await cache.match('./'));
      if (cached) return cached;
    }
    return response;
  } catch {
    const cached = (await cache.match('./index.html')) || (await cache.match('./'));
    if (cached) return cached;
    return new Response('Deep Descent is offline and the app shell is not cached yet. Reconnect once to install it.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

async function handleStatic(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request, { ignoreSearch: false });
  if (cached) return cached;
  const response = await fetch(request);
  if (response && response.ok && response.type === 'basic') {
    await cache.put(request, response.clone());
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  let url;
  try { url = new URL(request.url); } catch { return; }
  if (url.origin !== self.location.origin) return;
  if (isBypassed(url.pathname)) return;
  if (request.headers.get('upgrade') || request.headers.get('range')) return;
  if (request.mode === 'navigate') {
    event.respondWith(handleNavigate(request));
    return;
  }
  event.respondWith(handleStatic(request).catch(() => new Response('', { status: 504 })));
});

// Web Push: the Worker sends JSON { title, body, url, tag }.
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    try { data = { body: event.data ? event.data.text() : '' }; } catch { data = {}; }
  }
  const title = (data && data.title) || 'Deep Descent';
  const options = {
    body: (data && data.body) || '',
    tag: (data && data.tag) || undefined,
    data: { url: (data && data.url) || '/' },
    icon: new URL('./icons/icon-192.png', self.registration.scope).href,
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  let target = '/';
  try { target = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin).href; } catch { /* use root */ }
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of all) {
      try {
        const u = new URL(client.url);
        if (u.origin === self.location.origin && 'focus' in client) { await client.focus(); return; }
      } catch { /* try next window */ }
    }
    if (self.clients.openWindow) await self.clients.openWindow(target);
  })());
});
