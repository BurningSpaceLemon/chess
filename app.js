import { Chess } from './vendor/chess.js';
import { replay, validMove, squareFor, newGame, variantOf } from './game.js';
import { RELEASE } from './release.js';
import { DEFAULT_RELAYS, inviteCode, parseInvite, normalizeRelays, cleanLabel } from './protocol.js';
import { ROOM_PREFIX, DELETED_PREFIX, DELETE_CLEANUP_PREFIX, isDeleted, isArchived, isFinished, deleteRoom, RoomSession, identityFor, profileName, saveProfileName, listRooms, activeRoom, setActiveRoom, readRoom, createRoom, ensureRoom } from './room.js';
import { RelayMesh, RelayPool } from './relay.js';
import { ImageManager, preparePicture, savePicture } from './images.js';
import { detectLanguage, translate, deviceType, LANGS } from './i18n.js';
import { SETTINGS_KEY, TURN_PREFIX, defaults, readSettings, readTurn, observeTurn, dueTopics, notificationTag } from './notifications.js';

const $=id=>document.getElementById(id);
const STORE='chess.local.v1', DRAFT='chess.draft.v1';
const glyph={k:'♚',q:'♛',r:'♜',b:'♝',n:'♞',p:'♟'};
const pieceNames={k:'king',q:'queen',r:'rook',b:'bishop',n:'knight',p:'pawn'};
let lang='en',profile='';
try{lang=detectLanguage(localStorage);profile=profileName(localStorage);}catch{lang=detectLanguage(null);}
const t=(key,vars)=>translate(lang,key,vars);
const colorName=c=>t(c==='w'?'white':'black');
let localVariant='chess',localEntries=[],localGame=new Chess(),game=localGame,entries=localEntries;
const localTopic=()=>localVariant==='draughts'?'local-draughts':'';
const localStore=()=>localVariant==='draughts'?'chess.local.draughts.v1':STORE;
const isDraughts=()=>game.variant==='draughts';
let routeSelection=[],showFinalBoard=false;
let selection=null,pending=null,flip=false,storageError=false,busy=false;
const relayPool=new RelayPool(),savedSessions=new Map();
const imageDrafts=new Map();let imageRefresh=null;
const imageManager=new ImageManager(relayPool,task=>{if(session?.room.topic!==task.session.room.topic)return;if(!imageRefresh)imageRefresh=setTimeout(()=>{imageRefresh=null;renderChat();},250);});
let identity=null,session=null,mesh=null,roomStatus={total:0,connected:0,ready:0,failed:0},lastHead=null,lastRelays='';
let activeTab='games',noticeState=null,chatSignature='',chatTopic=null,offlineKey='preparing';
let installPrompt=null,installedThisSession=false;
let turnSettings={...defaults},turnSettingsBusy=false,badgeFailed=false,badgeTail=Promise.resolve();
try{turnSettings=readSettings(localStorage);}catch{}
const firstObservations=new WeakSet();
const systemAlerts=()=>('Notification' in window)&&('serviceWorker' in navigator);
const permission=()=>systemAlerts()?Notification.permission:'unsupported';
const nativeBadge=()=>typeof navigator.setAppBadge==='function'&&typeof navigator.clearAppBadge==='function';
const badgeRequiresPermission=()=>deviceType(navigator)==='ios';
function renderTurnSettings(){
  const allowed=permission()==='granted';
  $('alertSwitch').setAttribute('aria-checked',String(turnSettings.alerts&&allowed));
  $('badgeSwitch').setAttribute('aria-checked',String(turnSettings.badge));
  $('alertSwitch').disabled=turnSettingsBusy||!systemAlerts();
  $('badgeSwitch').disabled=turnSettingsBusy;
  $('turnAlertStatus').textContent=t(!systemAlerts()?'turnUnsupported':permission()==='denied'?'turnPermission':turnSettings.alerts&&allowed?'turnAlertOn':'turnAlertOff');
  $('turnBadgeStatus').textContent=t(!turnSettings.badge?'turnBadgeOff':!nativeBadge()||badgeFailed?'turnBadgeUnsupported':badgeRequiresPermission()&&!allowed?'turnPermission':'turnBadgeOn');
}
function refreshTurnBadge(){
  let due=[];try{due=dueTopics(localStorage,listRooms(localStorage).map(x=>x.room.topic));}catch{}
  const active=turnSettings.badge&&due.length>0;
  $('menuOpen').classList.toggle('turn-due',active);
  $('menuOpen').setAttribute('aria-label',t('menu')+(active?' · '+t('turnDue'):''));
  for(const button of document.querySelectorAll('#roomList [data-topic],#archiveList [data-topic]')){
    const marked=turnSettings.badge&&due.includes(button.dataset.topic);
    button.classList.toggle('turn-due',marked);
    if(marked)button.setAttribute('aria-label',button.textContent+' · '+t('turnDue'));
    else button.removeAttribute('aria-label');
  }
  $('archiveSection').classList.toggle('turn-due',turnSettings.badge&&[...$('archiveList').querySelectorAll('[data-topic]')].some(b=>due.includes(b.dataset.topic)));
  if(nativeBadge()){
    badgeTail=badgeTail.catch(()=>{}).then(async()=>{
      try{if(active&&(!badgeRequiresPermission()||permission()==='granted'))await navigator.setAppBadge();else await navigator.clearAppBadge();badgeFailed=false;}
      catch{badgeFailed=true;}
      renderTurnSettings();
    });
  }
}
async function clearTurnAlerts(topic=null){
  try{
    const reg=await navigator.serviceWorker.getRegistration();
    if(!reg?.getNotifications)return;
    for(const n of await reg.getNotifications(topic?{tag:notificationTag(topic)}:{})){
      if(n.tag.startsWith('chess-turn-')&&(!topic||!readTurn(localStorage,topic)?.due))n.close();
    }
  }catch{}
}
async function showTurnAlert(topic,head,action=null){
  if(!turnSettings.alerts||permission()!=='granted')return;
  try{
    const reg=await navigator.serviceWorker.getRegistration();
    const current=readTurn(localStorage,topic);
    if(!reg?.active||!readSettings(localStorage).alerts||permission()!=='granted'||!current?.due||current.head!==head||(action&&current.action!==action))return;
    await reg.showNotification('Chess',{body:t(action?'actionAlert':'turnNotificationBody'),icon:new URL('./icons/icon-192.png',location.href).href,tag:notificationTag(topic),data:{topic}});
  }catch{}
}
function trackTurn(s,baseline=false){
  try{
    const {next,alert}=observeTurn(localStorage,s.room.topic,s.state,{baseline});
    if(alert)void showTurnAlert(s.room.topic,next.head,next.action);
    if(!next.due)void clearTurnAlerts(s.room.topic);
  }catch{}
  refreshTurnBadge();
}
async function syncSavedRooms(){
  if(!identity)return;
  try{
    for(const entry of listRooms(localStorage)){
      try{await startSavedRoom(entry.room.topic);}catch{}
    }
  }catch{}
  refreshTurnBadge();
}
async function toggleTurnSetting(key){
  if(turnSettingsBusy)return;
  turnSettingsBusy=true;renderTurnSettings();
  try{
    const on=!(key==='alerts'?turnSettings.alerts&&permission()==='granted':turnSettings.badge);
    if(on&&(key==='alerts'||(key==='badge'&&nativeBadge()&&badgeRequiresPermission()))&&systemAlerts()&&permission()==='default'){
      // Request only from this explicit user action, before any other asynchronous work.
      try{await Notification.requestPermission();}catch{}
    }
    if(key==='alerts'&&on&&permission()!=='granted')turnSettings.alerts=false;
    else turnSettings[key]=on;
    localStorage.setItem(SETTINGS_KEY,JSON.stringify(turnSettings));
    if(!turnSettings.alerts)void clearTurnAlerts();
  }catch{}
  finally{turnSettingsBusy=false;renderTurnSettings();refreshTurnBadge();}
}
$('alertSwitch').addEventListener('click',()=>void toggleTurnSetting('alerts'));
$('badgeSwitch').addEventListener('click',()=>void toggleTurnSetting('badge'));

