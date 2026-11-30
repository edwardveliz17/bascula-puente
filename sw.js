/* PesoTronic - modo sin conexión.
   - La página: primero internet (siempre la última versión); si no hay internet o tarda, la copia guardada.
   - Librerías externas (Firebase, iconos, fuentes, Excel): se guardan la primera vez y luego salen del equipo.
   - Los datos de Firebase (Firestore/Auth) NO pasan por aquí: tienen su propia copia local. */
const VERSION = 'pesotronic-v2';
const CACHE_APP = VERSION + '-app';
const CACHE_LIBS = VERSION + '-libs';
const HOSTS_LIBS = ['www.gstatic.com', 'cdnjs.cloudflare.com', 'cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];
const PRECARGA_LIBS = [
  'https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js',
  'https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js',
  'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js',
  'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css',
  'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js',
  'https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800&family=JetBrains+Mono:wght@600;700&display=swap'
];
const PRECARGA_APP = ['./', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const app = await caches.open(CACHE_APP);
    await Promise.all(PRECARGA_APP.map(u => app.add(u).catch(() => {})));
    const libs = await caches.open(CACHE_LIBS);
    await Promise.all(PRECARGA_LIBS.map(u => fetch(u, { mode: 'cors' }).then(r => (r && r.ok) ? libs.put(u, r) : null).catch(() => {})));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const claves = await caches.keys();
    await Promise.all(claves.filter(k => k.startsWith('pesotronic-') && k !== CACHE_APP && k !== CACHE_LIBS).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

function conLimite(promesa, ms) {
  return new Promise((ok, mal) => { const t = setTimeout(() => mal(new Error('tiempo')), ms); promesa.then(r => { clearTimeout(t); ok(r); }, e => { clearTimeout(t); mal(e); }); });
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // 1) La página y archivos propios: internet primero (máx. 4 s), si no, la copia guardada.
  if (url.origin === self.location.origin) {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE_APP);
      try {
        const r = await conLimite(fetch(req), req.mode === 'navigate' ? 4000 : 6000);
        if (r && r.ok) cache.put(req.mode === 'navigate' ? './' : req, r.clone()).catch(() => {});
        return r;
      } catch (err) {
        const guardado = await cache.match(req, { ignoreSearch: true }) || (req.mode === 'navigate' ? await cache.match('./') : null);
        if (guardado) return guardado;
        throw err;
      }
    })());
    return;
  }

  // 2) Librerías externas: la copia guardada primero; si no existe, se baja y se guarda.
  if (HOSTS_LIBS.includes(url.hostname)) {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE_LIBS);
      let guardado = await cache.match(req);
      // Una copia 'opaca' no sirve para los import de módulos (piden CORS): se ignora y se baja de nuevo.
      if (guardado && guardado.type === 'opaque' && req.mode === 'cors') { await cache.delete(req); guardado = null; }
      if (guardado) return guardado;
      try {
        const r = await fetch(req);
        if (r && r.ok && r.type !== 'opaque') cache.put(req, r.clone()).catch(() => {});
        return r;
      } catch (err) {
        throw err;
      }
    })());
  }
  // Todo lo demás (Firestore, Auth, etc.) sigue su camino normal.
});
