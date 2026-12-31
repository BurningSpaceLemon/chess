import {test} from 'node:test';
import assert from 'node:assert/strict';
import {RelayMesh,RelayPool} from '../relay.js';
class Socket{
 static all=[];
 constructor(url){this.url=url;this.readyState=0;this.messages=[];Socket.all.push(this);}
 open(){this.readyState=1;this.onopen?.();}
 send(s){this.messages.push(JSON.parse(s));}
 message(m){this.onmessage?.({data:JSON.stringify(m)});}
 close(){this.readyState=3;this.onclose?.();}
}
function room(topic,id){
 const events=[{id}],received=[],acks=[];
 return {room:{topic},received,acks,outgoing:()=>events.filter(e=>!acks.includes(e.id)),receive:async(e,url)=>received.push([e,url]),ack:async(id,url)=>acks.push(id)};
}
test('multiplexing preserves room isolation, receipts, and connection lifecycle',()=>{
 Socket.all=[];const pool=new RelayPool({WebSocketClass:Socket,tickMs:100000}),url='wss://test.example';
 const a=room('a'.repeat(64),'a1'),b=room('b'.repeat(64),'b1');
 let sa,sb;const ma=new RelayMesh(a,{pool,onStatus:x=>sa=x}),mb=new RelayMesh(b,{pool,onStatus:x=>sb=x});
 try{
  ma.configure([url]);mb.configure([url]);assert.equal(Socket.all.length,1);
  const ws=Socket.all[0];ws.open();
  const reqs=ws.messages.filter(x=>x[0]==='REQ');assert.equal(reqs.length,2);
  assert.notEqual(reqs[0][1],reqs[1][1]);assert.equal(sa.connected,1);assert.equal(sb.connected,1);
  ws.message(['EVENT',reqs[1][1],{id:'remote-b'}]);assert.equal(a.received.length,0);assert.equal(b.received.length,1);
  ws.message(['EOSE',reqs[0][1]]);assert.equal(sa.ready,1);assert.equal(sb.ready,0);
  pool.pump();pool.pump();assert.deepEqual(ws.messages.filter(x=>x[0]==='EVENT').map(x=>x[1].id),['a1','b1']);
  ws.message(['OK','b1',true,'']);assert.deepEqual(a.acks,[]);assert.deepEqual(b.acks,['b1']);
  ma.close();assert.equal(ws.readyState,1);assert(ws.messages.some(x=>x[0]==='CLOSE'&&x[1]===reqs[0][1]));
  ws.message(['EVENT',reqs[0][1],{id:'ignored'}]);assert.equal(a.received.length,0);
  pool.reconnect();assert.equal(Socket.all.length,2);const ws2=Socket.all[1];ws2.open();assert.equal(ws2.messages.filter(x=>x[0]==='REQ').length,1);
  mb.close();assert.equal(ws2.readyState,3);assert.equal(pool.links.size,0);
 }finally{ma.close();mb.close();pool.close();}
});
test('distinct relays remain independent; rejected subscription does not disconnect others',()=>{
 Socket.all=[];const pool=new RelayPool({WebSocketClass:Socket,tickMs:100000});
 const a=room('a'.repeat(64),'a1'),b=room('b'.repeat(64),'b1');let sa,sb;
 const ma=new RelayMesh(a,{pool,onStatus:x=>sa=x}),mb=new RelayMesh(b,{pool,onStatus:x=>sb=x});
 try{
  ma.configure(['wss://one','wss://two']);mb.configure(['wss://one']);assert.equal(Socket.all.length,2);
  const one=Socket.all[0],two=Socket.all[1];one.open();two.open();
  one.message(['CLOSED',one.messages.find(x=>x[0]==='REQ')[1],'restricted']);assert.equal(sa.connected,1);assert.equal(sb.connected,1);assert.equal(one.readyState,1);
 }finally{ma.close();mb.close();pool.close();}
});
