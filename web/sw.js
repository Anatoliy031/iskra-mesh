const CACHE='iskra-app-2.2';
const items=['./','index.html','manifest.webmanifest','style.css','icon-192.png','icon-512.png','vendor/nacl.js','vendor/qr.js','vendor/jsqr.js','vendor/latin.woff2','vendor/cyrillic.woff2','fec.js','modem.js','protocol.js','sound.js','mesh.js','browserble.js','handoff.js','ui.js'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(items)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('iskra-app-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{if(e.request.method==='GET')e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request)));});
