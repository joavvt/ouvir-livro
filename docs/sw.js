// Deixa o app abrir sem internet. Só guarda arquivos do próprio site, nunca fotos, textos ou áudios.
const CACHE = 'ouvir-livro-app-4';
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c => c.addAll(['./', './style.css', './app.js', './lib.js', './voice-worker.js', './manifest.webmanifest', './icon-192.png']))); });
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith('ouvir-livro-') && !x.startsWith('ouvir-livro-voz-') && x !== CACHE).map(x => caches.delete(x)))).then(() => clients.claim())));
// Estes cabeçalhos liberam o uso de vários núcleos na narração. O GitHub Pages não deixa configurá-los.
const isolate = r => {
  if (!r || !r.status || r.redirected) return r;
  const h = new Headers(r.headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin'); h.set('Cross-Origin-Embedder-Policy', 'require-corp'); h.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
};
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin || e.request.headers.has('range')) return;
  if (/\/(voz|amostras)\//.test(e.request.url)) return;                         // a voz tem o próprio cache
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy))); }
    return isolate(r);
  }).catch(async () => isolate(await caches.match(e.request)) || Response.error()));
});
