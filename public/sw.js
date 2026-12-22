// Keeps the interface on the device, so the till opens without a connection. Data never goes through here.
const CACHE = 'shell-v3';
async function fill() {
  const cache = await caches.open(CACHE), res = await fetch('/', { cache: 'no-store' });
  if (!res.ok) throw new Error('shell');
  const html = await res.clone().text(), files = new Set(['/icon.svg', '/manifest.webmanifest', ...[...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1])]);
  for (const css of [...files].filter((f) => f.endsWith('.css'))) for (const m of (await (await fetch(css)).text()).matchAll(/url\(["']?(\/assets\/[^"')]+)/g)) files.add(m[1]);
  await Promise.all([...files].map(async (f) => { if (!(await cache.match(f))) await cache.add(f); }));
  await cache.put('/', res);
  for (const r of await cache.keys()) { const p = new URL(r.url).pathname; if (p !== '/' && !files.has(p)) await cache.delete(r); }
}
self.addEventListener('install', (e) => e.waitUntil(fill().then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((all) => Promise.all(all.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  if (e.request.mode === 'navigate') e.respondWith(fetch(e.request).then((r) => { if (r.ok) e.waitUntil(fill().catch(() => {})); return r.ok ? r : caches.match('/').then((c) => c || r); }).catch(() => caches.match('/')));
  else e.respondWith(caches.match(e.request).then((c) => c || fetch(e.request)));
});
