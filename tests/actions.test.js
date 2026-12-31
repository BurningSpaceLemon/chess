import {test} from 'node:test';
import assert from 'node:assert/strict';
import {newIdentity,makeRoom,inviteCode,parseInvite,signPayload,openEvent,project,rematchRoom,DEFAULT_RELAYS} from '../protocol.js';
import {createRoom,ensureRoom,RoomSession,identityFor,readRoom,listRooms} from '../room.js';
class Store{
 map=new Map();get length(){return this.map.size;}key(i){return [...this.map.keys()][i]??null;}
 getItem(k){return this.map.get(k)??null;}setItem(k,v){this.map.set(k,String(v));}removeItem(k){this.map.delete(k);}
}
const url=DEFAULT_RELAYS[0];
async function pair(variant='chess'){
 const ws=new Store(),bs=new Store(),w=await identityFor(ws),b=await identityFor(bs),room=await createRoom(ws,w,DEFAULT_RELAYS,'Test',variant);
 const inv=await parseInvite(inviteCode(room));await ensureRoom(bs,inv);const a=new RoomSession(ws,room,w),c=new RoomSession(bs,inv,b);
 await a.start();await c.start();await sync(c,a);await sync(a,c);assert(a.state.controls&&c.state.controls);return {a,c,room,ws,bs,w,b};
}
async function sync(a,b){for(const e of a.outgoing(url)){await b.receive(e,url);await a.ack(e.id,url);}}
test('draw requires other player confirmation, can decline, resign requires confirmation and awards other player',async()=>{
 const {a,c}=await pair();
 await a.offer(a.state.head,'draw');assert(!a.state.result);await assert.rejects(a.respond(a.state.offers[0].id,true));
 await sync(a,c);assert(c.state.incomingOffer);await c.respond(c.state.incomingOffer,false);await sync(c,a);assert(!a.state.result);assert.equal(a.state.offers.length,0);
 await c.offer(c.state.head,'resign');await sync(c,a);assert(!a.state.result);await a.respond(a.state.incomingOffer,true);assert.equal(a.state.result,'w');await sync(a,c);assert.equal(c.state.result,'w');
 assert(!a.canPlay()&&!c.canPlay());await assert.rejects(a.send(a.state.head,'e2','e4',undefined,''));
});
test('confirmed rematch creates the same new peer-bound room on both devices, swapped colors and preserved history',async()=>{
 const {a,c,room,ws,bs,w,b}=await pair('draughts');
 await a.send(a.state.head,'c3','d4',undefined,'Hallo',['d4']);await sync(a,c);assert.equal(c.state.entries[0].message,'Hallo');assert.equal(a.state.game.fen(),c.state.game.fen());
 await c.offer(c.state.head,'draw');await sync(c,a);await a.respond(a.state.incomingOffer,true);await sync(a,c);
 await a.offer(a.state.head,'rematch');await sync(a,c);assert(!c.state.rematch);await c.respond(c.state.incomingOffer,true);await sync(c,a);
 const aa=await a.prepareRematch(),bb=await c.prepareRematch();assert.deepEqual(aa,bb);assert.notEqual(aa.topic,room.topic);assert.equal(aa.host,b.pubkey);assert.equal(aa.expectedPeer,w.pubkey);assert.equal(aa.variant,'draughts');assert.equal(listRooms(ws).length,2);assert.equal(listRooms(bs).length,2);
 await a.prepareRematch();assert.equal(listRooms(ws).length,2);assert.equal(a.state.entries.length,1);
 const first=new RoomSession(ws,aa,w),second=new RoomSession(bs,bb,b);await first.start();await second.start();await sync(first,second);await sync(second,first);assert.equal(second.state.color,'w');assert.equal(first.state.color,'b');assert(second.canPlay());assert(!first.canPlay());assert.equal(first.state.entries.length,0);
});
test('signed outsiders and self-confirmation cannot end a game; move advances past unanswered offer',async()=>{
 const {a,c,room,w,b}=await pair();
 await a.offer(a.state.head,'draw');const offer=a.state.offers[0].id;
 const rogue=await signPayload(room,newIdentity(),{t:'reply',offer,accept:true});await a.receive(rogue,url);assert(!a.state.result);
 const self=await signPayload(room,w,{t:'reply',offer,accept:true});await a.receive(self,url);assert(!a.state.result);
 await a.send(a.state.head,'e2','e4',undefined,'');await sync(a,c);assert.equal(c.state.offers.length,0);await assert.rejects(c.respond(offer,true));
});
test('legacy room topic stays identical, capability upgrade permits actions only after both clients support them',async()=>{
 const w=newIdentity(),b=newIdentity(),room=await makeRoom(w.pubkey);
 const join=await signPayload(room,b,{t:'join'}),accept=await signPayload(room,w,{t:'accept',peer:b.pubkey,join:join.id});
 const map=new Map();for(const e of [join,accept])map.set(e.id,await openEvent(room,e));
 assert(!project(room,map,w.pubkey).controls);
 for(const id of [w,b]){const e=await signPayload(room,id,{t:'capabilities',features:1});map.set(e.id,await openEvent(room,e));}
 assert(project(room,map,w.pubkey).controls);assert.equal((await parseInvite(inviteCode(room))).topic,room.topic);
 const d=await makeRoom(w.pubkey,room.secret,'draughts');assert.notEqual(d.topic,room.topic);assert.equal((await parseInvite(inviteCode(d))).variant,'draughts');
});
test('manual archive is local, reversible, keeps history and receives moves',async()=>{
 const {a,c,room,ws,bs,w}=await pair();
 await a.send(a.state.head,'e2','e4',undefined,'archived message');await sync(a,c);
 await a.setArchived(true);
 assert.equal(listRooms(ws)[0].archived,true);assert.equal(listRooms(bs)[0].archived,false);
 await c.send(c.state.head,'e7','e5',undefined,'still synced');await sync(c,a);
 const reloaded=new RoomSession(ws,room,w);await reloaded.start();
 assert.equal(reloaded.state.entries[0].message,'archived message');assert.equal(reloaded.state.entries[1].message,'still synced');
 assert.equal(listRooms(ws)[0].archived,true);
 await reloaded.setArchived(false);assert.equal(listRooms(ws)[0].archived,false);
});
test('confirmed end automatically archives both sides; old rooms migrate and rematch remains active',async()=>{
 const {a,c,room,ws,bs,w}=await pair();
 await a.send(a.state.head,'e2','e4',undefined,'keep me');await sync(a,c);
 await a.offer(a.state.head,'draw');await sync(a,c);
 assert.equal(listRooms(ws)[0].archived,false);
 await c.respond(c.state.incomingOffer,true);await sync(c,a);
 for(const storage of [ws,bs]){assert.equal(listRooms(storage)[0].archived,true);assert.equal(listRooms(storage)[0].finished,true);}
 const record=readRoom(ws,room.topic);delete record.finished;ws.setItem('chess.room.v1.'+room.topic,JSON.stringify(record));
 const reload=new RoomSession(ws,room,w);await reload.start();
 assert.equal(listRooms(ws)[0].finished,true);await reload.setArchived(false);assert.equal(listRooms(ws)[0].archived,true);
 assert.equal(reload.state.entries[0].message,'keep me');
 await reload.offer(reload.state.head,'rematch');await sync(reload,c);await c.respond(c.state.incomingOffer,true);await sync(c,reload);
 const next=await reload.prepareRematch();assert.equal(listRooms(ws).find(r=>r.room.topic===next.topic).archived,false);
});
test('checkmate automatically archives and does not erase the final move or message',async()=>{
 const {a,c,ws,bs}=await pair();
 for(const [s,r,from,to] of [[a,c,'f2','f3'],[c,a,'e7','e5'],[a,c,'g2','g4'],[c,a,'d8','h4']]){
   await s.send(s.state.head,from,to,undefined,'message '+to);await sync(s,r);
 }
 assert(a.state.game.isCheckmate());assert(c.state.game.isCheckmate());
 assert.equal(listRooms(ws)[0].finished,true);assert.equal(listRooms(bs)[0].archived,true);
 assert.equal(a.state.entries.at(-1).message,'message h4');
});
test('delete only archived games, does not delete opponent or identity, tombstones prevent resurrection',async()=>{
 const {a,c,room,ws,bs,w}=await pair();
 const {deleteRoom,isDeleted,setActiveRoom,activeRoom}=await import('../room.js');
 await assert.rejects(deleteRoom(ws,room.topic));
 await a.setArchived(true);setActiveRoom(ws,room.topic);
 ws.setItem('chess.draft.v1.'+room.topic,'old draft');ws.setItem('chess.turn-state.v1.'+room.topic,'{}');
 await deleteRoom(ws,room.topic);
 assert.equal(readRoom(ws,room.topic),null);assert.equal(listRooms(ws).length,0);assert(isDeleted(ws,room.topic));
 assert.equal(activeRoom(ws),'');assert.equal(ws.getItem('chess.draft.v1.'+room.topic),null);assert.equal(ws.getItem('chess.turn-state.v1.'+room.topic),null);
 assert.deepEqual(await identityFor(ws),w);assert(readRoom(bs,room.topic));assert.equal(c.state.accepted,true);
 await assert.rejects(ensureRoom(ws,room));await assert.rejects(a.refresh());
});
test('retired local games can be purged without changing any private room, private draft or identity',async()=>{
 const {ws,room}=await pair();
 const {hasLegacyPractice,clearLegacyPractice,LEGACY_PRACTICE_KEYS,setActiveRoom,rememberedPrivateRoom}=await import('../room.js');
 const key='chess.draft.v1.'+room.topic;
 ws.setItem(key,'private draft');
 const record=readRoom(ws,room.topic),id=ws.getItem('chess.identity.v1');
 for(const k of LEGACY_PRACTICE_KEYS)ws.setItem(k,'legacy data');
 setActiveRoom(ws,'local-draughts');
 assert.equal(rememberedPrivateRoom(ws),room.topic);
 assert(hasLegacyPractice(ws));
 clearLegacyPractice(ws);
 assert(!hasLegacyPractice(ws));assert.deepEqual(readRoom(ws,room.topic),record);
 assert.equal(ws.getItem(key),'private draft');assert.equal(ws.getItem('chess.identity.v1'),id);
});
test('no local fallback or archived game selected automatically when no private active game exists',async()=>{
 const {ws,room,a}=await pair();
 const {setActiveRoom,rememberedPrivateRoom,nextActiveRoom}=await import('../room.js');
 setActiveRoom(ws,'local-draughts');await a.setArchived(true);
 assert.equal(rememberedPrivateRoom(ws),'');assert.equal(nextActiveRoom(ws),'');
 setActiveRoom(ws,room.topic);assert.equal(rememberedPrivateRoom(ws),room.topic); // explicitly opened archive
});
