/* Lightweight NIP-01 websocket mesh. Signed ciphertext is persisted by RoomSession before transmission. */
import { KIND } from './protocol.js';
export class RelayMesh {
  constructor(session,{WebSocketClass=globalThis.WebSocket,onStatus=()=>{},tickMs=350}={}){
    this.session=session;this.WebSocketClass=WebSocketClass;this.onStatus=onStatus;this.tickMs=tickMs;this.links=new Map();this.stopped=false;
    this.timer=setInterval(()=>this.pump(),this.tickMs);
  }
  configure(urls){
    for(const [url,link] of this.links)if(!urls.includes(url)){this.stopLink(link);this.links.delete(url);}
    for(const url of urls)if(!this.links.has(url)){
      const link={url,ws:null,connected:false,ready:false,failed:false,backoff:1000,retry:null,inflight:new Map(),retryAfter:new Map(),sub:'chess-'+this.session.room.topic.slice(0,16)};
      this.links.set(url,link);this.connect(link);
    }
    this.report();
  }
  report(){
    this.onStatus({total:this.links.size,connected:Array.from(this.links.values()).filter(l=>l.connected).length,ready:Array.from(this.links.values()).filter(l=>l.ready).length,failed:Array.from(this.links.values()).filter(l=>l.failed).length});
  }
  stopLink(link){clearTimeout(link.retry);link.retry=null;const ws=link.ws;link.ws=null;link.connected=false;link.ready=false;try{ws?.close();}catch{}}
  connect(link){
    if(this.stopped||this.links.get(link.url)!==link)return;
    let ws;
    try{ws=new this.WebSocketClass(link.url);}catch{link.failed=true;this.retry(link);return;}
    link.ws=ws;link.inflight.clear();link.retryAfter.clear();link.connected=false;link.ready=false;
    const active=()=>!this.stopped&&link.ws===ws&&this.links.get(link.url)===link;
    const watchdog=setTimeout(()=>{if(active()&&!link.connected)try{ws.close();}catch{}},12000);
    ws.onopen=()=>{
      clearTimeout(watchdog);if(!active())return;
      link.connected=true;link.failed=false;link.backoff=1000;
      this.write(link,['REQ',link.sub,{kinds:[KIND],'#x':[this.session.room.topic],limit:1800}]);this.report();
    };
    ws.onmessage=e=>{
      if(!active()||typeof e.data!=='string'||e.data.length>64000)return;
      let m;try{m=JSON.parse(e.data);}catch{return;}
      if(!Array.isArray(m))return;
      if(m[0]==='EVENT'&&m[1]===link.sub){void this.session.receive(m[2],link.url).catch(()=>{});}
      else if(m[0]==='EOSE'&&m[1]===link.sub){link.ready=true;this.report();}
      else if(m[0]==='OK'&&typeof m[1]==='string'&&link.inflight.has(m[1])){
        link.inflight.delete(m[1]);
        if(m[2]===true||(m[2]===false&&typeof m[3]==='string'&&m[3].startsWith('duplicate:'))){link.failed=false;void this.session.ack(m[1],link.url).catch(()=>{});}
        else{link.failed=true;link.retryAfter.set(m[1],Date.now()+60000);}
        this.report();
      }else if(m[0]==='CLOSED'&&m[1]===link.sub){link.failed=true;link.ready=false;link.backoff=Math.max(link.backoff,30000);try{ws.close();}catch{}}
    };
    ws.onerror=()=>{if(active()){link.failed=true;this.report();}};
    ws.onclose=()=>{
      clearTimeout(watchdog);if(!active())return;
      link.ws=null;link.connected=false;link.ready=false;link.failed=true;link.inflight.clear();this.report();this.retry(link);
    };
  }
  retry(link){if(this.stopped||this.links.get(link.url)!==link)return;clearTimeout(link.retry);link.retry=setTimeout(()=>this.connect(link),link.backoff);link.backoff=Math.min(60000,link.backoff*2);this.report();}
  write(link,msg){try{if(link.ws?.readyState===1){link.ws.send(JSON.stringify(msg));return true;}}catch{}return false;}
  pump(){
    for(const link of this.links.values()){
      if(!link.connected||link.ws?.readyState!==1)continue;
      const now=Date.now();
      for(const [id,sentAt] of link.inflight)if(now-sentAt>12000){link.inflight.delete(id);link.retryAfter.set(id,now+15000);link.failed=true;this.report();}
      const next=this.session.outgoing(link.url).find(e=>!link.inflight.has(e.id)&&(link.retryAfter.get(e.id)||0)<=now);
      if(next&&link.inflight.size<4){link.inflight.set(next.id,now);if(!this.write(link,['EVENT',next]))link.inflight.delete(next.id);}
    }
  }
  reconnect(){const urls=Array.from(this.links.keys());for(const link of this.links.values())this.stopLink(link);this.links.clear();this.configure(urls);}
  close(){this.stopped=true;clearInterval(this.timer);for(const l of this.links.values())this.stopLink(l);this.links.clear();}
}
