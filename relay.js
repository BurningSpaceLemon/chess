/* One physical NIP-01 websocket per relay URL. Each room keeps its own subscription,
   verification, delivery receipts and retry state. No additional service required. */
import { KIND } from './protocol.js';

export class RelayPool {
  constructor({WebSocketClass=globalThis.WebSocket,tickMs=350}={}){
    this.WebSocketClass=WebSocketClass;this.links=new Map();this.serial=0;
    this.tickMs=tickMs;this.timer=null;
  }
  attach(mesh,url){
    if(this.timer===null)this.timer=setInterval(()=>this.pump(),this.tickMs);
    let link=this.links.get(url);
    if(!link){link={url,ws:null,members:new Map(),backoff:1000,retry:null,watchdog:null,cursor:0};this.links.set(url,link);}
    const member={mesh,link,sub:'chess-'+mesh.session.room.topic.slice(0,32)+'-'+(++this.serial),connected:false,ready:false,failed:false,inflight:new Map(),retryAfter:new Map(),retrySub:null};
    link.members.set(member.sub,member);
    if(link.ws?.readyState===1)this.subscribe(member);
    else if(!link.ws&&!link.retry)this.connect(link);
    return member;
  }
  subscribe(m){
    clearTimeout(m.retrySub);m.retrySub=null;m.connected=true;m.ready=false;m.failed=false;
    if(!this.write(m.link,['REQ',m.sub,{kinds:[m.mesh.session.kind||KIND],'#x':[m.mesh.session.room.topic],limit:m.mesh.session.limit||1800}]))m.failed=true;
    m.mesh.report();
  }
  detach(m){
    const l=m.link;clearTimeout(m.retrySub);l.members.delete(m.sub);
    if(l.ws?.readyState===1)this.write(l,['CLOSE',m.sub]);
    if(!l.members.size){this.links.delete(l.url);this.stop(l);if(!this.links.size){clearInterval(this.timer);this.timer=null;}}
  }
  stop(l){
    clearTimeout(l.retry);l.retry=null;clearTimeout(l.watchdog);
    const ws=l.ws;l.ws=null;try{ws?.close();}catch{}
    for(const m of l.members.values()){clearTimeout(m.retrySub);m.retrySub=null;m.connected=false;m.ready=false;m.inflight.clear();m.retryAfter.clear();m.mesh.report();}
  }
  connect(l){
    if(this.links.get(l.url)!==l||!l.members.size)return;
    l.retry=null;let ws;
    try{ws=new this.WebSocketClass(l.url);}catch{this.fail(l);this.schedule(l);return;}
    l.ws=ws;
    const active=()=>l.ws===ws&&this.links.get(l.url)===l;
    l.watchdog=setTimeout(()=>{if(active()&&ws.readyState!==1)try{ws.close();}catch{}},12000);
    ws.onopen=()=>{clearTimeout(l.watchdog);if(!active())return;l.backoff=1000;for(const m of l.members.values())this.subscribe(m);};
    ws.onmessage=e=>{
      if(!active()||typeof e.data!=='string'||e.data.length>64000)return;
      let msg;try{msg=JSON.parse(e.data);}catch{return;}if(!Array.isArray(msg))return;
      const [type,id,value,detail]=msg,m=l.members.get(id);
      if(type==='EVENT'&&m)void m.mesh.session.receive(value,l.url).catch(()=>{});
      else if(type==='EOSE'&&m){m.ready=true;m.failed=false;m.mesh.report();}
      else if(type==='CLOSED'&&m){
        m.ready=false;m.failed=true;m.connected=false;m.mesh.report();
        clearTimeout(m.retrySub);m.retrySub=setTimeout(()=>{if(active()&&l.members.get(id)===m)this.subscribe(m);},30000);
      }else if(type==='OK'&&typeof id==='string'){
        for(const target of l.members.values())if(target.inflight.has(id)){
          target.inflight.delete(id);
          if(value===true||(value===false&&typeof detail==='string'&&detail.startsWith('duplicate:'))){target.failed=false;void target.mesh.session.ack(id,l.url).catch(()=>{});}
          else{target.failed=true;target.retryAfter.set(id,Date.now()+60000);}
          target.mesh.report();
        }
      }
    };
    ws.onerror=()=>{if(active())for(const m of l.members.values()){m.failed=true;m.mesh.report();}};
    ws.onclose=()=>{clearTimeout(l.watchdog);if(!active())return;l.ws=null;this.fail(l);this.schedule(l);};
  }
  fail(l){for(const m of l.members.values()){clearTimeout(m.retrySub);m.retrySub=null;m.connected=false;m.ready=false;m.failed=true;m.inflight.clear();m.retryAfter.clear();m.mesh.report();}}
  schedule(l){if(this.links.get(l.url)!==l||!l.members.size)return;clearTimeout(l.retry);l.retry=setTimeout(()=>this.connect(l),l.backoff);l.backoff=Math.min(60000,l.backoff*2);}
  write(l,msg){try{if(l.ws?.readyState===1){l.ws.send(JSON.stringify(msg));return true;}}catch{}return false;}
  pump(){
    for(const l of this.links.values()){
      if(l.ws?.readyState!==1)continue;
      const now=Date.now(),members=[...l.members.values()];
      for(const m of members)for(const [id,sentAt] of m.inflight)if(now-sentAt>12000){m.inflight.delete(id);m.retryAfter.set(id,now+15000);m.failed=true;m.mesh.report();}
      // Bound the entire socket to four outstanding publishes, rotating rooms fairly.
      if(members.reduce((n,m)=>n+m.inflight.size,0)>=4)continue;
      for(let i=0;i<members.length;i++){
        const m=members[(l.cursor+i)%members.length];
        if(!m.connected)continue;
        const next=m.mesh.session.outgoing(l.url).find(e=>!m.inflight.has(e.id)&&(m.retryAfter.get(e.id)||0)<=now);
        if(next){m.inflight.set(next.id,now);if(!this.write(l,['EVENT',next]))m.inflight.delete(next.id);l.cursor=(l.cursor+i+1)%members.length;break;}
      }
    }
  }
  reconnect(urls=[...this.links.keys()]){for(const url of new Set(urls)){const l=this.links.get(url);if(l){this.stop(l);l.backoff=1000;this.connect(l);}}}
  close(){clearInterval(this.timer);this.timer=null;for(const l of this.links.values())this.stop(l);this.links.clear();}
}

export class RelayMesh {
  constructor(session,{pool,WebSocketClass=globalThis.WebSocket,onStatus=()=>{},tickMs=350}={}){
    this.session=session;this.onStatus=onStatus;this.links=new Map();this.ownsPool=!pool;this.pool=pool||new RelayPool({WebSocketClass,tickMs});
  }
  configure(urls){
    for(const [url,m] of this.links)if(!urls.includes(url)){this.links.delete(url);this.pool.detach(m);}
    for(const url of urls)if(!this.links.has(url))this.links.set(url,this.pool.attach(this,url));
    this.report();
  }
  report(){
    const links=[...this.links.values()];
    this.onStatus({total:links.length,connected:links.filter(l=>l.connected).length,ready:links.filter(l=>l.ready).length,failed:links.filter(l=>l.failed).length});
  }
  reconnect(){this.pool.reconnect([...this.links.keys()]);}
  resubscribe(){for(const m of this.links.values())if(m.link.ws?.readyState===1)this.pool.subscribe(m);}
  close(){this.configure([]);if(this.ownsPool)this.pool.close();}
}
