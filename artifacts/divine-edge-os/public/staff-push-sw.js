/* Staff office web push. Payloads carry the alert title and a same-origin path. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

function safeOfficeUrl(raw) {
  try {
    const url = new URL(raw || '/', self.location.origin);
    if (url.origin !== self.location.origin) return null;
    if (url.pathname.startsWith('/portal')) return null;
    return url.href;
  } catch (e) {
    return null;
  }
}

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = {}; }
  const title = typeof data.title === 'string' && data.title ? data.title : 'Divine Edge OS';
  const body = typeof data.body === 'string' ? data.body : 'You have a staff alert.';
  const url = safeOfficeUrl(typeof data.url === 'string' ? data.url : '') || new URL('/', self.location.origin).href;
  event.waitUntil(self.registration.showNotification(title, { body, data: { url } }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = safeOfficeUrl(event.notification.data && event.notification.data.url);
  if (!target) return;
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if ('focus' in c) {
        await c.focus();
        if ('navigate' in c) return c.navigate(target);
        return c;
      }
    }
    return self.clients.openWindow(target);
  })());
});
