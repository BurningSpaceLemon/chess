import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Chess} from '../vendor/chess.js';
import {SETTINGS_KEY, readSettings, observeTurn, dueTopics, isNewTurn, turnSnapshot} from '../notifications.js';
const storage=()=>{const items=new Map();return {getItem:k=>items.get(k)??null,setItem:(k,v)=>items.set(k,String(v))};};
const A='a'.repeat(64),B='b'.repeat(64);
function state(color='w',accepted=true){return {game:new Chess(),entries:[],head:accepted?'accept':null,color,accepted,conflict:false};}
function move(s,san,id){const m=s.game.move(san);s.entries.push({...m,id});s.head=id;return s;}
test('notifications and badge are independently opt-in; settings persist',()=>{
 const st=storage();assert.deepEqual(readSettings(st),{alerts:false,badge:false});
 st.setItem(SETTINGS_KEY,JSON.stringify({alerts:true,badge:false}));
 assert.deepEqual(readSettings(st),{alerts:true,badge:false});
});
test('only a new verified opponent move yielding own turn alerts; no duplicates or own-move alerts',()=>{
 const st=storage(),s=state('w');
 assert.equal(observeTurn(st,A,s,{baseline:true}).alert,false);
 assert.deepEqual(dueTopics(st,[A,B]),[A]);
 move(s,'e4','one');assert.equal(observeTurn(st,A,s).alert,false);
 assert.deepEqual(dueTopics(st,[A,B]),[]);
 move(s,'e5','two');assert.equal(observeTurn(st,A,s).alert,true);
 assert.equal(observeTurn(st,A,s).alert,false);
 assert.deepEqual(dueTopics(st,[A,B]),[A]);
 move(s,'Nf3','three');assert.equal(observeTurn(st,A,s).alert,false);
 assert.deepEqual(dueTopics(st,[A,B]),[]);
});
test('no alert for historical baseline, handshake, conflict, unavailable player, or finished game',()=>{
 const st=storage(),s=state('b',false);
 observeTurn(st,A,s);s.accepted=true;s.head='accept';assert.equal(observeTurn(st,A,s).alert,false);
 move(s,'f3','one');assert.equal(observeTurn(st,A,s,{baseline:true}).alert,false);
 move(s,'e5','two');observeTurn(st,A,s);
 move(s,'g4','three');s.conflict=true;assert.equal(observeTurn(st,A,s).alert,false);
 assert.equal(turnSnapshot(s).due,false);s.conflict=false;
 move(s,'Qh4#','four');assert.equal(turnSnapshot(s).due,false);
 s.color=null;assert.equal(turnSnapshot(s).due,false);
 assert.equal(isNewTurn(null,turnSnapshot(s)),false);
});
test('known simultaneous private games keep the icon marked until the last own turn is played',()=>{
 const st=storage(),a=state(),b=state();
 observeTurn(st,A,a,{baseline:true});observeTurn(st,B,b,{baseline:true});
 assert.deepEqual(dueTopics(st,[A,B]),[A,B]);
 move(a,'e4','one');observeTurn(st,A,a);
 assert.deepEqual(dueTopics(st,[A,B]),[B]);
 move(b,'d4','two');observeTurn(st,B,b);
 assert.deepEqual(dueTopics(st,[A,B]),[]);
});
