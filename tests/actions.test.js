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
