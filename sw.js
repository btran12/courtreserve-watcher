/* CourtReserve Watcher — service worker
 *
 * Strategy
 *   Same-origin files : network-first (always fresh when online), cache fallback when offline.
 *   Cross-origin      : not intercepted (the CDN state.json must never be served from cache).
 *
 * The previous version served the app shell cache-first from a cache named "crw-v1" that was
 * never bumped, so a browser that had loaded the page once kept the same index.html/app.js/
 * style.css forever. Network-first removes that failure mode: a deploy is picked up on the
 * next load. Bump VERSION only if the PRECACHE list itself changes.
 */
const VERSION = 6;
const CACHE = `crw-v${VERSION}`;
const OFFLINE_SHELL = 'index.html';
const PRECACHE = ['index.html', 'activity.html', 'members.html', 'barcode.html', 'app.js', 'activity.js', 'members.js', 'barcode.js', 'haptic.js', 'style.css', 'icon.png', 'manifest.json'];

// Live data: never intercepted, so app.js's `cache: 'no-store'` does its job.
const NEVER_CACHE = [/\/courtreserve-watcher\/state\.json$/i];

const NETWORK_TIMEOUT_MS = 4000;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Individual puts rather than addAll(), so one missing file cannot abort the whole install.
    // Relative URLs resolve against the service worker's own location.
    await Promise.all(PRECACHE.map(async (url) => {
      try {
        const res = await fetch(new URL(url, self.location.href).href, { cache: 'reload' });
        if (res && res.ok) await cache.put(url, res);
      } catch (_) {
        /* offline or 404: precache what we can */
      }
    }));
    await self.skipWaiting(); // don't wait for every old tab to close
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys.filter((k) => k.startsWith('crw-') && k !== CACHE).map((k) => caches.delete(k))
    );
    await self.clients.claim(); // take control of already-open pages
  })());
});

async function fetchWithTimeout(request, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NETWORK_TIMEOUT_MS);
  try {
    return await fetch(request, { signal: controller.signal, ...options });
  } finally {
    clearTimeout(timer);
  }
}

async function respond(request) {
  const cache = await caches.open(CACHE);

  try {
    // Page loads bypass the HTTP cache: GitHub Pages serves HTML with max-age=600, which
    // would otherwise hide a deploy for up to ten minutes. The SW cache below still keeps
    // the offline copy.
    const options = request.mode === 'navigate' ? { cache: 'no-store' } : undefined;
    const response = await fetchWithTimeout(request, options);
    if (response && response.ok) {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch (_) {
    // Network failed (offline, timeout, 5xx) — fall back to the last good copy.
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;

    if (request.mode === 'navigate') {
      const shell = await cache.match(OFFLINE_SHELL, { ignoreSearch: true });
      if (shell) return shell;
    }

    return new Response('Offline, and this file is not cached.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch (_) {
    return;
  }

  // Let the browser handle the CDN data endpoint, Google Fonts, etc. directly.
  if (url.origin !== self.location.origin) return;
  if (NEVER_CACHE.some((re) => re.test(url.pathname))) return;

  event.respondWith(respond(request));
});

// Tapping a watch-change notification focuses the app (or opens it) on that event's day.
self.addEventListener('notificationclick', (event) => {
  const notification = event.notification;
  notification.close();

  const targetUrl = (notification.data && notification.data.url) || self.registration.scope;

  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const appWindows = windows.filter((client) => client.url.startsWith(self.registration.scope));
    // Prefer the window the user is already looking at.
    const existing = appWindows.find((client) => client.focused) || appWindows[0];

    if (existing) {
      await existing.focus();
      if ('navigate' in existing && existing.url !== targetUrl) {
        try { await existing.navigate(targetUrl); } catch (_) { /* keep the focused tab */ }
      }
      return;
    }

    if (self.clients.openWindow) {
      await self.clients.openWindow(targetUrl);
    }
  })());
});
