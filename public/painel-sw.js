/* Service worker do painel: recebe os avisos (push), mostra a notificação e põe o número no ícone do app. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  const opt = { body: d.body || '', icon: '/icone-192.png', badge: '/icone-selo.png', data: { url: d.url || '/painel' } };
  if (d.tag) { opt.tag = d.tag; opt.renotify = true; } // renotify sem tag dá erro, e o iPhone corta os avisos de quem não mostra notificação
  const jobs = [self.registration.showNotification(d.title || 'NOVARE', opt).catch(() => self.registration.showNotification('NOVARE', { body: d.body || '' }))];
  if ('setAppBadge' in self.navigator && typeof d.badge === 'number')
    jobs.push((d.badge > 0 ? self.navigator.setAppBadge(d.badge) : self.navigator.clearAppBadge()).catch(() => {}));
  e.waitUntil(Promise.all(jobs));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/painel', self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(ws => {
    const w = ws.find(x => new URL(x.url).pathname.startsWith('/painel'));
    if (w) return w.focus().then(f => (f || w).navigate ? (f || w).navigate(url) : null).catch(() => self.clients.openWindow(url));
    return self.clients.openWindow(url);
  }));
});
