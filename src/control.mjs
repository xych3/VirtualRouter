import tls from 'node:tls';
import {once} from 'node:events';
import {constants} from 'node:crypto';
const options={minVersion:'TLSv1.2',maxVersion:'TLSv1.2',ciphers:'PSK-AES128-GCM-SHA256',
  secureOptions:constants.SSL_OP_NO_TICKET|constants.SSL_OP_NO_RENEGOTIATION};
const port=19871;
// PSK identity must also match the enrolled Tailscale source address.
// The only wire messages are numeric status summaries and a bounded route policy.
function line(s,fn){
  let buf='';
  s.on('error',()=>s.destroy());
  s.setTimeout(4500,()=>s.destroy());
  s.on('data',chunk=>{
    buf+=chunk;
    if(buf.length>8192)return s.destroy();
    if(buf.includes('\n')){
      try{fn(JSON.parse(buf))}catch{s.destroy()}
      s.removeAllListeners('data');
    }
  });
}
export async function control(c,peers,records,policy){
  const root=peers.find(x=>x.name===c.controller);
  const names=[c.self,...peers].map(x=>x.name);
  const sockets=new Set();
  function track(s){sockets.add(s);s.once('close',()=>sockets.delete(s));s.on('error',()=>s.destroy());return s}
  const clean=msg=>{
    const num=x=>Number.isFinite(x)&&x>=0?Math.min(1e15,x):0;
    return {peakUp:num(msg.peakUp),peakDown:num(msg.peakDown),meanUp:num(msg.meanUp),meanDown:num(msg.meanDown),hits:num(msg.hits),reroutes:num(msg.reroutes),cache:num(msg.cache),via:names.includes(msg.via)?msg.via:'-',v6:names.includes(msg.v6)?msg.v6:'-',tun:msg.tun===true,
      tx:num(msg.tx),rx:num(msg.rx),connections:num(msg.connections),up:num(msg.up),down:num(msg.down),switches:num(msg.switches),
      rows:msg.rows.slice(0,13).filter(r=>names.includes(r.name)).map(r=>({name:r.name,score:num(r.score),ok:num(r.ok),all:num(r.all),ms:num(r.ms),v6:r.v6===true}))};
  };
  let server,closing=false,lastReply=0;
  if(c.self.name===c.controller){
    const owners=new WeakMap();
    server=tls.createServer({...options,handshakeTimeout:3500,pskCallback:(s,id)=>{
      const p=peers.find(x=>x.ip===s.remoteAddress&&x.name===id);
      if(p)owners.set(s,p);
      return p?p.control:null;
    }},s=>{
      const p=owners.get(s);
      if(!p)return s.destroy();
      line(s,msg=>{
        records.set(p.name,{...clean(msg),time:Date.now()});
        s.end(JSON.stringify(policy())+'\n');
      });
    });
    server.on('connection',s=>{track(s);if(!peers.some(p=>p.ip===s.remoteAddress))s.destroy()});
    server.maxConnections=32;
    server.listen(port,c.self.ip);await once(server,'listening');
  }
  function publish(msg){
    records.set(c.self.name,{...clean(msg),time:Date.now()});
    if(closing||!root||sockets.size)return;
    const s=track(tls.connect({...options,host:root.ip,port,localAddress:c.self.ip,
      pskCallback:()=>({identity:c.self.name,psk:root.control}),checkServerIdentity:()=>undefined}));
    line(s,v=>{
      if(s.authorized&&names.includes(v.prefer)&&Number.isFinite(v.bonus)&&v.bonus>=0&&v.bonus<=30){
        Object.assign(c,{remote:{prefer:v.prefer,bonus:v.bonus}});lastReply=Date.now();
      }
      s.destroy();
    });
    s.once('secureConnect',()=>s.authorized?s.write(JSON.stringify(msg)+'\n'):s.destroy());
  }
  return {publish,online:()=>!!server||Date.now()-lastReply<16000,
    close(){closing=true;server?.close();for(const s of sockets)s.destroy()}};
}
