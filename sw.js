const CACHE='opist-v11';
const ASSETS=['/','/index.html','/og.png','/manifest.webmanifest','/audio/roast_alert_spotted.mp3','/audio/roast_caught.mp3','/audio/roast_dash_escape.mp3','/audio/roast_pickup.mp3','/audio/roast_victory.mp3'];
self.addEventListener('install',e=>{ self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c=>c.addAll(ASSETS)).catch(()=>{})); });
self.addEventListener('activate',e=>{ e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())); });
self.addEventListener('fetch',e=>{ if(e.request.method!=='GET') return;
  const isDoc = e.request.mode==='navigate' || (e.request.headers.get('accept')||'').includes('text/html');
  if(isDoc){ e.respondWith(fetch(e.request).then(r=>{ const copy=r.clone(); caches.open(CACHE).then(c=>c.put(e.request,copy)); return r; }).catch(()=>caches.match(e.request).then(r=>r||caches.match('/index.html')))); return; }
  e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request).catch(()=>caches.match('/index.html'))));
});
