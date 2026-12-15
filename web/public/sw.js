// Red primero; si no hay, la última copia. Así se consulta el catálogo sin conexión
// (en una librería, por ejemplo). Los cambios siempre necesitan el servidor.
const CACHE = 'tsundoku-1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') && url.pathname !== '/api/catalogo' && !/^\/api\/portadas\/[0-9a-f]{24}\./.test(url.pathname)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const r = await fetch(e.request);
      if (r.ok) e.waitUntil(cache.put(e.request, r.clone()));
      return r;
    } catch (error) {
      const guardada = await cache.match(e.request);
      if (!guardada) throw error;
      const cabeceras = new Headers(guardada.headers);
      cabeceras.set('X-Sin-Conexion', '1');
      return new Response(guardada.body, { status: guardada.status, headers: cabeceras });
    }
  })());
});
