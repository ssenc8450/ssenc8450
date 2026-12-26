// 진동현 측정 기록 — 오프라인용. 인터넷이 되면 새 파일, 안 되면 저장본 (이 폴더 안에서만 동작)
const C = 'vwlog-1', FILES = ['./', './manifest.webmanifest', './icon.svg'];
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  const key = e.request.mode === 'navigate' ? './' : e.request;
  e.respondWith((async () => {
    const c = await caches.open(C);
    try {
      const r = await fetch(e.request, { signal: AbortSignal.timeout(4000) });
      if (r.ok) { await c.put(key, r.clone()); return r; }
      return (await c.match(key)) || r;
    } catch (err) { return (await c.match(key)) || Response.error(); }
  })());
});
