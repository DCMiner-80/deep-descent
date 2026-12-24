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
// The app shell files are network-first: a deploy must reach returning users on the first load.
const SHELL_FILES = new Set([new URL('./app.js', self.location.href).pathname, new URL('./app.css', self.location.href).pathname]);
const PRECACHE_PATHS = new Set(PRECACHE.map((url) => new URL(url, self.location.href).pathname));
// Font files are content-hashed under ./assets/, so they are safe to cache for the build lifetime.
const ASSET_PREFIX = new URL('./assets/', self.location.href).pathname;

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
    const cache = await caches.open(CACHE);
    for (const req of await cache.keys()) {
      let pathname = '';
      try { pathname = new URL(req.url).pathname; } catch { /* drop unreadable entries */ }
      if (!PRECACHE_PATHS.has(pathname) && !pathname.startsWith(ASSET_PREFIX)) await cache.delete(req);
    }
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

async function handleShellFile(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetchWithTimeout(request, NAV_TIMEOUT_MS);
    if (response && response.ok) { await cache.put(request, response.clone()); return response; }
    if (response && response.status < 500) return response;
    const cached = await cache.match(request, { ignoreSearch: false });
    return cached || response;
  } catch {
    const cached = await cache.match(request, { ignoreSearch: false });
    return cached || new Response('', { status: 504 });
  }
}

async function handleStatic(request, url) {
  if (SHELL_FILES.has(url.pathname)) return handleShellFile(request);
  const cacheable = PRECACHE_PATHS.has(url.pathname) || url.pathname.startsWith(ASSET_PREFIX);
  if (!cacheable) return fetch(request);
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
  event.respondWith(handleStatic(request, url).catch(() => new Response('', { status: 504 })));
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
    const same = all.filter((client) => {
      try { return new URL(client.url).origin === self.location.origin; } catch { return false; }
    });
    const exact = same.find((client) => { try { return new URL(client.url).href === target; } catch { return false; } });
    if (exact && 'focus' in exact) { await exact.focus(); return; }
    const first = same.find((client) => 'focus' in client);
    if (first && 'navigate' in first) {
      try {
        const nav = await first.navigate(target);
        if (nav && 'focus' in nav) { await nav.focus(); return; }
      } catch { /* open a fresh window below */ }
    }
    if (self.clients.openWindow) await self.clients.openWindow(target);
  })());
});
