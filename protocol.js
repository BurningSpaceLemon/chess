/* Private Chess rooms. Nostr NIP-01 envelope; app-specific encrypted payload v1. */
import { generateSecretKey, getPublicKey, finalizeEvent, verifyEvent } from './vendor/nostr-sign.js';
import { validMove, newGame, variantOf } from './game.js';
import { ACTIONS, offersAt, endAt } from './actions.js';
import { validManifest } from './image-format.js';
export const KIND = 7811;
export const DEFAULT_RELAYS = ['wss://relay.damus.io','wss://relay.primal.net','wss://nos.lol'];
export const MAX_EVENTS = 1800;
const te = new TextEncoder(), td = new TextDecoder('utf-8',{fatal:true});
const hex64 = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const hex128 = s => typeof s === 'string' && /^[a-f0-9]{128}$/.test(s);
const sq = s => typeof s === 'string' && /^[a-h][1-8]$/.test(s);
export const toHex = a => Array.from(a,b=>b.toString(16).padStart(2,'0')).join('');
export function fromHex(s) {
  if(!hex64(s))throw Error('Ungültiger Schlüssel');
  return Uint8Array.from(s.match(/../g),h=>parseInt(h,16));
}
export function normalizeRelays(input) {
  if(!Array.isArray(input))throw Error('Relay-Liste ungültig');
  const result=[];
  for(const item of input){
    if(typeof item!=='string'||!item.trim())continue;
    const url=new URL(item.trim());
    if(url.protocol!=='wss:'||url.username||url.password||url.hash||url.search)throw Error('Nur wss://-Relay-Adressen ohne Zugangsdaten sind erlaubt');
    const norm=url.pathname==='/'?url.origin:url.href;
    if(!result.includes(norm))result.push(norm);
  }
  if(!result.length||result.length>5)throw Error('Bitte 1 bis 5 Relays angeben');
  return result;
}
function b64(a){let s='';for(const b of a)s+=String.fromCharCode(b);return btoa(s).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');}
function unb64(s){if(typeof s!=='string'||!/^[A-Za-z0-9_-]+$/.test(s))throw Error('Ungültige Kodierung');return Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));}
export function newIdentity(){const secret=generateSecretKey();return {secret:toHex(secret),pubkey:getPublicKey(secret)};}
export function checkIdentity(identity){return Boolean(identity&&hex64(identity.secret)&&hex64(identity.pubkey)&&getPublicKey(fromHex(identity.secret))===identity.pubkey);}
export async function makeRoom(host, secret=toHex(crypto.getRandomValues(new Uint8Array(32))),variant='chess',expectedPeer=null) {
  if(!hex64(host)||!hex64(secret)||!['chess','draughts'].includes(variant)||(expectedPeer!==null&&(!hex64(expectedPeer)||expectedPeer===host)))throw Error('Ungültige Einladung');
  const extended=variant!=='chess'||expectedPeer!==null;
  const topic=toHex(new Uint8Array(await crypto.subtle.digest('SHA-256',te.encode(extended?'chess-cafe-room-v2:'+host+':'+secret+':'+variant+':'+(expectedPeer||''):'chess-cafe-room-v1:'+host+':'+secret))));
  return {v:extended?2:1,host,secret,topic,...(extended?{variant,expectedPeer}:{})};
}
export async function rematchRoom(room,state){
  if(!state.rematch||!state.peer||!state.color||state.conflict)throw Error('Revanche nicht bestätigt');
  const secret=toHex(new Uint8Array(await crypto.subtle.digest('SHA-256',te.encode('chess-cafe-rematch-v1:'+room.secret+':'+state.head))));
  return makeRoom(state.peer,secret,variantOf(room),room.host);
}
// These labels are presentation metadata only, never identity or turn authority.
export function cleanLabel(value,max=60){
  return typeof value==='string'?value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/g,' ').trim().slice(0,max).trim():'';
}
const optionalLabel=(s,max)=>s===undefined||(typeof s==='string'&&s===cleanLabel(s,max));
export function inviteCode(room,relays=DEFAULT_RELAYS,title=''){return b64(te.encode(JSON.stringify({v:room.v,host:room.host,secret:room.secret,...(room.v===2?{variant:room.variant,expectedPeer:room.expectedPeer}:{}),relays:normalizeRelays(relays),title:cleanLabel(title)}))); }
export async function parseInvite(raw) {
  if(typeof raw!=='string'||raw.length>4096)throw Error('Ungültige Einladung');
  const value=raw.trim(); const marker=value.indexOf('#invite=');
  const code=marker>=0?value.slice(marker+8):value.startsWith('invite=')?value.slice(7):value;
  const obj=JSON.parse(td.decode(unb64(code)));
  if(![1,2].includes(obj.v)||obj.v===2&&!['chess','draughts'].includes(obj.variant))throw Error('Unbekannte Einladungsversion');
  return {...await makeRoom(obj.host,obj.secret,obj.v===2?obj.variant:'chess',obj.v===2?obj.expectedPeer??null:null),suggestedRelays:obj.relays===undefined?DEFAULT_RELAYS:normalizeRelays(obj.relays),title:cleanLabel(obj.title)};
}
const keyCache=new Map();
async function roomKey(room){
  if(!keyCache.has(room.topic))keyCache.set(room.topic,crypto.subtle.importKey('raw',fromHex(room.secret),{name:'AES-GCM'},false,['encrypt','decrypt']));
  return keyCache.get(room.topic);
}
const aad=(room,pubkey)=>te.encode('chess-cafe-event-v1:'+room.topic+':'+pubkey);
export function payloadShape(p, room){
  if(!p||p.v!==1||p.room!==room.topic)return false;
  if(p.t==='join')return optionalLabel(p.name,40)&&(p.features===undefined||p.features===1);
  if(p.t==='accept')return hex64(p.peer)&&p.peer!==room.host&&hex64(p.join)&&optionalLabel(p.name,40)&&optionalLabel(p.title,60)&&(p.features===undefined||p.features===1);
  if(p.t==='profile')return typeof p.name==='string'&&optionalLabel(p.name,40)&&Number.isSafeInteger(p.rev)&&p.rev>0;
  if(p.t==='capabilities')return p.features===1;
  if(p.t==='offer')return hex64(p.prev)&&ACTIONS.includes(p.action);
  if(p.t==='reply')return hex64(p.offer)&&typeof p.accept==='boolean';
  if(p.t==='move')return Number.isSafeInteger(p.n)&&p.n>0&&p.n<=MAX_EVENTS&&hex64(p.prev)&&sq(p.from)&&sq(p.to)&&
    (variantOf(room)==='draughts'?p.promotion===undefined&&Array.isArray(p.path)&&p.path.length>=1&&p.path.length<=12&&p.path.every(sq)&&p.path.at(-1)===p.to:p.path===undefined&&(p.promotion===undefined||['q','r','b','n'].includes(p.promotion)))&&typeof p.message==='string'&&p.message.length<=1000&&(p.image===undefined||validManifest(p.image));
  return false;
}
export async function signPayload(room,identity,fields) {
  if(!checkIdentity(identity))throw Error('Spieleridentität ungültig');
  const payload={...fields,v:1,room:room.topic};
  if(!payloadShape(payload,room))throw Error('Ungültiges Ereignis');
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const ct=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(room,identity.pubkey),tagLength:128},await roomKey(room),te.encode(JSON.stringify(payload))));
  return finalizeEvent({kind:KIND,created_at:Math.floor(Date.now()/1000),tags:[['x',room.topic]],content:'v1.'+b64(iv)+'.'+b64(ct)},fromHex(identity.secret));
}
export async function openEvent(room,event){
  // Never rely on the relay to verify authorship or content integrity.
  if(!event||event.kind!==KIND||!hex64(event.id)||!hex64(event.pubkey)||!hex128(event.sig)||!Number.isSafeInteger(event.created_at)||event.created_at<0||
    typeof event.content!=='string'||event.content.length>9000||!Array.isArray(event.tags)||event.tags.length!==1||
    !Array.isArray(event.tags[0])||event.tags[0].length!==2||event.tags[0][0]!=='x'||event.tags[0][1]!==room.topic)throw Error('Fremdes oder ungültiges Ereignis');
  // verifyEvent caches a boolean on the object; check a fresh canonical envelope each time.
  const clean={id:event.id,pubkey:event.pubkey,created_at:event.created_at,kind:event.kind,tags:[['x',room.topic]],content:event.content,sig:event.sig};
  if(!verifyEvent(clean))throw Error('Signatur ungültig');
  const parts=clean.content.split('.');
  if(parts.length!==3||parts[0]!=='v1')throw Error('Unbekannte Verschlüsselung');
  const iv=unb64(parts[1]);if(iv.length!==12)throw Error('Nonce ungültig');
  const ct=unb64(parts[2]);if(ct.length<16||ct.length>7000)throw Error('Daten ungültig');
  const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:aad(room,clean.pubkey),tagLength:128},await roomKey(room),ct);
  const payload=JSON.parse(td.decode(plain));
  if(!payloadShape(payload,room))throw Error('Payload ungültig');
  if(payload.t==='join'&&clean.pubkey===room.host)throw Error('Einladender kann nicht beitreten');
  if(payload.t==='accept'&&clean.pubkey!==room.host)throw Error('Nur Einladender kann annehmen');
  return {event:clean,payload};
}
export function project(room,decoded,me) {
  const values=Array.from(decoded.values());const joins=values.filter(x=>x.payload.t==='join'&&x.event.pubkey!==room.host&&(!room.expectedPeer||x.event.pubkey===room.expectedPeer)).sort((a,b)=>a.event.id.localeCompare(b.event.id));
  const byId=new Map(joins.map(x=>[x.event.id,x]));
  const accepts=values.filter(x=>x.payload.t==='accept'&&x.event.pubkey===room.host&&byId.get(x.payload.join)?.event.pubkey===x.payload.peer);
  const game=newGame(variantOf(room)), entries=[];
  const base={game,entries,joins,peer:null,accepted:false,head:null,conflict:false,color:me===room.host?'w':null,title:'',names:{w:'',b:''},profileRevs:{w:0,b:0},features:{w:false,b:false},imageFeatures:{w:false,b:false},imageSupport:false,controls:false,result:null,offers:[],rematch:false};
  // Conflicting signed acceptances or moves fail closed instead of silently rewriting history.
  if(accepts.length>1)return {...base,conflict:true};
  if(!accepts.length)return base;
  const accept=accepts[0],peer=accept.payload.peer;
  const color=me===room.host?'w':me===peer?'b':null;
  const names={w:cleanLabel(accept.payload.name,40),b:cleanLabel(byId.get(accept.payload.join)?.payload.name,40)},profileRevs={w:0,b:0};
  // Profile updates are signed metadata, independent of the move chain. Only the two bound authors count.
  const profiles=values.filter(x=>x.payload.t==='profile'&&(x.event.pubkey===room.host||x.event.pubkey===peer))
    .sort((a,b)=>a.payload.rev-b.payload.rev||a.event.id.localeCompare(b.event.id));
  for(const x of profiles){const c=x.event.pubkey===room.host?'w':'b';names[c]=x.payload.name;profileRevs[c]=x.payload.rev;}
  const title=cleanLabel(accept.payload.title);
  const features={w:accept.payload.features===1,b:byId.get(accept.payload.join)?.payload.features===1};
  for(const x of values)if(x.payload.t==='capabilities'){if(x.event.pubkey===room.host)features.w=true;else if(x.event.pubkey===peer)features.b=true;}
  const imageFeatures={w:accept.payload.images===true,b:byId.get(accept.payload.join)?.payload.images===true};
  for(const x of values)if(x.payload.t==='capabilities'&&x.payload.images===true){if(x.event.pubkey===room.host)imageFeatures.w=true;else if(x.event.pubkey===peer)imageFeatures.b=true;}
  const imageSupport=imageFeatures.w&&imageFeatures.b;
  const controls=features.w&&features.b;

  let head=accept.event.id;
  const moves=new Map();
  for(const x of values)if(x.payload.t==='move'){
    const list=moves.get(x.payload.prev)||[];list.push(x);moves.set(x.payload.prev,list);
  }
  let conflict=false,result=null,offers=[],rematch=false;
  while(!game.isGameOver()){
    if(controls){const end=endAt(values,head,room.host,peer);if(end.conflict){conflict=true;break;}if(end.result){result=end.result;break;}offers=end.offers;}
    const candidates=[];
    for(const x of moves.get(head)||[]){
      const p=x.payload,author=game.turn()==='w'?room.host:peer;
      if(x.event.pubkey!==author||p.n!==entries.length+1)continue;
      try{candidates.push({x,move:validMove(game,p.from,p.to,p.promotion,p.path)});}catch{}
    }
    if(!candidates.length)break;
    if(candidates.length>1){conflict=true;break;}
    const {x,move}=candidates[0];game.move({from:move.from,to:move.to,...(move.promotion?{promotion:move.promotion}:{}),...(move.path?{path:move.path}:{})});
    offers=[];head=x.event.id;entries.push({...move,message:x.payload.message,...(x.payload.image?{image:x.payload.image}:{}),id:head,at:x.event.created_at});
  }
  if(controls&&!conflict&&(result||game.isGameOver())){
    const rematches=offersAt(values,head,room.host,peer,a=>a==='rematch');
    rematch=rematches.some(o=>o.accepted);offers=rematch?[]:rematches.filter(o=>!o.closed);
  }
  return {game,entries,joins,peer,accepted:true,head,conflict,color,title,names,profileRevs,features,imageFeatures,imageSupport,controls,result,offers,rematch,incomingOffer:color&&!conflict?offers.find(o=>o.author!==me)?.id||null:null};

}
export function mayMove(state){return Boolean(state&&state.accepted&&!state.conflict&&state.color&&state.game.turn()===state.color&&!state.result&&!state.game.isGameOver());}
export function movePayload(state,from,to,promotion,message,path,image){
  if(!mayMove(state))throw Error('Du bist nicht am Zug');
  if(image!==undefined&&(!state.imageSupport||!validManifest(image)))throw Error('Image unavailable');
  const move=validMove(state.game,from,to,promotion,path);
  return {t:'move',n:state.entries.length+1,prev:state.head,from,to,...(move.promotion?{promotion:move.promotion}:{}),...(move.path?{path:move.path}:{}),message:String(message||'').trim().slice(0,1000),...(image?{image}:{})};
}
