import {test} from 'node:test';
import assert from 'node:assert/strict';
import {newIdentity,makeRoom,signPayload,openEvent,project,movePayload,DEFAULT_RELAYS} from '../protocol.js';
import {makeManifest,groupTopic,sealSource,openSource,signPacket,openPacket,assemble} from '../images.js';
import {CHUNK_BYTES,GROUP_SIZE,MAX_IMAGE_BYTES,validManifest,packetLength} from '../image-format.js';
test('image splits into independently authenticated, encrypted packets and assembles out of order',async()=>{
 const a=newIdentity(),b=newIdentity(),room=await makeRoom(a.pubkey),data=crypto.getRandomValues(new Uint8Array(CHUNK_BYTES*2+37));
 const m=await makeManifest(data,'image/png');assert(validManifest(m));assert.equal(m.count,3);assert.equal(packetLength(m,2),37);
 const sealed=await sealSource(room,m,data);assert.deepEqual(await openSource(room,m,sealed),data);
 const topic=await groupTopic(room,m,0);assert.notEqual(topic,room.topic);assert.notEqual(await groupTopic(room,m,1),topic);
 const records=[];
 for(let i=0;i<m.count;i++){const event=await signPacket(room,m,i,data.subarray(i*CHUNK_BYTES,(i+1)*CHUNK_BYTES),a);assert(event.content.length<9000);assert(!JSON.stringify(event).includes(room.secret));records.push({index:i,event});}
 const p=await openPacket(room,m,a.pubkey,topic,records[0].event);assert.deepEqual(p.bytes,data.subarray(0,CHUNK_BYTES));
 await assert.rejects(openPacket(room,m,b.pubkey,topic,records[0].event));
 await assert.rejects(openPacket(room,m,a.pubkey,topic,{...records[0].event,content:records[0].event.content.slice(0,-3)+'AAA'}));
 await assert.rejects(openPacket(room,m,a.pubkey,await groupTopic(room,m,1),records[0].event));
 await assert.rejects(assemble(room,m,a.pubkey,records.slice(1)));
 await assert.rejects(assemble(room,m,a.pubkey,[records[0],records[0],records[2]]));
 await assert.rejects(assemble(room,{...m,hash:'0'.repeat(64)},a.pubkey,records));
 assert.deepEqual(await assemble(room,m,a.pubkey,[...records].reverse()),data);
 assert(!validManifest({...m,size:MAX_IMAGE_BYTES+1,count:Math.ceil((MAX_IMAGE_BYTES+1)/CHUNK_BYTES)}));
 assert(!validManifest({...m,count:999}));assert(!validManifest({...m,mime:'image/svg+xml'}));
});
test('image is a manifest in a valid signed move, only both updated clients can attach',async()=>{
 const a=newIdentity(),b=newIdentity(),room=await makeRoom(a.pubkey),data=new Uint8Array([1,2,3]),manifest=await makeManifest(data,'image/webp');
 const j=await signPayload(room,b,{t:'join',features:1,images:true});const ac=await signPayload(room,a,{t:'accept',peer:b.pubkey,join:j.id,features:1,images:true});
 const decoded=new Map();for(const e of [j,ac])decoded.set(e.id,await openEvent(room,e));
 const state=project(room,decoded,a.pubkey);assert(state.imageSupport);
 assert.throws(()=>movePayload({...state,imageSupport:false},'e2','e4',undefined,'',undefined,manifest));
 assert.throws(()=>movePayload(project(room,decoded,b.pubkey),'e2','e4',undefined,'',undefined,manifest));
 const e=await signPayload(room,a,movePayload(state,'e2','e4',undefined,'photo',undefined,manifest));
 assert(!e.content.includes(manifest.hash));decoded.set(e.id,await openEvent(room,e));const next=project(room,decoded,b.pubkey);assert.deepEqual(next.entries[0].image,manifest);assert.equal(next.entries[0].message,'photo');
 await assert.rejects(signPayload(room,a,{t:'image',image:manifest}));
});
