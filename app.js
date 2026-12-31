import { Chess } from './vendor/chess.js';
import { replay, validMove, squareFor } from './game.js';
import { RELEASE } from './release.js';
import { DEFAULT_RELAYS, inviteCode, parseInvite, normalizeRelays } from './protocol.js';
import { ROOM_PREFIX, RoomSession, identityFor, listRooms, activeRoom, setActiveRoom, readRoom, createRoom, ensureRoom } from './room.js';
import { RelayMesh } from './relay.js';

const $=id=>document.getElementById(id);
const STORE='chess.local.v1', DRAFT='chess.draft.v1';
const glyph={k:'♚',q:'♛',r:'♜',b:'♝',n:'♞',p:'♟'};
const pieceNames={k:'König',q:'Dame',r:'Turm',b:'Läufer',n:'Springer',p:'Bauer'};
let localEntries=[],localGame=new Chess(),game=localGame,entries=localEntries;
let selection=null,pending=null,flip=false,storageError=false,busy=false;
let identity=null,session=null,mesh=null,roomStatus={total:0,connected:0,ready:0,failed:0},lastHead=null,lastRelays='';
try{localEntries=JSON.parse(localStorage.getItem(STORE)||'[]');localGame=replay(localEntries);game=localGame;entries=localEntries;}catch{localEntries=[];localGame=new Chess();entries=localEntries;game=localGame;}
$('release').textContent=RELEASE.version+' · '+RELEASE.build;
const notice=text=>{$('notice').textContent=text||'';$('notice').hidden=!text;};
const draftKey=()=>session?DRAFT+'.'+session.room.topic:DRAFT;
function loadDraft(){try{$('message').value=localStorage.getItem(draftKey())||'';}catch{$('message').value='';}}
function saveDraft(){try{localStorage.setItem(draftKey(),$('message').value);}catch{storageError=true;}}
function persistLocal(){try{localStorage.setItem(STORE,JSON.stringify(localEntries));saveDraft();}catch{storageError=true;}}
function onlineState(){return session?.state;}
function canPlay(){return !busy&&!game.isGameOver()&&(!session||session.canPlay());}
function status(){
  const state=onlineState();
  if(state?.conflict)return 'Widersprüchliche signierte Züge oder Einladungen. Partie angehalten.';
  if(state&&!state.accepted)return state.color==='w'?'Warte auf deinen Spielpartner. Teile dafür die Einladung.':'Einladung angenommen. Warte auf die Bestätigung von Weiß.';
  if(state?.accepted&&!state.color)return 'Diese Einladung wurde bereits von einem anderen Spieler angenommen.';
  if(game.isCheckmate())return 'Schachmatt. '+(game.turn()==='w'?'Schwarz':'Weiß')+' gewinnt.';
  if(game.isDraw())return 'Remis. Die Partie ist beendet.';
  if(state&&state.color!==game.turn())return 'Dein Gegenüber ist am Zug.';
  if(busy)return 'Bitte kurz warten…';
  if(pending)return pending.from+' → '+pending.to+' · Nachricht ergänzen oder Zug bestätigen.';
  return (state?'Du bist am Zug.':(game.turn()==='w'?'Weiß':'Schwarz')+' ist am Zug.')+(game.inCheck()?' Schach!':' Wähle eine Figur.');
}
function drawPlayer(position,color){
  const white=color==='w',name=white?'Weiß':'Schwarz';
  const owned=session?.state.color===color;
  $(position+'Avatar').textContent=white?'♔':'♚';
  $(position+'Avatar').className='avatar'+(white?'':' darkavatar');
  $(position+'Name').textContent=name+(owned?' · Du':'');
  $(position+'Description').textContent=!session?'Lokaler Spieler':owned?'Dieses Gerät':session.state.accepted?'Spielpartner':'Wartet auf Einladung';
  $(position+'Turn').hidden=game.turn()!==color||game.isGameOver()||Boolean(session&&(!session.state.accepted||session.state.conflict));
}
function draw(){
  const b=$('board'),last=entries.at(-1),allowed=canPlay();
  const legal=allowed&&selection?game.moves({square:selection,verbose:true}).map(m=>m.to):[];
  b.replaceChildren();
  for(let i=0;i<64;i++){
    const sq=squareFor(i,flip),p=game.get(sq),button=document.createElement('button');
    const row=Math.floor(i/8),col=i%8;
    button.className='square'+((row+col)%2?' dark':'')+(allowed?'':' locked')+(selection===sq?' selected':'')+(legal.includes(sq)?' legal':'')+(pending&&(pending.from===sq||pending.to===sq)?' pending':'')+(last&&(last.from===sq||last.to===sq)?' last':'');
    button.setAttribute('role','gridcell');button.setAttribute('aria-disabled',String(!allowed));
    button.setAttribute('aria-label',sq+(p?' '+(p.color==='w'?'Weiß ':'Schwarz ')+pieceNames[p.type]:''));button.type='button';
    if(p){const piece=document.createElement('span');piece.className='piece '+(p.color==='w'?'whitepiece':'blackpiece');piece.textContent=glyph[p.type];button.append(piece);}
    if(row===7||col===0){const coord=document.createElement('span');coord.className='coord';coord.textContent=(col===0?sq[1]:'')+(row===7?sq[0]:'');button.append(coord);}
    button.addEventListener('click',()=>choose(sq));b.append(button);
  }
  $('status').textContent=status()+(storageError?' Lokale Speicherung nicht verfügbar.':'');
  $('message').disabled=!allowed;$('promotion').disabled=!allowed;
  $('send').disabled=!allowed||!pending;$('cancel').disabled=busy||!pending&&!selection;
  $('promotionRow').hidden=!pending?.promotion;
  $('reset').hidden=Boolean(session);
  $('composerHint').textContent=session?'Dein Zug und die optionale Nachricht werden gemeinsam verschlüsselt, signiert und bei Bedarf offline vorgemerkt.':'Text wird nur zusammen mit einem legalen Zug gespeichert.';
  drawPlayer('top',flip?'w':'b');drawPlayer('bottom',flip?'b':'w');
  for(const id of ['rooms','createRoom','openInvite','joinRoom','saveRelays','retryRelay'])$(id).disabled=busy;
}
function choose(sq){
  if(!canPlay())return;
  if(pending){pending=null;selection=null;}
  const options=selection?game.moves({square:selection,verbose:true}).filter(m=>m.to===sq):[];
  if(options.length){pending={from:selection,to:sq,promotion:options.some(m=>m.promotion)};selection=null;$('promotion').value='q';}
  else selection=game.get(sq)?.color===game.turn()?sq:null;
  draw();
}
function renderHistory(){
  const h=$('history');h.replaceChildren();
  if(!entries.length){const p=document.createElement('p');p.className='empty';p.textContent='Noch keine Züge. Weiß beginnt.';h.append(p);}
  entries.forEach((e,i)=>{
    const div=document.createElement('div'),head=document.createElement('strong');div.className='entry';
    head.textContent=(Math.floor(i/2)+1)+(i%2?'… ':'. ')+e.san;
    div.append(head);
    if(e.message){const p=document.createElement('p');p.textContent=e.message;div.append(p);}
    if(session&&session.state.color===e.color&&e.id){
      const label=document.createElement('small');label.className='muted';
      label.textContent=(session.record?.receipts[e.id]||[]).some(url=>session.record.relays.includes(url))?' · Am Relay gespeichert':' · Wartet auf Relay';
      div.append(label);
    }
    h.append(div);
  });
  $('count').textContent=entries.length+' '+(entries.length===1?'Zug':'Züge');h.scrollTop=h.scrollHeight;
}
function inviteLink(){
  if(!session||session.identity.pubkey!==session.room.host||!session.record)return '';
  const url=new URL('./',location.href);url.hash='invite='+inviteCode(session.room,session.record.relays);return url.href;
}
function updateRelayStatus(){
  if(!session)return;
  const {connected,total,ready,failed}=roomStatus,{pending}=session.delivery();
  $('relayStatus').textContent=(connected?connected+'/'+total+' Relays verbunden · '+ready+' abonniert':'Kein Relay verbunden')+(failed?' · Relay-Problem':'')+(pending?' · '+pending+' in Warteschlange':'');
}
function renderRoom(){
  $('roomPanel').hidden=!session;
  $('modeBadge').textContent=session?'Private Partie':'Lokale Partie';
  if(!session?.record)return;
  const state=session.state,host=identity.pubkey===session.room.host;
  $('roomRole').textContent=host?'Du spielst Weiß':state.accepted&&!state.color?'Einladung nicht verfügbar':'Du spielst Schwarz';
  $('roomInfo').textContent=(state.conflict?'Konflikt – Partie angehalten':state.accepted?(state.color?'Spielpartner bestätigt':'Bereits angenommen'):host?'Einladung bereit – wartet auf Beitritt':'Beitritt vorgemerkt')+' · ID '+identity.pubkey.slice(0,8)+'…';
  $('invitePanel').hidden=!host||state.accepted||state.conflict;
  if(host&&!state.accepted)$('inviteLink').value=inviteLink();else $('inviteLink').value='';
  const relayString=session.record.relays.join('\n');
  if(relayString!==lastRelays){lastRelays=relayString;$('relayUrls').value=relayString;mesh?.configure(session.record.relays);}
  updateRelayStatus();
}
function renderRoomList(){
  const select=$('rooms'),current=session?.room.topic||'';
  select.replaceChildren(new Option('Lokale Partie',''));
  try{
    for(const entry of listRooms(localStorage)){
      const color=identity?.pubkey===entry.room.host?'Weiß':'Schwarz';
      const name='Privat · '+color+' · '+entry.room.topic.slice(0,6);
      select.append(new Option(name,entry.room.topic));
    }
  }catch{storageError=true;}
  select.value=current;
}
function onSessionChange(s){
  if(session!==s)return;
  const state=s.state;
  if(state.accepted&&$('notice').textContent.startsWith('Einladung erstellt'))notice('Spielpartner bestätigt. Die Partie ist bereit.');
  if(state.head!==lastHead||!s.canPlay()){selection=null;pending=null;}
  lastHead=state.head;game=state.game;entries=state.entries;renderRoom();renderHistory();draw();
}
function closeSession(){mesh?.close();session?.close();mesh=null;session=null;lastHead=null;lastRelays='';roomStatus={total:0,connected:0,ready:0,failed:0};}
async function switchRoom(topic){
  saveDraft();closeSession();pending=null;selection=null;notice('');
  if(!topic){
    game=localGame;entries=localEntries;flip=false;try{setActiveRoom(localStorage,'');}catch{}
    loadDraft();renderRoomList();renderRoom();renderHistory();draw();return;
  }
  try{
    identity??=await identityFor(localStorage);
    const record=readRoom(localStorage,topic);if(!record)throw Error('Partie nicht gefunden');
    const s=new RoomSession(localStorage,record.room,identity,{onChange:onSessionChange,onError:e=>{if(session===s)notice(e.message||'Synchronisation fehlgeschlagen');}});
    session=s;flip=identity.pubkey!==record.room.host;
    mesh=new RelayMesh(s,{onStatus:value=>{if(session===s){roomStatus=value;updateRelayStatus();}}});
    await s.start();if(session!==s)return;
    setActiveRoom(localStorage,topic);loadDraft();renderRoomList();renderRoom();renderHistory();draw();
  }catch(e){closeSession();game=localGame;entries=localEntries;flip=false;loadDraft();renderRoomList();renderRoom();renderHistory();draw();throw e;}
}
async function operation(fn){
  if(busy)return;busy=true;draw();
  try{await fn();}catch(e){notice(e?.message||'Aktion fehlgeschlagen');}
  finally{busy=false;draw();}
}
async function join(raw){
  const invited=await parseInvite(raw);
  identity??=await identityFor(localStorage);
  const existing=readRoom(localStorage,invited.topic);
  let relays=invited.suggestedRelays;
  if(!existing&&relays.some(url=>!DEFAULT_RELAYS.includes(url))&&
     !confirm('Diese Einladung verwendet zusätzliche Relays:\n'+relays.join('\n')+'\n\nMit diesen Relays verbinden?')){
    relays=DEFAULT_RELAYS;
  }
  const room=await ensureRoom(localStorage,invited,relays);
  await switchRoom(room.topic);
  $('joinForm').hidden=true;$('pasteInvite').value='';
  if(location.hash.startsWith('#invite=')){const clean=new URL(location.href);clean.hash='';window.history.replaceState(null,'',clean);}
}
$('rooms').addEventListener('change',()=>operation(()=>switchRoom($('rooms').value)));
$('createRoom').addEventListener('click',()=>operation(async()=>{
  identity??=await identityFor(localStorage);
  const room=await createRoom(localStorage,identity,session?.record?.relays||DEFAULT_RELAYS);await switchRoom(room.topic);$('joinForm').hidden=true;notice('Einladung erstellt. Du kannst den Link jetzt teilen.');
}));
$('openInvite').addEventListener('click',()=>{$('joinForm').hidden=!$('joinForm').hidden;if(!$('joinForm').hidden)$('pasteInvite').focus();});
$('joinRoom').addEventListener('click',()=>operation(()=>join($('pasteInvite').value)));
$('pasteInvite').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();void operation(()=>join($('pasteInvite').value));}});
async function copyInvite(){
  const link=inviteLink();if(!link)return;
  try{await navigator.clipboard.writeText(link);notice('Einladungslink kopiert.');}
  catch{$('inviteLink').focus();$('inviteLink').select();try{if(document.execCommand('copy')){notice('Einladungslink kopiert.');return;}}catch{}notice('Link ist markiert. Du kannst ihn manuell kopieren.');}
}
$('copyInvite').addEventListener('click',()=>void copyInvite());
$('shareInvite').addEventListener('click',async()=>{
  const link=inviteLink();if(!link)return;
  if(navigator.share){try{await navigator.share({title:'Chess – privates Spiel',text:'Lass uns eine Partie Schach spielen.',url:link});notice('Teilen abgeschlossen.');return;}catch(e){if(e.name==='AbortError')return;}}
  await copyInvite();
});
$('saveRelays').addEventListener('click',()=>operation(async()=>{
  if(!session)return;const s=session,urls=normalizeRelays($('relayUrls').value.split(/\r?\n/));await s.changeRelays(urls);notice('Relays aktualisiert. Gesicherte Ereignisse werden weiter synchronisiert.');
}));
$('retryRelay').addEventListener('click',()=>operation(async()=>{
  if(!session)return;await session.clearReceipts();mesh?.reconnect();notice('Neu synchronisieren: gespeicherte Ereignisse bleiben erhalten.');
}));
$('send').addEventListener('click',()=>{
  if(!pending||!canPlay())return;
  const move=pending,message=$('message').value.trim().slice(0,1000),promotion=move.promotion?$('promotion').value:undefined,s=session,expectedHead=s?.state.head;
  void operation(async()=>{
    if(s){await s.send(expectedHead,move.from,move.to,promotion,message);}
    else{const legal=validMove(localGame,move.from,move.to,promotion);localGame.move({from:legal.from,to:legal.to,...(legal.promotion?{promotion:legal.promotion}:{})});localEntries.push({...legal,message});game=localGame;entries=localEntries;}
    $('message').value='';pending=null;selection=null;
    if(s){saveDraft();notice('Zug gespeichert. Relay-Übertragung erfolgt automatisch.');}else persistLocal();
    renderHistory();
  });
});
$('cancel').addEventListener('click',()=>{pending=null;selection=null;draw();});
$('flip').addEventListener('click',()=>{flip=!flip;draw();});
$('message').addEventListener('input',saveDraft);
$('reset').addEventListener('click',()=>{
  if(session||localEntries.length&&!confirm('Diese lokale Partie wirklich zurücksetzen?'))return;
  localGame=new Chess();localEntries=[];game=localGame;entries=localEntries;pending=null;selection=null;$('message').value='';persistLocal();renderHistory();draw();
});
function connectivity(){
  $('network').textContent=navigator.onLine?'Online':'Offline';$('network').classList.toggle('offline',!navigator.onLine);
}
window.addEventListener('online',()=>{connectivity();mesh?.reconnect();});
window.addEventListener('offline',connectivity);
window.addEventListener('storage',e=>{if(session&&e.key===ROOM_PREFIX+session.room.topic)void session.refresh().catch(()=>{});if(e.key?.startsWith(ROOM_PREFIX))renderRoomList();});
window.addEventListener('hashchange',()=>{if(location.hash.startsWith('#invite='))void operation(()=>join(location.hash));});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&session)void session.refresh().catch(()=>{});});
connectivity();loadDraft();renderRoom();renderHistory();draw();
void operation(async()=>{
  // The local game survives a denied storage/crypto permission. Online rooms require durable identity.
  if(location.hash.startsWith('#invite=')){await join(location.hash);return;}
  try{identity=await identityFor(localStorage);renderRoomList();const topic=activeRoom(localStorage);if(topic)await switchRoom(topic);}
  catch(e){notice('Private Spiele benötigen sicheren Kontext und lokalen Speicher. '+(e.message||''));}
});

// Installability and updates remain independent of relay connectivity.
let installPrompt;
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();installPrompt=e;$('install').hidden=false;});
$('install').addEventListener('click',async()=>{if(!installPrompt)return;await installPrompt.prompt();installPrompt=null;$('install').hidden=true;});
window.addEventListener('appinstalled',()=>$('install').hidden=true);
if('serviceWorker' in navigator){
  let worker=null,refreshing=false;
  navigator.serviceWorker.addEventListener('controllerchange',()=>{if(!refreshing&&worker){refreshing=true;location.reload();}});
  navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).then(reg=>{
    navigator.serviceWorker.ready.then(()=>{$('offlineStatus').textContent='Offline-App bereit';});
    const offer=()=>{if(reg.waiting&&navigator.serviceWorker.controller){worker=reg.waiting;$('update').hidden=false;}};
    offer();reg.addEventListener('updatefound',()=>reg.installing?.addEventListener('statechange',offer));
    $('reload').onclick=()=>worker?.postMessage({type:'SKIP_WAITING'});
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')void reg.update().catch(()=>{});});
  }).catch(()=>{$('offlineStatus').textContent='Offline-Installation nicht verfügbar';});
}else $('offlineStatus').textContent='Offline-Installation nicht verfügbar';
