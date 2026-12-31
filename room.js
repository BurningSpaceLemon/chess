import { DEFAULT_RELAYS, MAX_EVENTS, makeRoom, normalizeRelays, newIdentity, checkIdentity, openEvent, signPayload, project, movePayload, mayMove, cleanLabel, rematchRoom } from './protocol.js';

const PREFIX='chess.room.v1.', IDENTITY='chess.identity.v1', ACTIVE='chess.activeRoom.v1', PROFILE='chess.profile.v1';
export const ROOM_PREFIX=PREFIX;
export const DELETED_PREFIX='chess.deleted-room.v1.';
export const DELETE_CLEANUP_PREFIX='chess.deleted-cleanup.v1.';
export const isDeleted=(storage,topic)=>storage.getItem(DELETED_PREFIX+topic)==='1';
export const isArchived=record=>Boolean(record?.archived||record?.finished);
export const isFinished=state=>Boolean(state?.result||state?.game?.isGameOver());
export async function deleteRoom(storage,topic){
  return lock(PREFIX+topic,async()=>{
    const r=readRoom(storage,topic);
    if(!r||!isArchived(r))throw Error('Partie nicht archiviert');
    storage.setItem(DELETE_CLEANUP_PREFIX+topic,'1');
    storage.setItem(DELETED_PREFIX+topic,'1');
    storage.removeItem(PREFIX+topic);
    storage.removeItem('chess.draft.v1.'+topic);
    storage.removeItem('chess.turn-state.v1.'+topic);
    if(activeRoom(storage)===topic)setActiveRoom(storage,'');
  });
}
const lock=async(name,fn)=>globalThis.navigator?.locks?.request ? navigator.locks.request(name,fn) : fn();
export async function identityFor(storage){
  return lock(IDENTITY,async()=>{
    const raw=storage.getItem(IDENTITY);
    if(raw){const identity=JSON.parse(raw);if(!checkIdentity(identity))throw Error('Spieleridentität beschädigt');return identity;}
    const identity=newIdentity();storage.setItem(IDENTITY,JSON.stringify(identity));return identity;
  });
}
export function profileName(storage){return cleanLabel(storage.getItem(PROFILE),40);}
export function saveProfileName(storage,name){const clean=cleanLabel(name,40);storage.setItem(PROFILE,clean);return clean;}
export function listRooms(storage){
  const list=[];
  for(let i=0;i<storage.length;i++){
    const key=storage.key(i);
    if(!key?.startsWith(PREFIX))continue;
    try{const r=JSON.parse(storage.getItem(key));if(r.room.topic===key.slice(PREFIX.length)&&!isDeleted(storage,r.room.topic))list.push({room:r.room,created:r.created||0,relays:r.relays,title:cleanLabel(r.title),archived:isArchived(r),finished:r.finished===true});}catch{}
  }
  return list.sort((a,b)=>b.created-a.created);
}
// Legacy practice data is deliberately untouched until the user confirms cleanup.
export const LEGACY_PRACTICE_KEYS=Object.freeze(['chess.local.v1','chess.local.draughts.v1','chess.draft.v1','chess.draft.v1.draughts']);
export function hasLegacyPractice(storage){return LEGACY_PRACTICE_KEYS.some(key=>storage.getItem(key)!==null);}
export function clearLegacyPractice(storage){for(const key of LEGACY_PRACTICE_KEYS)storage.removeItem(key);}
export function nextActiveRoom(storage){return listRooms(storage).find(record=>!record.archived)?.room.topic||'';}
export function rememberedPrivateRoom(storage){
  const topic=activeRoom(storage);
  return /^[a-f0-9]{64}$/.test(topic)&&readRoom(storage,topic)?topic:nextActiveRoom(storage);
}
export function activeRoom(storage){return storage.getItem(ACTIVE)||'';}
export function setActiveRoom(storage,topic){if(topic)storage.setItem(ACTIVE,topic);else storage.removeItem(ACTIVE);}
export function readRoom(storage,topic){const raw=isDeleted(storage,topic)?null:storage.getItem(PREFIX+topic);return raw?JSON.parse(raw):null;}
export async function createRoom(storage,identity,relays=DEFAULT_RELAYS,title='',variant='chess'){
  const room=await makeRoom(identity.pubkey,undefined,variant);
  storage.setItem(PREFIX+room.topic,JSON.stringify({room,title:cleanLabel(title),created:Date.now(),relays:normalizeRelays(relays),events:{},receipts:{}}));
  return room;
}
export async function ensureRoom(storage,room,relays=DEFAULT_RELAYS,title=room.title||''){
  const canonical=await makeRoom(room.host,room.secret,room.variant||'chess',room.expectedPeer||null);
  if(canonical.topic!==room.topic)throw Error('Einladung ungültig');
  return lock(PREFIX+room.topic,async()=>{
    if(isDeleted(storage,room.topic))throw Error('Partie gelöscht');
    const existing=readRoom(storage,room.topic);
    if(existing)return existing.room;
    storage.setItem(PREFIX+room.topic,JSON.stringify({room:canonical,title:cleanLabel(title),created:Date.now(),relays:normalizeRelays(relays),events:{},receipts:{}}));
    return canonical;
  });
}
export class RoomSession {
  constructor(storage,room,identity,{onChange=()=>{},onError=()=>{}}={}){
    this.storage=storage;this.room=room;this.identity=identity;this.onChange=onChange;this.onError=onError; this.profile=profileName(storage);
    this.decoded=new Map();this.record=null;this.state=project(room,this.decoded,identity.pubkey);this.tail=Promise.resolve();this.closed=false;
  }
  async load(){
    const record=readRoom(this.storage,this.room.topic);
    if(!record||record.room.host!==this.room.host||record.room.secret!==this.room.secret)throw Error('Spielraum nicht verfügbar');
    for(const id of this.decoded.keys())if(!Object.hasOwn(record.events,id))this.decoded.delete(id);
    for(const [id,event] of Object.entries(record.events)){
      if(this.decoded.has(id))continue;
      try{const opened=await openEvent(this.room,event);if(opened.event.id===id)this.decoded.set(id,opened);}catch{}
    }
    this.record=record;
    this.state=project(this.room,this.decoded,this.identity.pubkey);
  }
  save(){
    this.storage.setItem(PREFIX+this.room.topic,JSON.stringify(this.record));
  }
  refreshState(){this.state=project(this.room,this.decoded,this.identity.pubkey);}
  transact(fn){
    const run=this.tail.then(()=>lock(PREFIX+this.room.topic,async()=>{
      if(this.closed)return;
      // Re-read durable state under the per-room lock, including other tabs' writes.
      try{
        await this.load();
        let changed=await fn()||false;
        if(this.state.title&&this.record.title!==this.state.title){this.record.title=this.state.title;changed=true;}
        const finished=isFinished(this.state);
        if(Boolean(this.record.finished)!==finished){this.record.finished=finished;changed=true;}
        if(changed)this.save();
        this.refreshState();
        if(!this.closed)this.onChange(this);
        return changed;
      }catch(e){
        // A failed storage write must not leave an unsaved signed move eligible for transmission.
        this.record=null;this.decoded.clear();this.state=project(this.room,this.decoded,this.identity.pubkey);
        try{await this.load();}catch{}
        if(!this.closed)this.onChange(this);
        throw e;
      }
    }));
    this.tail=run.catch(e=>{if(!this.closed)this.onError(e);});
    return run;
  }
  async addSigned(fields){
    if(Object.keys(this.record.events).length>=MAX_EVENTS)throw Error('Partie hat das Speicherlimit erreicht');
    const event=await signPayload(this.room,this.identity,fields), opened=await openEvent(this.room,event);
    this.record.events[event.id]=opened.event;this.decoded.set(event.id,opened);
    this.refreshState();return event;
  }
  async handshake(){
    if(this.state.conflict)return false;
    const values=Array.from(this.decoded.values());
    if(this.identity.pubkey===this.room.host){
      // A host never creates a second acceptance, even if a join arrives out of order.
      if(values.some(x=>x.payload.t==='accept'&&x.event.pubkey===this.room.host))return false;
      const join=this.state.joins[0];
      if(join){await this.addSigned({t:'accept',peer:join.event.pubkey,join:join.event.id,features:1,images:true,...(this.profile?{name:this.profile}:{}),...(this.record.title?{title:cleanLabel(this.record.title)}:{})});return true;}
    }else if(!this.state.accepted&&!values.some(x=>x.payload.t==='join'&&x.event.pubkey===this.identity.pubkey)){
      await this.addSigned({t:'join',features:1,images:true,...(this.profile?{name:this.profile}:{})});return true;
    }
    return false;
  }
  async reconcile(){
    const joined=await this.handshake();
    const st=this.state;
    let changed=joined;
    if(st.accepted&&!st.conflict&&st.color&&(!st.features[st.color]||!st.imageFeatures[st.color])){await this.addSigned({t:'capabilities',features:1,images:true});changed=true;}
    if(st.accepted&&!st.conflict&&st.color&&st.names[st.color]!==this.profile){
      await this.addSigned({t:'profile',name:this.profile,rev:st.profileRevs[st.color]+1});
      return true;
    }
    return changed;
  }
  start(){return this.transact(()=>this.reconcile());}
  refresh(){this.profile=profileName(this.storage);return this.transact(()=>this.reconcile());}
  setProfile(name){this.profile=cleanLabel(name,40);return this.transact(()=>this.reconcile());}
  receive(event,relay){
    return this.transact(async()=>{
      if(!event||typeof event.id!=='string')return false;
      if(this.decoded.has(event.id))return this.markReceipt(event.id,relay); // Known verified signed event.
      let opened;try{opened=await openEvent(this.room,event);}catch{return false;}
      const {payload}=opened;
      if(Object.keys(this.record.events).length>=MAX_EVENTS)return false;
      // A bound game ignores outsiders. Before the handshake allow out-of-order ciphertext.
      if(this.state.accepted&&opened.event.pubkey!==this.room.host&&opened.event.pubkey!==this.state.peer)return false;
      if(payload.t==='join'&&this.state.joins.length>=32)return false;
      this.decoded.set(opened.event.id,opened);
      this.record.events[opened.event.id]=opened.event;
      this.markReceipt(opened.event.id,relay);
      this.refreshState();await this.reconcile();return true;
    });
  }
  markReceipt(id,relay){
    if(!this.decoded.has(id)||typeof relay!=='string'||!this.record.relays.includes(relay))return false;
    const urls=this.record.receipts[id]||[];
    if(urls.includes(relay))return false;
    this.record.receipts[id]=[...urls,relay];return true;
  }
  ack(id,url){return this.transact(()=>this.markReceipt(id,url));}
  send(expectedHead,from,to,promotion,message,path,image){
    return this.transact(async()=>{
      if(this.state.head!==expectedHead)throw Error('Partie hat sich geändert. Bitte Zug erneut auswählen.');
      const fields=movePayload(this.state,from,to,promotion,message,path,image);
      await this.addSigned(fields);return true;
    });
  }
  offer(expectedHead,action){
    return this.transact(async()=>{
      const st=this.state,ended=Boolean(st.result||st.game.isGameOver());
      if(st.head!==expectedHead||!st.controls||!st.color||st.conflict||st.rematch||!['draw','resign','rematch'].includes(action)||(action==='rematch')!==ended||st.offers.some(o=>o.author===this.identity.pubkey&&o.action===action))throw Error('Aktion nicht verfügbar');
      await this.addSigned({t:'offer',prev:st.head,action});return true;
    });
  }
  respond(offer,accept){
    return this.transact(async()=>{
      const st=this.state,request=st.offers.find(o=>o.id===offer&&o.author!==this.identity.pubkey);
      if(!st.controls||!st.color||st.conflict||!request||typeof accept!=='boolean')throw Error('Aktion nicht verfügbar');
      await this.addSigned({t:'reply',offer,accept});return true;
    });
  }
  async prepareRematch(){
    const st=this.state;if(!st.rematch||!st.color||st.conflict||!this.record)return null;
    const room=await rematchRoom(this.room,st);
    if(isDeleted(this.storage,room.topic))return room; // The UI can show that the derived rematch was deleted locally.
    const title=cleanLabel((this.record.title||'').slice(0,55)+' ↻');
    return ensureRoom(this.storage,room,this.record.relays,title);
  }
  setArchived(archived){return this.transact(()=>{if(!archived&&isFinished(this.state))return false;this.record.archived=Boolean(archived);return true;});}
  changeRelays(relays){return this.transact(()=>{this.record.relays=normalizeRelays(relays);return true;});}
  clearReceipts(){return this.transact(()=>{this.record.receipts={};return true;});}
  outgoing(url){
    if(!this.record)return [];
    return Array.from(this.decoded.values()).map(x=>x.event).filter(e=>!(this.record.receipts[e.id]||[]).includes(url));
  }
  delivery(){
    const own=Array.from(this.decoded.values()).filter(x=>x.event.pubkey===this.identity.pubkey);
    const pending=own.filter(x=>!(this.record?.receipts[x.event.id]||[]).some(url=>this.record.relays.includes(url))).length;
    return {own:own.length,pending};
  }
  canPlay(){return mayMove(this.state);}
  close(){this.closed=true;}
}
