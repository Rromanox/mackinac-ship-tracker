// Mackinac Bridge Ship Tracker · (c) 2026 Kevin Salazar Fernandes. All rights reserved.
// Shows the ship alerts a visitor asked for (alerts.js on the server sends them). It keeps no pages: the site always loads fresh.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => {
  let m = {}; try { m = e.data.json(); } catch (x) { /* shown with the words below */ }
  e.waitUntil(self.registration.showNotification(m.title || 'A ship is coming to the Mackinac Bridge', { body: m.body || 'Tap to see her.', tag: m.tag || 'ship', renotify: true, icon: '/brand/icon-192.png', badge: '/brand/badge.png', data: { url: m.url || '/upcoming' } }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close(); const url = new URL(e.notification.data && e.notification.data.url || '/', self.location.origin);
  if (url.origin !== self.location.origin) return;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(l => { const c = l.find(w => new URL(w.url).pathname === url.pathname); return c ? c.focus().then(w => w.navigate ? w.navigate(url.href) : w) : self.clients.openWindow(url.href); }).catch(() => self.clients.openWindow(url.href)));
});
// The browser changed this visitor's address: carry the choices over
self.addEventListener('pushsubscriptionchange', e => {
  const old = e.oldSubscription && e.oldSubscription.endpoint;
  e.waitUntil((async () => {
    const { key } = await (await fetch('/api/alerts/key')).json(), sub = e.newSubscription || await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const kept = await (await caches.open('alerts')).match('/choices'), c = kept ? await kept.json() : {};
    await fetch('/api/alerts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...c, sub: sub.toJSON(), old, quietly: true }) });
  })().catch(() => {}));
});
