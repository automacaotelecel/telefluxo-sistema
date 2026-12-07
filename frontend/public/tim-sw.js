importScripts('/push-handler.js');
/* PWA TIM: somente shell estático dentro de /tim/. Não armazena login, API ou dados. */
const SHELL_CACHE = 'telefluxo-tim-shell-v1';
const SHELL_URL = '/tim';
const APP_FILES = [SHELL_URL, '/tim/manifest.webmanifest', '/tim/icon-192.png', '/tim/icon-512.png'];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(SHELL_CACHE).then(cache => cache.addAll(APP_FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(Promise.all([
    caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('telefluxo-tim-') && key !== SHELL_CACHE).map(key => caches.delete(key)))),
    self.clients.claim(),
  ]));
});
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  // Os fetch events já pertencem ao cliente sob escopo /tim. Armazenar apenas
  // arquivos versionados do build; nunca cachear /api, dados ou credenciais.
  if (url.pathname.startsWith('/assets/') &&
      ['script', 'style', 'font', 'image'].includes(event.request.destination)) {
    event.respondWith(caches.open(SHELL_CACHE).then(async cache => {
      const found = await cache.match(event.request);
      if (found) return found;
      const response = await fetch(event.request);
      if (response.ok) event.waitUntil(cache.put(event.request, response.clone()));
      return response;
    }));
    return;
  }
  if (event.request.mode !== 'navigate' || !url.pathname.startsWith('/tim')) return;
  event.respondWith(fetch(event.request).then(response => {
    if (response.ok) {
      const copy = response.clone();
      event.waitUntil(caches.open(SHELL_CACHE).then(cache => cache.put(SHELL_URL, copy)));
    }
    return response;
  }).catch(async () => (await caches.match(SHELL_URL)) || Response.error()));
});
