// Csak az értesítésekhez kell; szándékosan nem gyorsítótáraz, hogy mindig a friss oldal töltődjön be.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('push', event => {
  let data = {};
  try { data = event.data.json(); } catch { /* üres vagy hibás üzenet */ }
  event.waitUntil(self.registration.showNotification(data.title || 'Karácsonyi húzás', {
    body: data.body || '',
    tag: data.tag || 'kari',
    renotify: true,
    icon: 'icon-192.png'
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const page = open.find(c => c.url.startsWith(self.registration.scope));
    if (page) return page.focus();
    return self.clients.openWindow(self.registration.scope);
  })());
});