try{localEntries=JSON.parse(localStorage.getItem(STORE)||'[]');localGame=replay(localEntries);game=localGame;entries=localEntries;}catch{localEntries=[];localGame=new Chess();entries=localEntries;game=localGame;}
$('release').textContent=RELEASE.version+' · '+RELEASE.build;
$('profileName').value=profile;
function applyTranslations(){
  document.documentElement.lang=lang;document.title=t('appTitle');
  for(const el of document.querySelectorAll('[data-i18n]'))el.textContent=t(el.dataset.i18n);
  for(const el of document.querySelectorAll('[data-placeholder]'))el.placeholder=t(el.dataset.placeholder);
  for(const el of document.querySelectorAll('[data-label]'))el.setAttribute('aria-label',t(el.dataset.label));
  for(const el of document.querySelectorAll('[data-title]'))el.title=t(el.dataset.title);
  $('language').value=lang;$('offlineStatus').textContent=t(offlineKey);renderTurnSettings();refreshTurnBadge();
}
function showNotice(key=null,vars={},scope='auto'){noticeState=key?{key,vars,scope}:null;renderNotice();}
function renderNotice(){
  const isMenu=$('menuDialog').open;
  const message=noticeState?t(noticeState.key,noticeState.vars):'';
  const displayMenu=isMenu&&noticeState?.scope!=='play';
  $('menuNotice').textContent=displayMenu?message:'';$('menuNotice').hidden=!displayMenu||!message;
  const displayPlay=(!isMenu||noticeState?.scope==='play')&&noticeState?.scope!=='menu';
  $('notice').textContent=displayPlay?message:'';$('notice').hidden=!displayPlay||!message;
}
function errorKey(e){
  const msg=e?.message||'';
  if(msg==='Du bist nicht am Zug')return 'notYourTurn';
  if(msg.includes('Partie hat sich geändert'))return 'staleMove';
  if(msg.includes('Spieleridentität beschädigt'))return 'badIdentity';
  if(msg.includes('Partie gelöscht')||msg.includes('Partie nicht gefunden')||msg.includes('Spielraum nicht verfügbar'))return 'localUnavailable';
  if(msg.includes('Relay-Liste')||msg.includes('wss://')||msg.includes('1 bis 5')||msg.includes('Invalid URL'))return 'invalidRelays';
  return 'actionFailed';
}
const draftKey=()=>session?DRAFT+'.'+session.room.topic:localVariant==='draughts'?DRAFT+'.draughts':DRAFT;
function loadDraft(){try{$('message').value=localStorage.getItem(draftKey())||'';}catch{$('message').value='';}}
function saveDraft(){try{localStorage.setItem(draftKey(),$('message').value);}catch{storageError=true;}}
function persistLocal(){try{localStorage.setItem(localStore(),JSON.stringify(localEntries));saveDraft();}catch{storageError=true;}}
function canPlay(){return !busy&&!game.isGameOver()&&(!session||session.canPlay());}
function gameTitle(record=session?.record){return record?(cleanLabel(record.title)||t('privateGame')+' '+record.room.topic.slice(0,6)):t(localVariant==='draughts'?'localDraughts':'localGame');}
function playerName(c){
  if(!session)return colorName(c);
  const own=session.state.color===c;
  return (own?profile:session.state.names?.[c])||colorName(c);
}
function status(){
  const state=session?.state;
  if(state?.conflict)return t('conflict');
  if(state&&!state.accepted)return t(state.color==='w'?'waitGuest':'waitHost');
  if(state?.accepted&&!state.color)return t('inviteUsed');
  if(state?.result)return t(state.result==='draw'?'agreedDraw':state.result==='w'?'agreedWhite':'agreedBlack');
  if(game.isCheckmate())return t(isDraughts()?(game.turn()==='w'?'draughtsBlack':'draughtsWhite'):(game.turn()==='w'?'blackWins':'whiteWins'));
  if(game.isDraw())return t('draw');
  if(state&&state.color!==game.turn())return t('opponentTurn');
  if(busy)return t('busy');
  if(pending)return t('moveReady',pending);
  if(routeSelection.length)return t('continueJump');
  const turn=state?t('myTurn'):t('colorTurn',{color:colorName(game.turn())});
  return turn+' '+(game.inCheck()?t('check'):t(selection?'selectTarget':'selectPiece'));
}
function drawPlayer(position,color){
  const white=color==='w',owned=session?.state.color===color,name=playerName(color);
  $(position+'Avatar').textContent=white?'♔':'♚';
  $(position+'Avatar').className='avatar'+(white?'':' darkavatar');
  $(position+'Name').textContent=name;
  $(position+'Description').textContent=!session?t('localPlayer'):colorName(color)+' · '+t(owned?'you':session.state.accepted?'partner':'waitingPlayer');
  $(position+'Turn').hidden=game.turn()!==color||game.isGameOver()||Boolean(session&&(!session.state.accepted||session.state.conflict||session.state.result));
}
const currentImage=()=>session?imageDrafts.get(session.room.topic):null;
function renderImageComposer(){
  const s=session,d=currentImage(),available=Boolean(s?.state.accepted&&s.state.color&&s.state.imageSupport&&!s.state.conflict&&!s.state.result&&!game.isGameOver());
  $('imageComposer').hidden=!s?.state.accepted||!s.state.color||Boolean(s.state.result)||game.isGameOver();
  $('imageOptions').hidden=!available;
  $('attachImage').disabled=!available||!canPlay()||Boolean(d?.preparing);
  $('originalImage').disabled=!available||!canPlay()||Boolean(d?.preparing);
  $('originalImage').checked=Boolean(d?.original);
  $('imageDraft').hidden=!d?.url;
  $('imagePreview').src=d?.url||'';
  $('imageDraftSize').textContent=d?.blob?Math.max(1,Math.round(d.blob.size/1024))+' KB':'';
  $('removeImage').disabled=busy||Boolean(d?.preparing);
  $('imageStatus').textContent=d?.preparing?t('imagePreparing'):d?.error?t('imageFailed'):d?.blob?t('imageReady'):!s?.state.imageSupport?t('imageUpgrade'):'';
}
async function setImage(file,original=false){
  const s=session;if(!s||!canPlay()||!s.state.imageSupport)return;
  const topic=s.room.topic,old=imageDrafts.get(topic);
  if(old?.url)URL.revokeObjectURL(old.url);
  const draft={file,original,preparing:true};imageDrafts.set(topic,draft);renderImageComposer();updateSendButtons();
  try{const blob=await preparePicture(file,original);if(imageDrafts.get(topic)!==draft)return;draft.blob=blob;draft.url=URL.createObjectURL(blob);}
  catch{draft.error=true;}
  finally{draft.preparing=false;if(session===s){renderImageComposer();updateSendButtons();}}
}
$('attachImage').addEventListener('click',()=>{$('imageFile').value='';$('imageFile').click();});
$('imageFile').addEventListener('change',()=>{const f=$('imageFile').files?.[0];if(f)void setImage(f,$('originalImage').checked);});
$('originalImage').addEventListener('change',()=>{const d=currentImage();if(d?.file)void setImage(d.file,$('originalImage').checked);else if(session)imageDrafts.set(session.room.topic,{original:$('originalImage').checked});});
function clearImage(s){const d=imageDrafts.get(s.room.topic);if(d?.url)URL.revokeObjectURL(d.url);imageDrafts.delete(s.room.topic);}
$('removeImage').addEventListener('click',()=>{if(session){clearImage(session);renderImageComposer();updateSendButtons();}});
function openImage(url){$('fullImage').src=url;if(!$('imageDialog').open)$('imageDialog').showModal();}
$('closeImage').addEventListener('click',()=>$('imageDialog').close());
$('imageDialog').addEventListener('click',e=>{if(e.target===$('imageDialog'))$('imageDialog').close();});
$('imageDialog').addEventListener('close',()=>{$('fullImage').removeAttribute('src');});
function updateSendButtons(){
  const draft=currentImage(),allowed=canPlay()&&!draft?.preparing,hasMessage=Boolean($('message').value.trim());
  const label=t(draft?.blob?(hasMessage?'imageBoth':'imageOnly'):(hasMessage?'sendBoth':'sendMove'));
  $('send').textContent=label;$('quickSend').textContent=label;
  $('send').disabled=!allowed||!pending;$('quickSend').disabled=!allowed||!pending||pending.promotion;
  $('cancel').hidden=!pending&&!selection;$('cancel').disabled=busy;
  $('quickActions').hidden=!allowed||!pending||pending.promotion;
}
function draw(){
  const ended=Boolean(session&&isFinished(session.state)),collapse=ended&&!showFinalBoard;
  $('gamePanel').classList.toggle('finished-summary',collapse);
  $('gamePanel').parentElement.classList.toggle('archive-view',collapse);
  $('toggleFinalBoard').hidden=!ended;$('toggleFinalBoard').textContent=t(showFinalBoard?'hideFinalBoard':'showFinalBoard');
  $('composer').hidden=ended;
  const b=$('board'),last=entries.at(-1),allowed=canPlay(),draughts=isDraughts();
  const options=allowed&&selection?game.moves({square:selection,verbose:true}):[];
  const legal=draughts?options.filter(m=>routeSelection.every((sq,i)=>m.path[i]===sq)).map(m=>m.path[routeSelection.length]).filter(Boolean):options.map(m=>m.to);
  b.setAttribute('aria-label',t(draughts?'draughtsBoard':'board'));

  b.replaceChildren();
  for(let i=0;i<64;i++){
    const sq=squareFor(i,flip),p=game.get(sq),button=document.createElement('button');
    const row=Math.floor(i/8),col=i%8;
    button.className='square'+((row+col)%2?' dark':'')+(allowed?'':' locked')+(selection===sq?' selected':'')+(legal.includes(sq)?' legal':'')+(pending&&(pending.from===sq||pending.to===sq)?' pending':'')+(last&&(last.from===sq||last.to===sq)?' last':'')+(routeSelection.includes(sq)||pending?.path?.includes(sq)?' route':'');
    button.setAttribute('role','gridcell');button.setAttribute('aria-disabled',String(!allowed));
    button.setAttribute('aria-label',sq+(p?' '+colorName(p.color)+' '+t(draughts?(p.type==='k'?'checkerKing':'checkerMan'):pieceNames[p.type]):''));button.type='button';
    if(p){const piece=document.createElement('span');piece.className='piece '+(p.color==='w'?'whitepiece':'blackpiece');if(draughts){piece.classList.add('checker');piece.textContent=p.type==='k'?'♛':'';}else piece.textContent=glyph[p.type];button.append(piece);}
    if(row===7||col===0){const coord=document.createElement('span');coord.className='coord';coord.textContent=(col===0?sq[1]:'')+(row===7?sq[0]:'');button.append(coord);}
    button.addEventListener('click',()=>choose(sq));b.append(button);
  }
  $('status').textContent=status()+(storageError?' '+t('storageWarning'):'');
  $('message').disabled=!allowed;$('promotion').disabled=!allowed;$('promotionRow').hidden=!pending?.promotion;
  $('composerHint').textContent=t(session?.state?.accepted&&!session.canPlay()&&!session.state.result&&!game.isGameOver()?'messageWaiting':'moveRequired');
  $('reset').hidden=Boolean(session);$('reset').disabled=busy;
  drawPlayer('top',flip?'w':'b');drawPlayer('bottom',flip?'b':'w');updateSendButtons();renderActions();renderImageComposer();
  for(const id of ['createRoom','openInvite','joinRoom','saveRelays','retryRelay','saveProfile','gameName','profileName','pasteInvite','gameVariant'])$(id).disabled=busy;
  for(const el of document.querySelectorAll('#roomList button,#archiveList button'))el.disabled=busy;
  $('archiveCurrent').disabled=busy;
}
$('toggleFinalBoard').addEventListener('click',()=>{showFinalBoard=!showFinalBoard;draw();});
const actionKeys={draw:'Draw',resign:'Resign',rematch:'Rematch'};
function renderActions(){
  const st=session?.state,allowed=Boolean(st?.accepted&&st.color&&!st.conflict),ended=Boolean(st?.result||game.isGameOver());
  $('gameActions').hidden=!allowed;$('controlUpgrade').hidden=!allowed||st.controls;
  const incoming=allowed&&st.controls?st.offers.find(o=>o.author!==identity.pubkey):null;
  const own=allowed&&st.controls?st.offers.find(o=>o.author===identity.pubkey):null;
  for(const [id,kind] of [['offerDraw','draw'],['offerResign','resign'],['offerRematch','rematch']]){
    const button=$(id);button.hidden=!allowed||!st.controls||st.rematch||((kind==='rematch')!==ended);
    button.disabled=busy||Boolean(own)||Boolean(incoming);
  }
  const candidate=allowed&&st.rematch?savedSessions.get(session.room.topic)?.rematchTopic:null;
  const next=candidate&&!isDeleted(localStorage,candidate)?candidate:null;
  $('actionPanel').hidden=!allowed||!(incoming||own||st.rematch);
  $('actionText').textContent=incoming?t('request'+actionKeys[incoming.action]):own?t('waitAction'):st?.rematch?t(next?'rematchReady':candidate?'rematchDeleted':'rematchPreparing'):'';
  $('actionAccept').hidden=!incoming;$('actionReject').hidden=!incoming;$('openRematch').hidden=!next;
  for(const id of ['actionAccept','actionReject','openRematch'])$(id).disabled=busy;
}
for(const [id,action] of [['offerDraw','draw'],['offerResign','resign'],['offerRematch','rematch']])$(id).addEventListener('click',()=>{
  const s=session,head=s?.state.head;if(!s||!confirm(t('confirm'+actionKeys[action])))return;
  void operation(async()=>{await s.offer(head,action);closeMenu();});
});
for(const [id,accept] of [['actionAccept',true],['actionReject',false]])$(id).addEventListener('click',()=>{
  const s=session,offer=s?.state.offers.find(o=>o.author!==identity.pubkey);
  if(s&&offer)void operation(()=>s.respond(offer.id,accept));
});
$('openRematch').addEventListener('click',()=>{const topic=session&&savedSessions.get(session.room.topic)?.rematchTopic;if(topic)void operation(()=>switchRoom(topic));});
function choose(sq){
  if(!canPlay())return;
  if(pending){pending=null;selection=null;routeSelection=[];}
  if(isDraughts()){
    const candidates=selection?game.moves({square:selection,verbose:true}).filter(m=>routeSelection.every((p,i)=>m.path[i]===p)&&m.path[routeSelection.length]===sq):[];
    if(candidates.length){
      routeSelection.push(sq);
      const full=candidates.find(m=>m.path.length===routeSelection.length);
      if(full){pending={from:selection,to:full.to,path:[...full.path],promotion:false};selection=null;routeSelection=[];}
    }else if(!routeSelection.length){selection=game.get(sq)?.color===game.turn()&&game.moves({square:sq}).length?sq:null;}
    draw();return;
  }
  const options=selection?game.moves({square:selection,verbose:true}).filter(m=>m.to===sq):[];
  if(options.length){pending={from:selection,to:sq,promotion:options.some(m=>m.promotion)};selection=null;$('promotion').value='q';}
  else selection=game.get(sq)?.color===game.turn()?sq:null;
  draw();
}
function renderChat(){
  const h=$('history'),topic=session?.room.topic||localTopic()||'local';
  const messages=entries.filter(e=>(typeof e.message==='string'&&e.message.trim())||e.image);
  const shown=messages.map(e=>{
    const own=session?session.state.color===e.color:e.color==='w';
    const delivered=session&&own&&e.id&&session.record?(session.record.receipts[e.id]||[]).some(url=>session.record.relays.includes(url)):null;
    const view=e.image&&session?imageManager.view(session.room,e.image):null;
    return {image:e.image||null,imageView:view?{url:view.url,status:view.status,done:view.done,active:view.active,source:view.source}:null,text:e.message,own,name:playerName(e.color),at:e.at,delivery:delivered===null?null:delivered?'savedRelay':'queue'};
  });
  const signature=JSON.stringify([topic,lang,shown]);
  if(signature===chatSignature)return;
  const bottom=h.scrollHeight-h.scrollTop-h.clientHeight<50||topic!==chatTopic;
  const oldScroll=h.scrollTop;chatSignature=signature;chatTopic=topic;h.replaceChildren();
  if(!shown.length){const p=document.createElement('p');p.className='empty';p.textContent=t('noMessages');h.append(p);}
  for(const msg of shown){
    const row=document.createElement('div');row.className='chat-row'+(msg.own?' own':'');
    const bubble=document.createElement('div');bubble.className='bubble';
    if(msg.text){const text=document.createElement('div');text.textContent=msg.text;bubble.append(text);}
    if(msg.image){
      const v=msg.imageView,room=session?.room;
      if(v?.url){const button=document.createElement('button'),img=document.createElement('img');button.type='button';button.className='chat-image-button';button.setAttribute('aria-label',t('imageAlt'));img.className='chat-image';img.src=v.url;img.alt=t('imageAlt');img.loading='lazy';button.append(img);button.addEventListener('click',()=>openImage(v.url));bubble.append(button);}
      const progress=document.createElement('div');progress.className='image-progress';
      const n=Math.floor(100*(v?.done||0)/msg.image.count),line=document.createElement('span');
      line.textContent=t(v?.status==='complete'?(v.source?'imageStored':'imageReceived'):v?.status==='sending'?'imageSending':v?.status==='receiving'?'imageReceiving':v?.status==='error'?'imageError':'imageQueued',{n});
      progress.append(line);
      if(v?.status!=='complete'){const bar=document.createElement('progress');bar.max=100;bar.value=n;bar.setAttribute('aria-label',line.textContent);progress.append(bar);}
      if(room&&v&&(v.status==='error'||v.status==='queued'||v.status==='complete'&&v.source)){const retry=document.createElement('button');retry.type='button';retry.className='quiet';retry.textContent=t(v.status==='complete'?'imageResend':'imageRetry');retry.disabled=v.active;retry.addEventListener('click',()=>void imageManager.retry(room,msg.image).catch(()=>{}));progress.append(retry);}
      bubble.append(progress);
    }
    const meta=document.createElement('div');meta.className='message-meta';
    const name=document.createElement('span');name.className='message-name';name.textContent=msg.name;meta.append(name);
    if(Number.isFinite(msg.at)&&msg.at>0&&msg.at<8640000000000){const time=document.createElement('span');time.textContent=new Intl.DateTimeFormat(lang,{hour:'2-digit',minute:'2-digit'}).format(new Date(msg.at*1000));meta.append(time);}
    if(msg.delivery){const delivery=document.createElement('span');delivery.className='message-status';delivery.textContent=t(msg.delivery);meta.append(delivery);}
    row.append(bubble,meta);h.append(row);
  }
  h.scrollTop=bottom?h.scrollHeight:oldScroll;
}
function inviteLink(){
  if(!session||session.room.expectedPeer||session.identity.pubkey!==session.room.host||!session.record)return '';
  const url=new URL('./',location.href);url.hash='invite='+inviteCode(session.room,session.record.relays,session.record.title);return url.href;
}
function connectivity(){
  const net=$('network'),isOnline=navigator.onLine;
  const connected=!session||roomStatus.connected>0;
  net.classList.toggle('offline',!isOnline);net.classList.toggle('waiting',isOnline&&!connected);
  $('networkText').textContent=isOnline?(connected?t('online'):t('relayNothing')):t('offline');
  net.title=isOnline?(session?t(roomStatus.connected?'relayConnected':'relayNothing',roomStatus):t('online')):t('offline');
  net.setAttribute('aria-label',net.title);
}
function updateRelayStatus(){
  connectivity();if(!session)return;
  const {connected,total,failed}=roomStatus,{pending}=session.delivery();
  $('relayStatus').textContent=(connected?t('relayConnected',{connected,total}):t('relayNothing'))+(failed?' · '+t('relayIssue'):'')+(pending?' · '+t('queued',{n:pending}):'');
}
function renderRoom(){
  $('activeTitle').textContent=gameTitle();$('activeTitle').title=gameTitle();
  $('roomPanel').hidden=!session;$('archiveCurrent').hidden=!session||isArchived(session.record);$('relayPanel').hidden=!session;
  $('chatPrivacy').textContent=t(session?'encrypted':'local');
  if(!session?.record){connectivity();return;}
  const state=session.state,host=identity.pubkey===session.room.host;
  $('roomRole').textContent=state.accepted&&!state.color?t('unavailable'):t('yourColor',{color:colorName(host?'w':'b')});
  $('roomInfo').textContent=t(state.conflict?'gameConflict':state.accepted?(state.color?'accepted':'alreadyTaken'):host?'hostWaiting':'guestWaiting');
  $('invitePanel').hidden=!host||state.accepted||state.conflict||Boolean(session.room.expectedPeer);
  $('inviteLink').value=host&&!state.accepted?inviteLink():'';
  const relayString=session.record.relays.join('\n');
  if(relayString!==lastRelays){lastRelays=relayString;$('relayUrls').value=relayString;}
  updateRelayStatus();
}
function makeRoomButton(title,detail,topic,current){
  const button=document.createElement('button');button.type='button';button.className='room-item'+(topic===current?' active':'');button.dataset.topic=topic;button.disabled=busy;
  if(topic===current)button.setAttribute('aria-current','true');
  const div=document.createElement('div'),strong=document.createElement('strong'),small=document.createElement('small'),arrow=document.createElement('span');
  strong.textContent=title;small.textContent=detail;div.append(strong,small);arrow.className='room-chevron';arrow.textContent='›';arrow.setAttribute('aria-hidden','true');button.append(div,arrow);
  button.addEventListener('click',()=>void operation(async()=>{if(topic!==current)await switchRoom(topic);closeMenu();}));
  return button;
}
function renderRoomList(){
  const div=$('roomList'),archive=$('archiveList'),current=session?.room.topic||localTopic();
  archive.replaceChildren();let archived=0;
  div.replaceChildren(makeRoomButton(t('localGame'),t('local')+' · '+t('chessVariant'),'',current),makeRoomButton(t('localDraughts'),t('local')+' · '+t('draughtsVariant'),'local-draughts',current));
  try{
    for(const entry of listRooms(localStorage)){
      const color=colorName(identity?.pubkey===entry.room.host?'w':'b'),title=entry.title||t('privateGame')+' '+entry.room.topic.slice(0,6);
      const topic=entry.room.topic,detail=t(variantOf(entry.room)==='draughts'?'draughtsVariant':'chessVariant')+' · '+color;
      const s=savedSessions.get(topic)?.s, finished=entry.finished||isFinished(s?.state);
      const button=makeRoomButton(title,detail+' · '+(finished?t('completedGame'):entry.archived?t('hiddenGame'):topic.slice(0,6)),topic,current);
      if(!entry.archived&&!finished){div.append(button);continue;}
      archived++;
      const item=document.createElement('div'),actions=document.createElement('div');item.className='archive-item';actions.className='archive-actions';item.append(button,actions);
      const action=(key,fn)=>{const b=document.createElement('button');b.type='button';b.className='quiet';b.textContent=t(key);b.disabled=busy;b.addEventListener('click',fn);actions.append(b);};
      if(!finished)action('restoreGame',()=>void operation(async()=>{const {s}=await startSavedRoom(topic);await s.setArchived(false);renderRoomList();renderRoom();}));
      action('deleteGame',()=>{if(confirm(t(finished?'confirmDelete':'confirmDeleteActive',{title})))void operation(()=>removeArchived(topic));});
      archive.append(item);
    }
  }catch{storageError=true;}
  $('archiveCount').textContent=String(archived);
  if(!archived){const p=document.createElement('p');p.className='muted';p.textContent=t('archiveEmpty');archive.append(p);}
  refreshTurnBadge();
}
$('archiveCurrent').addEventListener('click',()=>void operation(async()=>{
  if(!session)return;await session.setArchived(true);$('archiveSection').open=true;await switchRoom('');showNotice('archivedNotice',{},'menu');
}));
function detachRoom(topic){
  const entry=savedSessions.get(topic);
  if(entry){entry.s.close();entry.mesh.close();clearImage(entry.s);savedSessions.delete(topic);}
  if(session?.room.topic===topic){closeSession();return switchRoom('',true);}
  renderRoomList();return Promise.resolve();
}
async function purgeDeletedImages(topic){
  if(!isDeleted(localStorage,topic))return;
  await imageManager.forgetRoom(topic);
  localStorage.removeItem(DELETE_CLEANUP_PREFIX+topic);
}
async function resumeDeletedCleanup(){
  const topics=[];for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k?.startsWith(DELETE_CLEANUP_PREFIX))topics.push(k.slice(DELETE_CLEANUP_PREFIX.length));}
  for(const topic of topics)try{await purgeDeletedImages(topic);}catch{}
}
async function removeArchived(topic){
  await deleteRoom(localStorage,topic);
  await detachRoom(topic);
  void clearTurnAlerts(topic);
  await purgeDeletedImages(topic);
  renderRoomList();showNotice('deletedNotice',{},'menu');
}
function configureRoom(entry){
  if(!entry?.s.record)return;
  const s=entry.s,finished=s.state.rematch&&s.delivery().pending===0;
  // Keep finished games listening for rematch offers until a rematch is accepted.
  const urls=finished&&session!==s?[]:s.record.relays;
  const signature=urls.join('\n');
  if(entry.signature!==signature){entry.signature=signature;entry.mesh.configure(urls);}
}
function onSessionChange(s){
  const entry=savedSessions.get(s.room.topic);
  if(entry?.s!==s||isDeleted(localStorage,s.room.topic))return;
  trackTurn(s,!firstObservations.has(s));firstObservations.add(s);imageManager.track(s);
  configureRoom(entry);
  if(s.state.rematch&&s.state.color&&!entry.rematchTask&&!entry.rematchTopic){
    entry.rematchTask=s.prepareRematch().then(async room=>{if(room){entry.rematchTopic=room.topic;if(!isDeleted(localStorage,room.topic))await startSavedRoom(room.topic);renderRoomList();if(session===s)draw();}}).catch(()=>{entry.rematchTopic=null;}).finally(()=>{entry.rematchTask=null;});
  }
  if(session!==s){renderRoomList();return;}
  const state=s.state;
  if(state.accepted&&noticeState?.key==='gameCreated')showNotice('partnerReady',{},'menu');
  if(state.head!==lastHead||!s.canPlay()){selection=null;pending=null;routeSelection=[];}
  lastHead=state.head;game=state.game;entries=state.entries;renderRoom();renderRoomList();renderChat();draw();
}
async function startSavedRoom(topic){
  const existing=savedSessions.get(topic);
  if(existing){await existing.ready;return existing;}
  const record=readRoom(localStorage,topic);if(!record)throw Error('Partie nicht gefunden');
  const s=new RoomSession(localStorage,record.room,identity,{onChange:onSessionChange,onError:e=>{if(session===s)showNotice(errorKey(e));}});
  const entry={s,mesh:null,status:{total:0,connected:0,ready:0,failed:0},signature:null,ready:null};
  entry.mesh=new RelayMesh(s,{pool:relayPool,onStatus:value=>{entry.status=value;if(session===s){roomStatus=value;updateRelayStatus();}}});
  savedSessions.set(topic,entry);
  entry.ready=s.start().catch(e=>{entry.mesh.close();s.close();savedSessions.delete(topic);throw e;});
  await entry.ready;return entry;
}
function closeSession(){
  const old=session;mesh=null;session=null;lastHead=null;lastRelays='';roomStatus={total:0,connected:0,ready:0,failed:0};
  if(old)configureRoom(savedSessions.get(old.room.topic));
}
async function switchRoom(topic,skipDraft=false){
  if(!skipDraft)saveDraft();showFinalBoard=false;closeSession();pending=null;selection=null;routeSelection=[];showNotice();
  if(!topic||topic==='local-draughts'){
    localVariant=topic==='local-draughts'?'draughts':'chess';
    try{localEntries=JSON.parse(localStorage.getItem(localStore())||'[]');localGame=replay(localEntries,localVariant);}catch{localEntries=[];localGame=newGame(localVariant);}
    game=localGame;entries=localEntries;flip=false;try{setActiveRoom(localStorage,localTopic());}catch{}
    loadDraft();renderRoomList();renderRoom();renderChat();draw();return;
  }
  try{
    identity??=await identityFor(localStorage);
    const entry=await startSavedRoom(topic);
    const s=entry.s;session=s;mesh=entry.mesh;roomStatus=entry.status;flip=identity.pubkey!==s.room.host;
    setActiveRoom(localStorage,topic);loadDraft();onSessionChange(s);
  }catch(e){closeSession();game=localGame;entries=localEntries;flip=false;loadDraft();renderRoomList();renderRoom();renderChat();draw();throw e;}
}
async function operation(fn){
  if(busy)return;busy=true;draw();
  try{await fn();}catch(e){showNotice(errorKey(e));}
  finally{busy=false;draw();}
}
function setTab(tab){
  activeTab=tab;
  for(const el of document.querySelectorAll('[data-tab]')){const active=el.dataset.tab===tab;el.classList.toggle('active',active);el.setAttribute('aria-pressed',String(active));}
  for(const name of ['games','profile','app'])$('tab-'+name).hidden=name!==tab;
  $('identity').textContent=identity?identity.pubkey.slice(0,12)+'…':t('identityWait');
  if(tab==='app'){renderInstall();renderTurnSettings();}
}
function openMenu(tab='games'){
  setTab(tab);renderRoomList();renderRoom();
  if(!$('menuDialog').open)$('menuDialog').showModal();
  $('menuOpen').setAttribute('aria-expanded','true');renderNotice();
}
function closeMenu(){
  if($('menuDialog').open)$('menuDialog').close();
  $('menuOpen').setAttribute('aria-expanded','false');
  if(noticeState?.scope==='menu')showNotice();else renderNotice();
}
$('menuOpen').addEventListener('click',()=>openMenu(activeTab));
$('roomTitle').addEventListener('click',()=>openMenu('games'));
$('brand').addEventListener('click',()=>openMenu('profile'));
$('menuClose').addEventListener('click',closeMenu);
$('menuDialog').addEventListener('click',e=>{if(e.target===$('menuDialog'))closeMenu();});
$('menuDialog').addEventListener('close',()=>{$('menuOpen').setAttribute('aria-expanded','false');if(noticeState?.scope==='menu')showNotice();else renderNotice();});
for(const el of document.querySelectorAll('[data-tab]'))el.addEventListener('click',()=>setTab(el.dataset.tab));
async function join(raw){
  let invited;try{invited=await parseInvite(raw);}catch{showNotice('invalidInvite');return false;}
  identity??=await identityFor(localStorage);
  const existing=readRoom(localStorage,invited.topic);
  let relays=invited.suggestedRelays;
  if(!existing&&relays.some(url=>!DEFAULT_RELAYS.includes(url))&&!confirm(t('customRelays',{urls:relays.join('\n')})))relays=DEFAULT_RELAYS;
  const room=await ensureRoom(localStorage,invited,relays,invited.title);
  await switchRoom(room.topic);
  $('joinForm').hidden=true;$('pasteInvite').value='';
  if(location.hash.startsWith('#invite=')){const clean=new URL(location.href);clean.hash='';window.history.replaceState(null,'',clean);}
  closeMenu();return true;
}
$('createRoom').addEventListener('click',()=>operation(async()=>{
  identity??=await identityFor(localStorage);
  const title=cleanLabel($('gameName').value)||t('newRoomDefault')+' '+new Intl.DateTimeFormat(lang,{day:'2-digit',month:'2-digit'}).format(new Date());
  const room=await createRoom(localStorage,identity,session?.record?.relays||DEFAULT_RELAYS,title,$('gameVariant').value);await switchRoom(room.topic);
  $('joinForm').hidden=true;$('gameName').value='';showNotice('gameCreated',{},'menu');
  $('invitePanel').scrollIntoView({block:'nearest'});
}));
$('gameVariant').addEventListener('change',()=>{$('variantHint').hidden=$('gameVariant').value!=='draughts';});
$('gameName').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();$('createRoom').click();}});
$('openInvite').addEventListener('click',()=>{$('joinForm').hidden=!$('joinForm').hidden;if(!$('joinForm').hidden)$('pasteInvite').focus();});
$('joinRoom').addEventListener('click',()=>operation(()=>join($('pasteInvite').value)));
$('pasteInvite').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();void operation(()=>join($('pasteInvite').value));}});
async function copyInvite(){
  const link=inviteLink();if(!link)return;
  try{await navigator.clipboard.writeText(link);showNotice('linkCopied',{},'menu');}
  catch{$('inviteLink').focus();$('inviteLink').select();try{if(document.execCommand('copy')){showNotice('linkCopied',{},'menu');return;}}catch{}showNotice('linkSelected',{},'menu');}
}
$('copyInvite').addEventListener('click',()=>void copyInvite());
$('shareInvite').addEventListener('click',async()=>{
  const link=inviteLink();if(!link)return;
  if(navigator.share){try{await navigator.share({title:t('shareTitle'),text:t('shareGame'),url:link});showNotice('shareComplete',{},'menu');return;}catch(e){if(e.name==='AbortError')return;}}
  await copyInvite();
});
$('saveProfile').addEventListener('click',()=>operation(async()=>{
  profile=saveProfileName(localStorage,$('profileName').value);$('profileName').value=profile;
  await Promise.allSettled([...savedSessions.values()].map(({s})=>s.setProfile(profile)));
  showNotice('nameSaved',{},'menu');renderChat();draw();
}));
$('profileName').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();$('saveProfile').click();}});
$('language').addEventListener('change',()=>{
  const selected=$('language').value;if(!LANGS.includes(selected))return;
  lang=selected;try{localStorage.setItem('chess.language.v1',lang);}catch{}
  applyTranslations();setTab(activeTab);renderRoomList();renderRoom();renderChat();renderInstall();renderNotice();draw();
});
$('saveRelays').addEventListener('click',()=>operation(async()=>{
  if(!session)return;const urls=normalizeRelays($('relayUrls').value.split(/\r?\n/));await session.changeRelays(urls);showNotice('relaysUpdated',{},'menu');
}));
$('retryRelay').addEventListener('click',()=>operation(async()=>{
  if(!session)return;await session.clearReceipts();mesh?.reconnect();showNotice('syncStarted',{},'menu');
}));
function submitMove(){
  if(!pending||!canPlay()||currentImage()?.preparing)return;
  const move=pending,message=$('message').value.trim().slice(0,1000),promotion=move.promotion?$('promotion').value:undefined,s=session,expectedHead=s?.state.head;
  void operation(async()=>{
    if(s){const draft=currentImage();if(draft?.blob&&!draft.manifest){draft.manifest=await savePicture(s.room,draft.blob);}await s.send(expectedHead,move.from,move.to,promotion,message,move.path,draft?.manifest);clearImage(s);}
    else{const legal=validMove(localGame,move.from,move.to,promotion,move.path);localGame.move({from:legal.from,to:legal.to,...(legal.promotion?{promotion:legal.promotion}:{}),...(legal.path?{path:legal.path}:{})});localEntries.push({...legal,message,at:Math.floor(Date.now()/1000)});game=localGame;entries=localEntries;}
    $('message').value='';pending=null;selection=null;
    if(s)saveDraft();else persistLocal();
    showNotice();renderChat();
  });
}
$('send').addEventListener('click',submitMove);$('quickSend').addEventListener('click',submitMove);
function cancelSelection(){pending=null;selection=null;routeSelection=[];draw();}
$('cancel').addEventListener('click',cancelSelection);$('quickCancel').addEventListener('click',cancelSelection);
$('flip').addEventListener('click',()=>{flip=!flip;draw();});
$('message').addEventListener('input',()=>{saveDraft();updateSendButtons();});
$('reset').addEventListener('click',()=>{
  if(session||localEntries.length&&!confirm(t('resetConfirm')))return;
  localGame=newGame(localVariant);localEntries=[];game=localGame;entries=localEntries;pending=null;selection=null;routeSelection=[];$('message').value='';persistLocal();renderChat();draw();closeMenu();
});
window.addEventListener('online',()=>{connectivity();relayPool.reconnect();void syncSavedRooms();});
window.addEventListener('offline',connectivity);
window.addEventListener('storage',e=>{
  if(e.key?.startsWith(DELETED_PREFIX)&&e.newValue==='1'){
    const topic=e.key.slice(DELETED_PREFIX.length);void detachRoom(topic).catch(()=>{});void purgeDeletedImages(topic).catch(()=>{});void clearTurnAlerts(topic);
  }
  if(e.key?.startsWith(ROOM_PREFIX)){const topic=e.key.slice(ROOM_PREFIX.length),entry=savedSessions.get(topic);if(!e.newValue){void detachRoom(topic).catch(()=>{});}else if(entry)void entry.s.refresh().catch(()=>{});else if(identity&&e.newValue)void startSavedRoom(topic).catch(()=>{});renderRoomList();}
  if(e.key===SETTINGS_KEY){turnSettings=readSettings(localStorage);renderTurnSettings();refreshTurnBadge();}
  if(e.key?.startsWith(TURN_PREFIX))refreshTurnBadge();
  if(e.key==='chess.profile.v1'){profile=profileName(localStorage);$('profileName').value=profile;for(const {s} of savedSessions.values())void s.setProfile(profile).catch(()=>{});draw();renderChat();}
});
function requestedGame(){
  const match=location.hash.match(/^#game=([a-f0-9]{64})$/);
  if(!match)return '';
  const clean=new URL(location.href);clean.hash='';window.history.replaceState(null,'',clean);
  try{return readRoom(localStorage,match[1])?match[1]:'';}catch{return '';}
}
window.addEventListener('hashchange',()=>{if(location.hash.startsWith('#invite='))void operation(()=>join(location.hash));else{const topic=requestedGame();if(topic)void operation(()=>switchRoom(topic));}});
if('serviceWorker' in navigator)navigator.serviceWorker.addEventListener('message',e=>{
  if(e.data?.type==='OPEN_GAME'&&/^[a-f0-9]{64}$/.test(e.data.topic)){
    try{if(readRoom(localStorage,e.data.topic)&&session?.room.topic!==e.data.topic)void operation(async()=>{await switchRoom(e.data.topic);closeMenu();});}catch{}
  }
});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){renderTurnSettings();refreshTurnBadge();for(const {s} of savedSessions.values())void s.refresh().catch(()=>{});void syncSavedRooms();}});

