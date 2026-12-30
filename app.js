import { Chess } from './vendor/chess.js';
import { replay, validMove, squareFor } from './game.js';
import { RELEASE } from './release.js';

const $ = id => document.getElementById(id);
const STORE = 'chess.local.v1', DRAFT = 'chess.draft.v1';
const glyph = {k:'♚',q:'♛',r:'♜',b:'♝',n:'♞',p:'♟'};
let entries = [], game = new Chess(), selection = null, pending = null, flip = false;
let storageError = false;
try {
  entries = JSON.parse(localStorage.getItem(STORE) || '[]');
  game = replay(entries);
} catch { entries = []; game = new Chess(); }
try { $('message').value = localStorage.getItem(DRAFT) || ''; } catch {}
$('release').textContent = RELEASE.version+' · '+RELEASE.build;
function persist() {
  try { localStorage.setItem(STORE,JSON.stringify(entries));localStorage.setItem(DRAFT,$('message').value); }
  catch { storageError=true; }
}
function status() {
  if(game.isCheckmate()) return 'Schachmatt. '+(game.turn()==='w'?'Schwarz':'Weiß')+' gewinnt.';
  if(game.isDraw()) return 'Remis. Die Partie ist beendet.';
  if(pending)return pending.from+' → '+pending.to+' · Nachricht ergänzen oder Zug bestätigen.';
  return (game.turn()==='w'?'Weiß':'Schwarz')+' ist am Zug.'+(game.inCheck()?' Schach!':' Wähle eine Figur.');
}
function draw() {
  const b=$('board'), last=entries.at(-1), legal=selection?game.moves({square:selection,verbose:true}).map(m=>m.to):[];
  b.replaceChildren();
  for(let i=0;i<64;i++){
    const sq=squareFor(i,flip), p=game.get(sq), button=document.createElement('button');
    const row=Math.floor(i/8),col=i%8;
    button.className='square'+((row+col)%2?' dark':'')+(selection===sq?' selected':'')+(legal.includes(sq)?' legal':'')+(pending&&(pending.from===sq||pending.to===sq)?' pending':'')+(last&&(last.from===sq||last.to===sq)?' last':'');
    button.setAttribute('role','gridcell');button.setAttribute('aria-label',sq+(p?' '+(p.color==='w'?'Weiß ':'Schwarz ')+({k:'König',q:'Dame',r:'Turm',b:'Läufer',n:'Springer',p:'Bauer'}[p.type]):''));button.type='button';
    if(p){const piece=document.createElement('span');piece.className='piece '+(p.color==='w'?'whitepiece':'blackpiece');piece.textContent=glyph[p.type];button.append(piece);}
    if(row===7||col===0){const coord=document.createElement('span');coord.className='coord';coord.textContent=(col===0?sq[1]:'')+(row===7?sq[0]:'');button.append(coord);}
    button.addEventListener('click',()=>choose(sq));b.append(button);
  }
  $('status').textContent=status()+(storageError?' Lokale Speicherung nicht verfügbar.':'');
  $('send').disabled=!pending||game.isGameOver();$('cancel').disabled=!pending&&!selection;
  $('promotionRow').hidden=!pending?.promotion;
  $('white-turn').hidden=game.turn()!=='w'||game.isGameOver();$('black-turn').hidden=game.turn()!=='b'||game.isGameOver();
}
function choose(sq) {
  if(game.isGameOver())return;
  if(pending){pending=null;selection=null;}
  const options=selection?game.moves({square:selection,verbose:true}).filter(m=>m.to===sq):[];
  if(options.length){pending={from:selection,to:sq,promotion:options.some(m=>m.promotion)};selection=null;$('promotion').value='q';}
  else {selection=game.get(sq)?.color===game.turn()?sq:null;}
  draw();
}
function history() {
  const h=$('history');h.replaceChildren();
  if(!entries.length){const p=document.createElement('p');p.className='empty';p.textContent='Noch keine Züge. Weiß beginnt.';h.append(p);}
  entries.forEach((e,i)=>{const div=document.createElement('div'), head=document.createElement('strong');div.className='entry';head.textContent=(Math.floor(i/2)+1)+(i%2?'… ':'. ')+e.san;div.append(head);if(e.message){const p=document.createElement('p');p.textContent=e.message;div.append(p);}h.append(div);});
  $('count').textContent=entries.length+' '+(entries.length===1?'Zug':'Züge');h.scrollTop=h.scrollHeight;
}
$('send').addEventListener('click',()=>{
  if(!pending)return;
  try { const move=validMove(game,pending.from,pending.to,pending.promotion?$('promotion').value:undefined);
    game.move({from:move.from,to:move.to,...(move.promotion?{promotion:move.promotion}:{})});
    entries.push({...move,message:$('message').value.trim().slice(0,1000)});
    $('message').value='';pending=null;selection=null;persist();history();draw();
  } catch { pending=null;selection=null;draw(); }
});
$('cancel').addEventListener('click',()=>{pending=null;selection=null;draw();});
$('flip').addEventListener('click',()=>{flip=!flip;draw();});
$('message').addEventListener('input',persist);
$('reset').addEventListener('click',()=>{if(entries.length&&!confirm('Diese lokale Testpartie wirklich zurücksetzen?'))return;game=new Chess();entries=[];pending=null;selection=null;$('message').value='';persist();history();draw();});
function connectivity(){ $('network').textContent=navigator.onLine?'Online':'Offline';$('network').classList.toggle('offline',!navigator.onLine); }
window.addEventListener('online',connectivity);window.addEventListener('offline',connectivity);connectivity();draw();history();
let installPrompt;
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();installPrompt=e;$('install').hidden=false;});
$('install').addEventListener('click',async()=>{if(!installPrompt)return;await installPrompt.prompt();installPrompt=null;$('install').hidden=true;});
window.addEventListener('appinstalled',()=>$('install').hidden=true);
if('serviceWorker' in navigator){
  let worker=null, refreshing=false;
  navigator.serviceWorker.addEventListener('controllerchange',()=>{if(!refreshing&&worker){refreshing=true;location.reload();}});
  navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).then(reg=>{
    const ready=()=>{$('offlineStatus').textContent='Offline-App bereit';};
    navigator.serviceWorker.ready.then(ready);
    const offer=()=>{if(reg.waiting&&navigator.serviceWorker.controller){worker=reg.waiting;$('update').hidden=false;}};
    offer();reg.addEventListener('updatefound',()=>reg.installing?.addEventListener('statechange',offer));
    $('reload').onclick=()=>worker?.postMessage({type:'SKIP_WAITING'});
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')void reg.update().catch(()=>{});});
  }).catch(()=>{$('offlineStatus').textContent='Offline-Installation nicht verfügbar';});
}else $('offlineStatus').textContent='Offline-Installation nicht verfügbar';
