import { finalizeEvent, verifyEvent } from './vendor/nostr-sign.js';
import { toHex, fromHex } from './protocol.js';
import { CHUNK_BYTES, GROUP_SIZE, MAX_IMAGE_BYTES, IMAGE_KIND, IMAGE_MIMES, validManifest, packetLength, hex64 } from './image-format.js';
import { isDeleted } from './room.js';
import { RelayMesh } from './relay.js';
const te=new TextEncoder(),td=new TextDecoder('utf-8',{fatal:true});
const b64=a=>{let s='';for(let i=0;i<a.length;i+=8192)s+=String.fromCharCode(...a.subarray(i,i+8192));return btoa(s);};
const unb64=s=>Uint8Array.from(atob(s),x=>x.charCodeAt(0));
const hash=async b=>toHex(new Uint8Array(await crypto.subtle.digest('SHA-256',b)));
const ns=(room,m)=>room.topic+':'+m.id;
const key=room=>crypto.subtle.importKey('raw',fromHex(room.secret),{name:'AES-GCM'},false,['encrypt','decrypt']);
const aad=(room,m,context)=>te.encode('ordvi-image-v1:'+ns(room,m)+':'+context);
export async function makeManifest(bytes,mime){
 const m={v:1,id:toHex(crypto.getRandomValues(new Uint8Array(32))),hash:await hash(bytes),mime,size:bytes.byteLength,count:Math.ceil(bytes.byteLength/CHUNK_BYTES)};
 if(!validManifest(m))throw Error('Invalid attachment');return m;
}
export async function groupTopic(room,m,group){return hash(te.encode('ordvi-image-group-v1:'+room.secret+':'+m.id+':'+group));}
export async function sealSource(room,m,bytes){
 const iv=crypto.getRandomValues(new Uint8Array(12));const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(room,m,'source')},await key(room),bytes);
 return {ns:ns(room,m),iv,ciphertext};
}
export async function openSource(room,m,record){
 const bytes=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:record.iv,additionalData:aad(room,m,'source')},await key(room),record.ciphertext));
 if(bytes.length!==m.size||await hash(bytes)!==m.hash)throw Error('Attachment integrity');return bytes;
}
export async function signPacket(room,m,index,bytes,identity){
 if(!validManifest(m)||!Number.isInteger(index)||index<0||index>=m.count||bytes.length!==packetLength(m,index))throw Error('Invalid packet');
 const topic=await groupTopic(room,m,Math.floor(index/GROUP_SIZE)),iv=crypto.getRandomValues(new Uint8Array(12));
 const plain=te.encode(JSON.stringify({v:1,id:m.id,index,data:b64(bytes)}));
 const encrypted=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(room,m,'packet:'+identity.pubkey+':'+topic)},await key(room),plain));
 return finalizeEvent({kind:IMAGE_KIND,created_at:Math.floor(Date.now()/1000),tags:[['x',topic]],content:'i1.'+b64(iv)+'.'+b64(encrypted)},fromHex(identity.secret));
}
export async function openPacket(room,m,author,topic,event){
 if(!event||event.kind!==IMAGE_KIND||event.pubkey!==author||!hex64(event.id)||!Number.isSafeInteger(event.created_at)||event.created_at<0||typeof event.sig!=='string'||!/^[a-f0-9]{128}$/.test(event.sig)||typeof event.content!=='string'||event.content.length>9000||!Array.isArray(event.tags)||event.tags.length!==1||JSON.stringify(event.tags[0])!==JSON.stringify(['x',topic]))throw Error('Invalid image event');
 const clean={id:event.id,pubkey:event.pubkey,created_at:event.created_at,kind:event.kind,tags:[['x',topic]],content:event.content,sig:event.sig};
 if(!verifyEvent(clean))throw Error('Invalid image signature');
 const parts=clean.content.split('.');if(parts.length!==3||parts[0]!=='i1')throw Error('Invalid packet encoding');
 const iv=unb64(parts[1]);if(iv.length!==12)throw Error('Invalid packet nonce');
 const data=await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:aad(room,m,'packet:'+author+':'+topic)},await key(room),unb64(parts[2]));
 const p=JSON.parse(td.decode(data));
 if(p.v!==1||p.id!==m.id||!Number.isInteger(p.index)||p.index<0||p.index>=m.count||await groupTopic(room,m,Math.floor(p.index/GROUP_SIZE))!==topic||typeof p.data!=='string')throw Error('Invalid packet index');
 const bytes=unb64(p.data);if(bytes.length!==packetLength(m,p.index))throw Error('Invalid packet size');
 return {event:clean,index:p.index,bytes};
}
export async function assemble(room,m,author,records){
 if(records.length!==m.count)throw Error('Incomplete image');
 const bytes=new Uint8Array(m.size),seen=new Set();
 for(const r of records){const p=await openPacket(room,m,author,await groupTopic(room,m,Math.floor(r.index/GROUP_SIZE)),r.event);if(p.index!==r.index||seen.has(p.index))throw Error('Duplicate packet');seen.add(p.index);bytes.set(p.bytes,p.index*CHUNK_BYTES);}
 if(await hash(bytes)!==m.hash)throw Error('Attachment integrity');return bytes;
}

