// Opens the app with no network, and shows wicket alerts. The score itself is kept by the page, in IndexedDB.
const CACHE = 'app';

/** Keeps the page and exactly the files it uses, so one version is never mixed with another. */
async function keep(page) {
  const cache = await caches.open(CACHE);
  const files = [...(await page.clone().text()).matchAll(/(?:src|href)="(\/[^"]+)"/g)].map(([, path]) => path);
  const have = new Set((await cache.keys()).map(({ url }) => new URL(url).pathname));
  await cache.addAll(files.filter((path) => !have.has(path)));
  await cache.put('/', page);
  for (const path of have) if (path !== '/' && !files.includes(path)) await cache.delete(path);
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(fetch('/', { cache: 'no-cache' }).then(keep));
});
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  if (request.method !== 'GET' || origin !== self.location.origin || pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    const page = fetch(request);
    if (pathname === '/') event.waitUntil(page.then((res) => res.ok && keep(res.clone())).catch(() => {}));
    // A server that is restarting answers with its host's error page: the kept app is better.
    event.respondWith(page.then(async (res) => (res.status >= 500 && (await caches.match('/'))) || res, () => caches.match('/')));
  } else event.respondWith(caches.match(request).then((kept) => kept ?? fetch(request)));
});

self.addEventListener('push', (event) => {
  const { title, body, tag } = event.data.json();
  event.waitUntil(self.registration.showNotification(title, { body, tag, icon: '/icon-192.png' }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window' }).then(([open]) => (open ? open.focus() : self.clients.openWindow('/'))),
  );
});
