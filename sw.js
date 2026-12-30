/* Chess 0.1.0 8f3f25d54775 */
const CACHE="chess-cafe-0.1.0-8f3f25d54775", CORE=["index.html","styles.css","app.js","game.js","manifest.webmanifest","vendor/chess.js","icons/icon-192.png","icons/icon-512.png","icons/apple-touch-icon.png","version.json","release.js"];
const url=path=>new URL(path,self.registration.scope);
self.addEventListener('install',event=>event.waitUntil((async()=>{const cache=await caches.open(CACHE);await cache.addAll(CORE.map(path=>new Request(url(path),{cache:'reload'})));})()));
self.addEventListener('message',event=>{if(event.data?.type==='SKIP_WAITING')self.skipWaiting();});
self.addEventListener('activate',event=>event.waitUntil((async()=>{for(const key of await caches.keys())if(key.startsWith('chess-cafe-')&&key!==CACHE)await caches.delete(key);await self.clients.claim();})()));
self.addEventListener('fetch',event=>{
 const req=event.request,u=new URL(req.url);
 if(req.method!=='GET'||u.origin!==self.location.origin||!u.href.startsWith(self.registration.scope))return;
 event.respondWith((async()=>{
  const cache=await caches.open(CACHE);
  if(req.mode==='navigate')return (await cache.match(url('index.html')))||fetch(req);
  if(u.pathname===url('version.json').pathname){try{return await fetch(req,{cache:'no-store'});}catch{return (await cache.match(url('version.json')))||Response.error();}}
  return (await cache.match(req))||fetch(req);
 })());
});