// Rasterize locally, so EXIF/GPS and other original metadata do not travel.
// Original resolution still means re-encoding, not the untouched source file.
export async function preparePicture(file,original=false){
 if(!file||!file.type.startsWith('image/')||file.size>MAX_IMAGE_BYTES)throw Error('Invalid image');
 let bitmap;
 try{bitmap=await createImageBitmap(file);}catch{
  const url=URL.createObjectURL(file);
  try{bitmap=await new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=reject;img.src=url;});}finally{URL.revokeObjectURL(url);}
 }
 try{
  const w=bitmap.width,h=bitmap.height;if(!w||!h||w*h>50_000_000)throw Error('Image dimensions');
  const scale=original?1:Math.min(1,1280/Math.max(w,h)),canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(w*scale));canvas.height=Math.max(1,Math.round(h*scale));
  const ctx=canvas.getContext('2d');if(!ctx)throw Error('Image decoding');ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
  const blob=await new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('Encode image')),'image/webp',original ? .97 : .78));
  if(!IMAGE_MIMES.includes(blob.type)||blob.size>MAX_IMAGE_BYTES)throw Error('Image too large');
  return blob;
 }finally{bitmap.close?.();}
}

let database;
function db(){
 if(!database)database=new Promise((resolve,reject)=>{const req=indexedDB.open('ordvi-images-v1',1);req.onupgradeneeded=()=>{req.result.createObjectStore('sources',{keyPath:'ns'});req.result.createObjectStore('packets',{keyPath:['ns','index']});};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);}).catch(e=>{database=null;throw e;});
 return database;
}
async function request(store,mode,fn){
 const d=await db();return new Promise((resolve,reject)=>{const tx=d.transaction(store,mode);let r;try{r=fn(tx.objectStore(store));}catch(e){reject(e);return;}tx.oncomplete=()=>resolve(r.result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});
}
const getSource=k=>request('sources','readonly',s=>s.get(k));
const putSource=r=>request('sources','readwrite',s=>deletedImage(r.ns)?s.get(''):s.put(r));
const putPacket=r=>request('packets','readwrite',s=>deletedImage(r.ns)?s.get(['',0]):s.put(r));
const deletedImage=k=>!!globalThis.localStorage&&isDeleted(localStorage,k.split(':')[0]);
const range=(k,start,end)=>IDBKeyRange.bound([k,start],[k,end]);
const getPackets=(k,start,end)=>request('packets','readonly',s=>s.getAll(range(k,start,end)));
const getKeys=(k,start,end)=>request('packets','readonly',s=>s.getAllKeys(range(k,start,end)));
export async function savePicture(room,blob){
 const bytes=new Uint8Array(await blob.arrayBuffer()),m=await makeManifest(bytes,blob.type);
 await putSource(await sealSource(room,m,bytes));return m;
}

// One group at a time per image, at most two groups concurrently across all rooms.
// Existing RelayPool multiplexes them on the same sockets as the game.
export class ImageManager{
 constructor(pool,onUpdate=()=>{}){this.pool=pool;this.onUpdate=onUpdate;this.tasks=new Map();this.running=0;this.timer=setInterval(()=>this.kick(),5000);}
 view(room,m){return this.tasks.get(ns(room,m));}
 track(session){
  if(session.closed||deletedImage(session.room.topic)||!session.record||!session.state.accepted||session.state.conflict||!session.state.color)return;
  for(const entry of session.state.entries){
   const m=entry.image;if(!validManifest(m))continue;const k=ns(session.room,m);
   if(this.tasks.has(k)){this.tasks.get(k).session=session;continue;}
   const author=entry.color==='w'?session.room.host:session.state.peer;
   const task={k,session,m,author,own:author===session.identity.pubkey,group:0,done:0,url:null,status:'queued',next:0,active:false,started:false};
   this.tasks.set(k,task);
  }
  this.kick();
 }
 update(t){this.onUpdate(t);}
 kick(){
  for(const t of [...this.tasks.values()].sort((a,b)=>a.next-b.next)){
   if(this.running>=2)break;if(t.cancelled||t.active||t.status==='complete'||t.next>Date.now())continue;
   t.active=true;this.running++;t.run=this.step(t).catch(()=>{t.status='error';t.next=Date.now()+30000;this.update(t);}).finally(()=>{t.active=false;this.running--;if(t.cancelled&&t.url){URL.revokeObjectURL(t.url);t.url=null;}this.update(t);this.kick();});
  }
 }
 async initialize(t){
  if(t.started)return;const {session:s,m}=t,record=await getSource(t.k);
  if(record){const bytes=await openSource(s.room,m,record);t.source=true;t.url=URL.createObjectURL(new Blob([bytes],{type:m.mime}));}
  else {t.source=false;const keys=await getKeys(t.k,0,m.count-1);t.done=keys.length;if(t.done===m.count){const records=await getPackets(t.k,0,m.count-1);const bytes=await assemble(s.room,m,t.author,records);t.url=URL.createObjectURL(new Blob([bytes],{type:m.mime}));t.status='complete';}}
  t.started=true;this.update(t);
 }
 async step(t){
  await this.initialize(t);if(t.cancelled||t.status==='complete')return;
  const {session:s,m}=t,relays=s.record.relays,group=t.group,start=group*GROUP_SIZE,end=Math.min(m.count,start+GROUP_SIZE)-1;
  if(start>=m.count){
   if(!t.source){const records=await getPackets(t.k,0,m.count-1);const bytes=await assemble(s.room,m,t.author,records);t.url=URL.createObjectURL(new Blob([bytes],{type:m.mime}));}
   t.status='complete';t.done=m.count;this.update(t);return;
  }
  const topic=await groupTopic(s.room,m,group),records=new Map((await getPackets(t.k,start,end)).map(r=>[r.index,r]));
  if(t.source){
   // A sealed local source survives offline reload. Packet signatures are made only when needed.
   const bytes=await openSource(s.room,m,await getSource(t.k));
   for(let i=start;i<=end&&!t.cancelled;i++)if(!records.has(i)){
    const event=await signPacket(s.room,m,i,bytes.subarray(i*CHUNK_BYTES,(i+1)*CHUNK_BYTES),s.identity);
    const r={ns:t.k,index:i,event,acks:[]};await putPacket(r);records.set(i,r);
   }
  }
  if(t.cancelled)return;
  const baseDone=t.source?start:Math.max(0,t.done-records.size);
  const count=()=>t.source?Math.max(0,...relays.map(url=>[...records.values()].filter(r=>r.acks?.includes(url)).length)):records.size;
  const reached=()=>count()===end-start+1;
  const refresh=()=>{t.done=Math.min(m.count,baseDone+count());t.status=t.source?'sending':'receiving';this.update(t);};
  if(!reached()){
   t.status=t.source?'sending':'receiving';refresh();
   let tail=Promise.resolve(),closed=false;
   const serial=fn=>{const run=tail.then(()=>closed||t.cancelled?undefined:fn());tail=run.catch(()=>{});return run;};
   const virtual={room:{topic},kind:IMAGE_KIND,limit:GROUP_SIZE,
    outgoing:url=>t.source?[...records.values()].filter(r=>!r.acks?.includes(url)).map(r=>r.event):[],
    ack:(id,url)=>serial(async()=>{if(!t.source||!relays.includes(url))return;const r=[...records.values()].find(x=>x.event.id===id);if(!r||r.acks.includes(url))return;r.acks.push(url);await putPacket(r);refresh();}),
    receive:(event,url)=>serial(async()=>{
     if(t.source)return;let p;try{p=await openPacket(s.room,m,t.author,topic,event);}catch{return;}
     if(p.index<start||p.index>end||records.has(p.index))return;
     const r={ns:t.k,index:p.index,event:p.event,acks:[]};await putPacket(r);records.set(p.index,r);refresh();
    })
   };
   const mesh=new RelayMesh(virtual,{pool:this.pool});mesh.configure(relays);
   try{
    const until=Date.now()+45000;let retry=Date.now()+12000;
    while(!t.cancelled&&!reached()&&Date.now()<until){await new Promise(r=>setTimeout(r,500));if(Date.now()>=retry){mesh.resubscribe();retry=Date.now()+12000;}}
   }finally{mesh.close();await tail;closed=true;}
  }
  if(t.cancelled)return;
  refresh();if(reached()){t.group++;t.next=Date.now();}else{t.status='queued';t.next=Date.now()+5000;}
  this.update(t);
 }
 async forgetRoom(topic){
  const prefix=topic+':', tasks=[...this.tasks.values()].filter(t=>t.k.startsWith(prefix));
  for(const t of tasks){t.cancelled=true;this.tasks.delete(t.k);if(t.url){URL.revokeObjectURL(t.url);t.url=null;}}
  await Promise.allSettled(tasks.map(t=>t.run));
  await request('sources','readwrite',s=>s.delete(IDBKeyRange.bound(prefix,prefix+'\uffff')));
  await request('packets','readwrite',s=>s.delete(IDBKeyRange.bound([prefix],[prefix+'\uffff'])));
 }
 async retry(room,m){
  const t=this.view(room,m);if(!t||t.active||t.cancelled)return;
  if(t.source){const records=await getPackets(t.k,0,m.count-1);for(const r of records){r.acks=[];await putPacket(r);}}
  else if(t.status==='error'){// A complete but corrupt image must be fetched afresh.
   await request('packets','readwrite',s=>s.delete(range(t.k,0,m.count-1)));if(t.url)URL.revokeObjectURL(t.url);t.url=null;t.started=false;
  }
  t.group=0;t.done=0;t.status='queued';t.next=0;this.update(t);this.kick();
 }
}
