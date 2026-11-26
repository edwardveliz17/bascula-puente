/* ============================================================
   sw.js — Service Worker para PesoTronic C.A
   - Cacheo del shell (HTML, CSS, JS, fuentes, CDN)
   - Estrategias: Cache First (estáticos), Network First (Firestore)
   - Background Sync + Periodic Sync para cola de tickets offline
   ============================================================ */

   const VERSION = 'v3.0.0';
   const CACHE_SHELL = `pesotronic-shell-${VERSION}`;
   const CACHE_RUNTIME = `pesotronic-runtime-${VERSION}`;
   const CACHE_FIREBASE = `pesotronic-firebase-${VERSION}`;
   
   // Assets del shell que deben precachearse al instalar
   // ⚠️ IMPORTANTE: ajusta las rutas ./js/... según tu estructura real.
   // Por ahora dejo solo las que existen (index.html + CDNs).
   const SHELL_ASSETS = [
     './',
     './index.html',
     './offline.html',
     './manifest.json',
     'https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800&family=JetBrains+Mono:wght@600;700&display=swap',
     'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css'
   ];
   
   // URLs que NUNCA deben cachearse (auth, tokens, etc.)
   const NEVER_CACHE = [
     '/__/auth/',
     'firebaseapp.com/__/',
     'identitytoolkit.googleapis.com',
     'securetoken.googleapis.com'
   ];
   
   // ============================================================
   // INSTALL — Precachear el shell
   // ============================================================
   self.addEventListener('install', (event) => {
     event.waitUntil(
       (async () => {
         const cache = await caches.open(CACHE_SHELL);
         await Promise.allSettled(
           SHELL_ASSETS.map(async (url) => {
             try {
               const req = new Request(url, { cache: 'reload' });
               const res = await fetch(req);
               if (res.ok) await cache.put(url, res);
             } catch (err) {
               console.warn('[SW] No se pudo precachear:', url, err.message);
             }
           })
         );
         await self.skipWaiting();
       })()
     );
   });
   
   // ============================================================
   // ACTIVATE — Limpiar cachés viejas
   // ============================================================
   self.addEventListener('activate', (event) => {
     event.waitUntil(
       (async () => {
         const keys = await caches.keys();
         const validas = [CACHE_SHELL, CACHE_RUNTIME, CACHE_FIREBASE];
         await Promise.all(
           keys.filter((k) => !validas.includes(k)).map((k) => caches.delete(k))
         );
         await self.clients.claim();
   
         // Registrar sincronización periódica (si el navegador la soporta)
         if ('periodicSync' in self.registration) {
           try {
             await self.registration.periodicSync.register('sync-tickets-offline', {
               minInterval: 5 * 60 * 1000 // 5 minutos
             });
           } catch (err) {
             console.warn('[SW] Periodic Sync no disponible:', err.message);
           }
         }
   
         console.log('[SW] Activado y listo:', VERSION);
       })()
     );
   });
   
   // ============================================================
   // FETCH — Enrutador de estrategias
   // ============================================================
   self.addEventListener('fetch', (event) => {
     const { request } = event;
     const url = new URL(request.url);
   
     // Ignorar métodos no-GET y URLs excluidas
     if (request.method !== 'GET') return;
     if (NEVER_CACHE.some((p) => request.url.includes(p))) return;
   
     // Firestore / Firebase → Network First
     if (
       url.hostname.includes('firestore.googleapis.com') ||
       url.hostname.includes('firebase') ||
       url.hostname.includes('googleapis.com')
     ) {
       event.respondWith(networkFirst(request, CACHE_FIREBASE));
       return;
     }
   
     // Navegación HTML → Network First con fallback a offline.html
     if (request.mode === 'navigate') {
       event.respondWith(navegacionConFallback(request));
       return;
     }
   
     // Estáticos (CSS, JS, fuentes, imágenes) → Cache First
     if (
       request.destination === 'style' ||
       request.destination === 'script' ||
       request.destination === 'font' ||
       request.destination === 'image'
     ) {
       event.respondWith(cacheFirst(request, CACHE_SHELL));
       return;
     }
   
     // Resto → Stale While Revalidate
     event.respondWith(staleWhileRevalidate(request, CACHE_RUNTIME));
   });
   
   // ============================================================
   // ESTRATEGIAS DE CACHE
   // ============================================================
   
   async function cacheFirst(request, cacheName) {
     const cache = await caches.open(cacheName);
     const cached = await cache.match(request);
     if (cached) return cached;
     try {
       const response = await fetch(request);
       if (response.ok) cache.put(request, response.clone());
       return response;
     } catch (err) {
       return new Response('Recurso no disponible offline', {
         status: 503,
         statusText: 'Offline'
       });
     }
   }
   
   async function networkFirst(request, cacheName) {
     const cache = await caches.open(cacheName);
     try {
       const response = await fetch(request);
       if (response.ok && response.type !== 'opaque') {
         cache.put(request, response.clone());
       }
       return response;
     } catch (err) {
       const cached = await cache.match(request);
       if (cached) return cached;
       return new Response(
         JSON.stringify({ error: 'Sin conexión', offline: true }),
         { status: 503, headers: { 'Content-Type': 'application/json' } }
       );
     }
   }
   
   async function staleWhileRevalidate(request, cacheName) {
     const cache = await caches.open(cacheName);
     const cached = await cache.match(request);
     const fetchPromise = fetch(request)
       .then((response) => {
         if (response.ok) cache.put(request, response.clone());
         return response;
       })
       .catch(() => cached);
     return cached || fetchPromise;
   }
   
   async function navegacionConFallback(request) {
     try {
       const response = await fetch(request);
       const cache = await caches.open(CACHE_SHELL);
       cache.put(request, response.clone());
       return response;
     } catch (err) {
       const cached = await caches.match(request);
       if (cached) return cached;
       const shell = await caches.match('./index.html');
       if (shell) return shell;
       const offline = await caches.match('./offline.html');
       if (offline) return offline;
       return new Response('<h1>Sin conexión</h1>', {
         headers: { 'Content-Type': 'text/html; charset=utf-8' }
       });
     }
   }
   
   // ============================================================
   // BACKGROUND SYNC — Cola de tickets offline
   // ============================================================
   
   self.addEventListener('sync', (event) => {
     if (event.tag === 'sync-tickets-offline') {
       event.waitUntil(sincronizarTicketsOffline());
     }
   });
   
   self.addEventListener('periodicsync', (event) => {
     if (event.tag === 'sync-tickets-offline') {
       event.waitUntil(sincronizarTicketsOffline());
     }
   });
   
   /**
    * Notifica a todos los clientes abiertos que deben sincronizar.
    * La sincronización REAL la hace el cliente (main.js) porque tiene
    * acceso a Firebase Auth + Firestore SDK.
    */
   async function notificarClientes(tipo, payload) {
     const clients = await self.clients.matchAll({ includeUncontrolled: true });
     clients.forEach((client) => {
       client.postMessage({ tipo, payload, timestamp: Date.now() });
     });
   }
   
   async function sincronizarTicketsOffline() {
     await notificarClientes('SYNC_START', {});
   }