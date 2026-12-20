// Service worker da UltraView: só notificações push (pedido, entrega,
// chat e comunicado) com o site fechado. Sem cache de páginas, para a
// loja nunca abrir uma versão velha.
self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = {}; }
  const title = String(data.title || 'UltraView').slice(0, 120);
  const options = {
    body: String(data.body || 'Você tem uma novidade na UltraView.').slice(0, 300),
    icon: '/assets/img/icon.svg',
    badge: '/assets/img/icon.svg',
    tag: String(data.tag || 'ultraview'),
    renotify: true,
    data: { url: typeof data.url === 'string' ? data.url : '/' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // Só caminho interno da loja; qualquer outra coisa volta para a home.
  const raw = event.notification.data && event.notification.data.url;
  const path = typeof raw === 'string' && raw.startsWith('/') && !raw.startsWith('//')
    ? raw
    : '/';
  const target = new URL(path, self.location.origin).toString();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (new URL(client.url).origin === self.location.origin && 'focus' in client) {
          if ('navigate' in client) client.navigate(target);
          return client.focus();
        }
      }
      return self.clients.openWindow(target);
    })
  );
});