// PWA installation: browsers require an explicit user gesture; show the correct native path.
function standalone(){return Boolean(installedThisSession||window.matchMedia('(display-mode: standalone)').matches||navigator.standalone);}
function renderInstall(){
  const device=deviceType(navigator),installed=standalone();
  $('deviceType').textContent=t(device);
  $('install').textContent=t(installed?'installed':installPrompt?'installButton':'installHelp');
  $('install').disabled=installed;
  $('installHint').textContent=installed?t('installedHint'):installPrompt?t('installNative'):t('installManual');
  $('installGuideText').textContent=t(device+'Hint');
  $('installExtra').hidden=device!=='ios';$('installExtra').textContent=t('iosLinkHint');
  if(installed||installPrompt)$('installGuide').hidden=true;
}
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();installPrompt=e;renderInstall();});
$('install').addEventListener('click',async()=>{
  if(standalone())return;
  if(installPrompt){const prompt=installPrompt;installPrompt=null;try{await prompt.prompt();await prompt.userChoice;}catch{}renderInstall();return;}
  $('installGuide').hidden=!$('installGuide').hidden;
});
window.addEventListener('appinstalled',()=>{installedThisSession=true;installPrompt=null;renderInstall();});
window.matchMedia('(display-mode: standalone)').addEventListener?.('change',renderInstall);
applyTranslations();connectivity();loadDraft();renderRoom();renderRoomList();renderChat();renderInstall();draw();
void operation(async()=>{
  try{identity=await identityFor(localStorage);if(location.hash.startsWith('#invite=')){await join(location.hash);}else{renderRoomList();const topic=requestedGame()||activeRoom(localStorage);if(topic)await switchRoom(topic);}await syncSavedRooms();void resumeDeletedCleanup();}
  catch(e){showNotice('secureContext');}
});
// Installability and updates remain independent of relay connectivity.
function setOfflineKey(key){offlineKey=key;$('offlineStatus').textContent=t(key);}
if('serviceWorker' in navigator){
  let worker=null,refreshing=false;
  navigator.serviceWorker.addEventListener('controllerchange',()=>{if(!refreshing&&worker){refreshing=true;location.reload();}});
  navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).then(reg=>{
    navigator.serviceWorker.ready.then(()=>setOfflineKey('ready'));
    const offer=()=>{if(reg.waiting&&navigator.serviceWorker.controller){worker=reg.waiting;$('update').hidden=false;}};
    offer();reg.addEventListener('updatefound',()=>reg.installing?.addEventListener('statechange',offer));
    $('reload').onclick=()=>worker?.postMessage({type:'SKIP_WAITING'});
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')void reg.update().catch(()=>{});});
  }).catch(()=>setOfflineKey('unavailableOffline'));
}else setOfflineKey('unavailableOffline');
