/* Guarda o app no celular para abrir sem sinal. Com internet, busca sempre a versão nova primeiro. */
const CACHE = 'campo-v2';
const FB = 'https://www.gstatic.com/firebasejs/10.14.1/';
const ARQUIVOS = ['./', 'campo.css', 'campo.js', 'config.js', 'manifest.webmanifest', 'icone-192.png',
  FB + 'firebase-app-compat.js', FB + 'firebase-auth-compat.js', FB + 'firebase-firestore-compat.js'];
const URLS = new Set(ARQUIVOS.map(a => new URL(a, self.location).href));

self.addEventListener('install', e => e.waitUntil((async () => {
  const c = await caches.open(CACHE);
  await Promise.all(ARQUIVOS.map(async a => {
    const r = new Request(a, a.startsWith('http') ? { mode: 'no-cors' } : { cache: 'reload' });
    await c.put(a, await fetch(r));
  }));
  await self.skipWaiting();
})()));
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('campo-') && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  const url = e.request.url.split(/[?#]/)[0];
  if (e.request.method !== 'GET' || !URLS.has(url)) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE), guardado = await c.match(url);
    if (url.startsWith(FB) && guardado) return guardado; // versão fixa: não muda
    const rede = fetch(e.request).then(r => { if (r.ok) c.put(url, r.clone()); return r; });
    if (!guardado) return rede;
    const espera = new Promise(ok => setTimeout(() => ok(guardado), 3000)); // sinal fraco: abre o guardado
    return Promise.race([rede.catch(() => guardado), espera]);
  })());
});
