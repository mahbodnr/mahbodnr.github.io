/* Bankroll · offline support for the website. Network first: when online every file comes fresh from the server
   (so an update shows up straight away) and a copy is kept; offline, the kept copy is used, so a game that was
   opened once can be played without a connection. The leaderboard (Supabase) is never cached. */
const CACHE = 'bankroll-v1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.hostname.endsWith('supabase.co') || !url.protocol.startsWith('http')) return;
  // the card pictures, sounds and fonts hardly ever change: the kept copy straight away (a fresh one is fetched
  // behind it for next time), so a deck of 55 pictures doesn't come down again every time the game is opened
  if (/\/(img|audio|fonts)\//.test(url.pathname)){
    e.respondWith((async () => {
      const hit = await caches.match(req);
      const fresh = fetch(req).then(res => { if (res && (res.ok || res.type === 'opaque')){ const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {}); } return res; });
      if (hit){ e.waitUntil(fresh.catch(() => {})); return hit; }
      return fresh;
    })());
    return;
  }
  e.respondWith((async () => {
    try {
      // the page itself is always checked with the server (not taken from the browser's cache): it names the versions
      // of the scripts and stylesheet to load
      const res = await fetch(req.mode === 'navigate' ? new Request(req, { cache: 'no-cache' }) : req);
      if (res && (res.ok || res.type === 'opaque')){ const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {}); }
      return res;
    } catch (err) {
      const hit = await caches.match(req, { ignoreSearch: req.mode === 'navigate' });
      if (hit) return hit;
      if (req.mode === 'navigate'){ const home = await caches.match(new URL('./', self.registration.scope).href); if (home) return home; }
      throw err;
    }
  })());
});
