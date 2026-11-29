const scope = new URL(self.registration.scope);
const prefix = 'ogohuk-pwa:' + scope.pathname + ':';
const cacheName = prefix + 'v3';
const shell = ['./index.html','./workshop.js','./cloud.js','./app.js','./pwa.css',
  './manifest.webmanifest','./icon-192.png','./icon-512.png','./icon-maskable.png'];
const assets = new Set(shell.map(path=>new URL(path,scope).href));
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache =>
    cache.addAll(shell.map(path=>new Request(new URL(path,scope),{cache:'reload'})))));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys=>Promise.all(keys
    .filter(key=>key.startsWith(prefix) && key!==cacheName).map(key=>caches.delete(key))))
    .then(()=>self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const {request} = event;
  if (request.method!=='GET') return;
  const url = new URL(request.url);
  if (url.origin!==scope.origin) return;
  const isHome = request.mode==='navigate' &&
    [scope.pathname,new URL('./index.html',scope).pathname].includes(url.pathname);
  if (!isHome && !assets.has(url.href)) return;
  const cacheKey = isHome ? new URL('./index.html',scope).href : url.href;
  event.respondWith(caches.open(cacheName).then(async cache =>
    (await cache.match(cacheKey)) || fetch(request)));
});
