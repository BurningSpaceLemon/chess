import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
const version=JSON.parse(readFileSync('package.json','utf8')).version;
const core=['index.html','styles.css','app.js','game.js','draughts.js','actions.js','protocol.js','room.js','relay.js','i18n.js','notifications.js','image-format.js','images.js','manifest.webmanifest','vendor/chess.js','vendor/nostr-sign.js','fonts/chess-pieces.ttf','icons/icon-192.png','icons/icon-512.png','icons/apple-touch-icon.png'];
const hash=createHash('sha256');for(const file of [...core,'package.json','release.mjs'].sort()){hash.update(file+'\0');hash.update(readFileSync(file));hash.update('\0');}
const build=hash.digest('hex').slice(0,12), release={name:'Hodvi – Schachcafé',version,build};
writeFileSync('version.json',JSON.stringify(release,null,2)+'\n');
writeFileSync('release.js','export const RELEASE = '+JSON.stringify(release)+';\n');
const cache='chess-cafe-'+version+'-'+build;
writeFileSync('sw.js',`/* Hodvi ${version} ${build} */
const CACHE=${JSON.stringify(cache)}, CORE=${JSON.stringify([...core,'version.json','release.js'])};
const url=path=>new URL(path,self.registration.scope);
self.addEventListener('install',event=>event.waitUntil((async()=>{const cache=await caches.open(CACHE);await cache.addAll(CORE.map(path=>new Request(url(path),{cache:'reload'})));})()));
self.addEventListener('message',event=>{if(event.data?.type==='SKIP_WAITING')self.skipWaiting();});
self.addEventListener('activate',event=>event.waitUntil((async()=>{for(const key of await caches.keys())if(key.startsWith('chess-cafe-')&&key!==CACHE)await caches.delete(key);await self.clients.claim();})()));
self.addEventListener('notificationclick',event=>{
 event.notification.close();
 const topic=event.notification.data?.topic;
 const target=url('index.html');
 if(typeof topic==='string'&&/^[a-f0-9]{64}$/.test(topic))target.hash='game='+topic;
 event.waitUntil((async()=>{
  for(const client of await self.clients.matchAll({type:'window',includeUncontrolled:true})){
   if(client.url.startsWith(self.registration.scope)){await client.focus();if(topic)client.postMessage({type:'OPEN_GAME',topic});return;}
  }
  await self.clients.openWindow(target.href);
 })());
});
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
`);
console.log(release);
