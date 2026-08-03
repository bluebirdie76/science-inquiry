/* 오프라인 지원.
   앱 파일은 network-first — 인터넷이 되면 항상 최신본을 받고,
   끊기면 캐시에 저장해 둔 마지막 판으로 동작합니다. */
const CACHE = 'sci-inquiry-v6';
const ASSETS = [
  './', './index.html', './styles.css?v=5', './data.js?v=5', './sample.js?v=5',
  './docx.js?v=5', './cloud.js?v=5', './app.js?v=5',
  './manifest.webmanifest', './icon-192.png', './icon-512.png'
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => Promise.allSettled(ASSETS.map(a => c.add(a))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    fetch(req)
      .then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
        return res;
      })
      .catch(() => caches.match(req).then(hit => hit || caches.match('./index.html')))
  );
});
