// Device-local turn indicators. No push server, subscriptions or extra network requests.
export const SETTINGS_KEY='chess.turn-settings.v1';
export const TURN_PREFIX='chess.turn-state.v1.';
export const defaults={alerts:false,badge:false};
const hex64=/^[a-f0-9]{64}$/;
export function readSettings(storage){
  try{const x=JSON.parse(storage.getItem(SETTINGS_KEY)||'{}');return {alerts:x.alerts===true,badge:x.badge===true};}catch{return {...defaults};}
}
export function readTurn(storage,topic){
  try{const x=JSON.parse(storage.getItem(TURN_PREFIX+topic)||'null');return x&&typeof x.due==='boolean'?x:null;}catch{return null;}
}
export function turnSnapshot(state){
  const last=state.entries?.at(-1);
  const action=!state.conflict&&state.incomingOffer||null;
  return {action,head:state.head||null,ply:state.entries?.length||0,due:Boolean(action||(state.accepted&&!state.conflict&&state.color&&state.game.turn()===state.color&&!state.result&&!state.game.isGameOver())),opponentMove:Boolean(last&&last.color!==state.color)};
}
export function isNewTurn(previous,next){
  return Boolean(previous&&next.due&&((next.action&&next.action!==previous.action)||(next.opponentMove&&next.head&&next.head!==previous.head&&next.ply>previous.ply)));
}
export function observeTurn(storage,topic,state,{baseline=false}={}){
  const previous=readTurn(storage,topic),next=turnSnapshot(state);
  if(JSON.stringify(previous)!==JSON.stringify(next))storage.setItem(TURN_PREFIX+topic,JSON.stringify(next));
  return {next,alert:!baseline&&isNewTurn(previous,next)};
}
export function dueTopics(storage,topics){
  return topics.filter(topic=>hex64.test(topic)&&readTurn(storage,topic)?.due);
}
export const notificationTag=topic=>'chess-turn-'+topic;
