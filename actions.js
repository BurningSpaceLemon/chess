// Signed offers and replies are bound to a specific immutable board head.
// The proposer cannot confirm their own offer. No chat text travels in actions.
export const ACTIONS=['draw','resign','rematch'];
export function offersAt(values,head,host,peer,kind){
  const players=new Set([host,peer]),replies=new Map();
  for(const x of values)if(x.payload.t==='reply'&&players.has(x.event.pubkey)){
    const list=replies.get(x.payload.offer)||[];list.push(x);replies.set(x.payload.offer,list);
  }
  return values.filter(x=>x.payload.t==='offer'&&x.payload.prev===head&&players.has(x.event.pubkey)&&kind(x.payload.action))
    .sort((a,b)=>a.event.id.localeCompare(b.event.id)).map(x=>{
      const answers=(replies.get(x.event.id)||[]).filter(y=>y.event.pubkey!==x.event.pubkey);
      const yes=answers.some(y=>y.payload.accept),no=answers.some(y=>!y.payload.accept);
      return {id:x.event.id,author:x.event.pubkey,action:x.payload.action,accepted:yes&&!no,closed:yes||no};
    });
}
export function endAt(values,head,host,peer){
  const offers=offersAt(values,head,host,peer,a=>a!=='rematch');
  const accepted=offers.filter(o=>o.accepted);
  if(!accepted.length)return {offers:offers.filter(o=>!o.closed),result:null,conflict:false};
  const results=accepted.map(o=>o.action==='draw'?'draw':o.author===host?'b':'w');
  if(new Set(results).size>1)return {offers:[],result:null,conflict:true};
  return {offers:[],result:results[0],conflict:false};
}
