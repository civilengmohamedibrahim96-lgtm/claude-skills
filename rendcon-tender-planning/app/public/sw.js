self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { body: e.data ? e.data.text() : '' }; }
  // Calls ("come to my desk") stay on screen until clicked and buzz where the device can.
  const isCall = typeof d.tag === 'string' && d.tag.startsWith('call-');
  const isMsg = typeof d.tag === 'string' && d.tag.startsWith('msg-');
  e.waitUntil(self.registration.showNotification(d.title || 'Redcon reminder', {
    body: d.body || '', tag: d.tag || undefined, icon: '/redcon-logo.svg', data: { url: d.url || '/' },
    ...(isCall ? { requireInteraction: true, renotify: true, vibrate: [300, 150, 300, 150, 600] } : {}),
    // chat: a newer message in the same conversation replaces the older notification, and still pings
    ...(isMsg ? { renotify: true, vibrate: [120, 80, 120] } : {}),
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) { if ('focus' in c) { c.navigate(url); return c.focus(); } }
    return self.clients.openWindow(url);
  }));
});
