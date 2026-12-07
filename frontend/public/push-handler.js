/* TeleFluxo Web Push: importado pelo SW Samsung (Workbox) e pelo SW TIM.
   Nunca faz cache de tokens, respostas de API ou dados comerciais. */
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = {}; }
  const isTim = self.registration.scope.replace(/\/$/, '').endsWith('/tim');
  const defaultUrl = isTim ? '/tim' : '/';
  const destination = typeof data.url === 'string' && data.url.startsWith('/') &&
    !data.url.startsWith('//') && !data.url.includes('\\') ? data.url : defaultUrl;
  // Um worker Samsung nunca pode abrir a área TIM e vice-versa por payload inesperado.
  const safeUrl = isTim ? (destination.startsWith('/tim') ? destination : '/tim')
    : (destination.startsWith('/tim') ? '/' : destination);
  const title = typeof data.title === 'string' ? data.title.slice(0, 90) : 'TeleFluxo';
  const options = {
    body: typeof data.body === 'string' ? data.body.slice(0, 260) : 'Você recebeu uma notificação.',
    icon: isTim ? '/tim/icon-192.png' : '/logo2.png',
    badge: isTim ? '/tim/icon-192.png' : '/logo2.png',
    tag: typeof data.tag === 'string' ? data.tag.slice(0, 100) : 'telefluxo-notification',
    data: { url: safeUrl },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const isTim = self.registration.scope.replace(/\/$/, '').endsWith('/tim');
  const fallback = isTim ? '/tim' : '/';
  const raw = event.notification.data && event.notification.data.url;
  const path = typeof raw === 'string' && raw.startsWith('/') && !raw.startsWith('//') && !raw.includes('\\') ? raw : fallback;
  const safePath = isTim ? (path.startsWith('/tim') ? path : '/tim') : (path.startsWith('/tim') ? '/' : path);
  const url = new URL(safePath, self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if (client.url.split('?')[0] === url.split('?')[0]) {
        // A URL do fechamento contém a data: a janela aberta precisa navegar.
        if (client.url !== url) {
          try {
            if (typeof client.navigate === 'function') {
              const moved = await client.navigate(url);
              if (moved) { await moved.focus(); return; }
            }
          } catch (_) { /* Abriremos uma nova janela abaixo. */ }
          await self.clients.openWindow(url);
          return;
        }
        await client.focus();
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});
