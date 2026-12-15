// La aplicación se sirve desde la caché si no hay red: el catálogo vive en IndexedDB y los
// cambios se sincronizan solos (docs/diseno-sync.md). Aquí solo se guardan la propia
// aplicación y las portadas, que tienen nombre por hash y no cambian.
const CACHE = 'tsundoku-3';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const vieja of (await caches.keys()).filter((k) => k !== CACHE)) await caches.delete(vieja);
  await self.clients.claim();
})()));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const portada = /^\/api\/portadas\/[0-9a-f]{24}\./.test(url.pathname);
  if (url.pathname.startsWith('/api/') && !portada) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // Lo que no cambia nunca, primero de la caché.
    if (portada || url.pathname.startsWith('/assets/')) {
      const guardada = await cache.match(e.request);
      if (guardada) return guardada;
    }
    // Cualquier ruta de la aplicación abre la página principal guardada.
    const deCache = async () => await cache.match(e.request) ?? (e.request.mode === 'navigate' ? await cache.match('/') : undefined);
    try {
      const r = await fetch(e.request);
      if (r.ok) e.waitUntil(cache.put(e.request, r.clone()));
      // Un proxy delante (tailscale serve) responde 502 si Tsundoku está parado: es como no tener conexión.
      if (r.status >= 500) return (await deCache()) ?? r;
      return r;
    } catch (error) {
      const guardada = await deCache();
      if (!guardada) throw error;
      return guardada;
    }
  })());
});
