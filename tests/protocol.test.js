import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newIdentity,makeRoom,inviteCode,parseInvite,signPayload,openEvent,project,movePayload,mayMove,DEFAULT_RELAYS } from '../protocol.js';
import { identityFor,createRoom,ensureRoom,RoomSession,readRoom } from '../room.js';
class Store{
  map=new Map();
  get length(){return this.map.size;}
  key(i){return [...this.map.keys()][i]??null;}
  getItem(k){return this.map.get(k)??null;}
  setItem(k,v){if(this.fail)throw Error('Storage write refused');this.map.set(k,String(v));}
  removeItem(k){this.map.delete(k);}
}
async function fixture(){
  const white=newIdentity(),black=newIdentity(),outsider=newIdentity(),room=await makeRoom(white.pubkey);
  const join=await signPayload(room,black,{t:'join'});
  const accept=await signPayload(room,white,{t:'accept',peer:black.pubkey,join:join.id});
  const decoded=new Map();
  for(const event of [join,accept])decoded.set(event.id,await openEvent(room,event));
  return {white,black,outsider,room,join,accept,decoded};
}
test('invite is private fragment capability; ciphertext hides move and chat; tampering and wrong room rejected',async()=>{
  const {room,white,accept,black}=await fixture();
  const invited=await parseInvite('https://example.test/chess/#invite='+inviteCode(room,['wss://nos.lol','wss://example.test/custom/']));
  assert.equal(invited.topic,room.topic);assert.equal(invited.secret,room.secret);
  assert.deepEqual(invited.suggestedRelays,['wss://nos.lol','wss://example.test/custom/']);
  const e=await signPayload(room,white,{t:'move',n:1,prev:accept.id,from:'e2',to:'e4',message:'Private Nachricht'});
  assert(!JSON.stringify(e).includes(room.secret));assert(!e.content.includes('Private Nachricht'));
  assert.equal((await openEvent(room,e)).payload.message,'Private Nachricht');
  await assert.rejects(openEvent(room,{...e,content:e.content.slice(0,-2)+'xx'}));
  await assert.rejects(openEvent(room,{...e,pubkey:black.pubkey}));
  await assert.rejects(openEvent(await makeRoom(white.pubkey),e));
});
test('author binding, sequence, and chess legality reject forged and wrong-turn moves, including out of order',async()=>{
  const {room,white,black,outsider,accept,decoded}=await fixture();
  const s=project(room,decoded,white.pubkey);
  assert(mayMove(s));assert(!mayMove(project(room,decoded,black.pubkey)));
  const fields={t:'move',n:1,prev:accept.id,from:'e2',to:'e4',message:'Hi'};
  const wrong=await signPayload(room,black,fields),third=await signPayload(room,outsider,fields);
  const illegal=await signPayload(room,white,{...fields,to:'e5'}),wrongSequence=await signPayload(room,white,{...fields,n:2});
  for(const e of [wrong,third,illegal,wrongSequence])decoded.set(e.id,await openEvent(room,e));
  assert.equal(project(room,decoded,white.pubkey).entries.length,0);
  const first=await signPayload(room,white,fields);
  const second=await signPayload(room,black,{t:'move',n:2,prev:first.id,from:'e7',to:'e5',message:''});
  decoded.set(second.id,await openEvent(room,second));assert.equal(project(room,decoded,white.pubkey).entries.length,0);
  decoded.set(first.id,await openEvent(room,first));
  const result=project(room,decoded,white.pubkey);
  assert.equal(result.entries.length,2);assert.equal(result.entries[0].message,'Hi');assert.equal(result.game.get('e5').color,'b');assert(mayMove(result));
  assert.throws(()=>movePayload(project(room,decoded,black.pubkey),'b8','c6',undefined,''));
  await assert.rejects(signPayload(room,white,{t:'chat',message:'No move'}));
});
test('conflicting valid moves fail closed',async()=>{
  const {room,white,accept,decoded}=await fixture();
  for(const [from,to] of [['e2','e4'],['d2','d4']]){
    const e=await signPayload(room,white,{t:'move',n:1,prev:accept.id,from,to,message:''});decoded.set(e.id,await openEvent(room,e));
  }
  const state=project(room,decoded,white.pubkey);
  assert(state.conflict);assert(!mayMove(state));assert.equal(state.entries.length,0);
});
test('two durable identities, handshake, offline queue, acknowledgements, new relays, reload',async()=>{
  const ws=new Store(),bs=new Store(),w=await identityFor(ws),b=await identityFor(bs);
  assert.equal((await identityFor(ws)).pubkey,w.pubkey);assert.notEqual(w.pubkey,b.pubkey);
  const room=await createRoom(ws,w),invited=await parseInvite(inviteCode(room));
  await ensureRoom(bs,invited);
  const white=new RoomSession(ws,room,w),black=new RoomSession(bs,room,b),url=DEFAULT_RELAYS[0];
  await white.start();await black.start();assert(!white.canPlay());assert(!black.canPlay());
  const join=black.outgoing(url)[0];await white.receive(join,url);
  const accept=white.outgoing(url).find(e=>e.pubkey===w.pubkey);await black.receive(accept,url);
  assert(white.canPlay());assert(!black.canPlay());
  await assert.rejects(black.send(black.state.head,'e2','e4',undefined,''));
  await white.send(white.state.head,'e2','e4',undefined,'Hallo!');
  assert(!white.canPlay());assert(white.delivery().pending>0);
  const move=white.outgoing(url).find(e=>e.id===white.state.head);assert(move);
  await white.ack(move.id,url);await black.receive(move,url);assert(black.canPlay());
  await black.send(black.state.head,'e7','e5',undefined,'');const response=black.outgoing(url).find(e=>e.id===black.state.head);
  await white.receive(response,url);assert(white.canPlay());assert.equal(white.state.entries[0].message,'Hallo!');
  assert.equal(white.state.game.fen(),black.state.game.fen());
  const newUrl='wss://example.test/relay';await white.changeRelays([newUrl]);assert.equal(white.outgoing(newUrl).length,4);
  white.close();const reloaded=new RoomSession(ws,room,await identityFor(ws));await reloaded.start();assert.equal(reloaded.state.game.fen(),black.state.game.fen());assert(reloaded.canPlay());
  assert.equal(Object.keys(readRoom(ws,room.topic).events).length,4);
  assert(!JSON.stringify(readRoom(ws,room.topic).events).includes('Hallo!')); // persisted records are ciphertext
  // Local storage write failure cannot create a publishable event.
  ws.fail=true;await assert.rejects(reloaded.send(reloaded.state.head,'g1','f3',undefined,''));
  assert.equal(reloaded.state.entries.length,2);assert.equal(reloaded.outgoing(newUrl).length,4);
});
test('invitation binds one peer only',async()=>{
  const ws=new Store(),bs=new Store(),cs=new Store();const w=await identityFor(ws),b=await identityFor(bs),c=await identityFor(cs);
  const room=await createRoom(ws,w);await ensureRoom(bs,room);await ensureRoom(cs,room);
  const white=new RoomSession(ws,room,w),black=new RoomSession(bs,room,b),other=new RoomSession(cs,room,c),url=DEFAULT_RELAYS[0];
  await white.start();await black.start();await other.start();
  await white.receive(black.outgoing(url)[0],url);
  const accept=white.outgoing(url).find(e=>e.pubkey===w.pubkey);
  await white.receive(other.outgoing(url)[0],url);
  assert.equal(white.state.peer,b.pubkey);
  await other.receive(accept,url);await other.receive(black.outgoing(url)[0],url);
  assert(other.state.accepted);assert.equal(other.state.color,null);assert(!other.canPlay());
});
test('named rooms, profile names and authenticated profile changes preserve the game chain',async()=>{
  const {saveProfileName,listRooms}=await import('../room.js');
  const ws=new Store(),bs=new Store(),w=await identityFor(ws),b=await identityFor(bs);
  saveProfileName(ws,'  Nils  ');saveProfileName(bs,'Анна');
  const room=await createRoom(ws,w,DEFAULT_RELAYS,'  Café am See  ');
  const second=await createRoom(ws,w,DEFAULT_RELAYS,'Zweite Partie');
  assert.notEqual(second.topic,room.topic);assert.equal(listRooms(ws).length,2);
  const title=readRoom(ws,room.topic).title;assert.equal(title,'Café am See');
  const invited=await parseInvite(inviteCode(room,DEFAULT_RELAYS,title));assert.equal(invited.title,title);
  await ensureRoom(bs,invited);
  const white=new RoomSession(ws,room,w),black=new RoomSession(bs,room,b),url=DEFAULT_RELAYS[0];
  await white.start();await black.start();await white.receive(black.outgoing(url)[0],url);
  const accept=white.outgoing(url).find(e=>e.pubkey===w.pubkey);await black.receive(accept,url);
  assert.deepEqual(white.state.names,{w:'Nils',b:'Анна'});assert.deepEqual(black.state.names,white.state.names);
  assert.equal(black.state.title,title);
  const parent=black.state.head;
  saveProfileName(bs,'Anna');await black.setProfile('Anna');
  const update=black.outgoing(url).find(e=>e.pubkey===b.pubkey&&e.id!==black.state.joins[0].event.id);
  assert.equal((await openEvent(room,update)).payload.t,'profile');
  await white.receive(update,url);assert.equal(white.state.names.b,'Anna');assert.equal(white.state.head,parent);assert.equal(white.state.entries.length,0);assert(white.canPlay());
  const rogue=newIdentity();const bogus=await signPayload(room,rogue,{t:'profile',name:'Imposter',rev:100});
  await white.receive(bogus,url);assert.equal(white.state.names.b,'Anna');
  await white.send(white.state.head,'e2','e4',undefined,'Hallo');
  const move=white.outgoing(url).find(e=>e.id===white.state.head);await black.receive(move,url);
  assert.equal(black.state.entries[0].message,'Hallo');assert(black.canPlay());
  const other=new RoomSession(ws,second,w);await other.start();assert.equal(other.state.entries.length,0);
});
