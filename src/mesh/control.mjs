import {elect,liveMs,hour} from './election.mjs';
import {confirmedV6} from '../routing/routes.mjs';
import tls from 'node:tls';
import {once} from 'node:events';
import {constants,createHmac} from 'node:crypto';
export const options={ecdhCurve:'X25519:P-256',minVersion:'TLSv1.2',maxVersion:'TLSv1.2',ciphers:'ECDHE-PSK-CHACHA20-POLY1305',
  secureOptions:constants.SSL_OP_NO_TICKET|constants.SSL_OP_NO_RENEGOTIATION};
const port=19871;
// PSK identity must also match the enrolled Tailscale source address.
// The only wire messages are numeric status summaries and a bounded route policy.
export function reviewAt(ms,now=Date.now()){
  return Number.isSafeInteger(ms)&&ms>=0&&ms<=hour?now+ms:undefined;
}
function line(s,fn){
  let buf='',start=Date.now(),messages=0;
  s.on('error',()=>s.destroy());
  s.setTimeout(11000,()=>s.destroy());
  s.setEncoding('utf8');
  s.on('data',chunk=>{
    buf+=chunk;
    if(Date.now()-start>1000){messages=0;start=Date.now()}
    for(let i;(i=buf.indexOf('\n'))!==-1;){
      if(++messages>6||i>8192)return s.destroy();
      try{fn(JSON.parse(buf.slice(0,i)))}catch{return s.destroy()}
      buf=buf.slice(i+1);
    }
    if(buf.length>8192)s.destroy();
  });
}
export async function control(c,peers,records,policy,listenPort=port){
  const routes=[c.self,...c.peers||peers].flatMap(x=>[x.name,x.name+'@lan']);
  const names=[c.self,...peers].map(x=>x.name);
  const sockets=new Set();
  function track(s){sockets.add(s);s.once('close',()=>sockets.delete(s));s.on('error',()=>s.destroy());return s}
  const clean=msg=>{
    const num=x=>Number.isFinite(x)&&x>=0?Math.min(1e15,x):0;
    return {peakUp:num(msg.peakUp),peakDown:num(msg.peakDown),meanUp:num(msg.meanUp),meanDown:num(msg.meanDown),hits:num(msg.hits),reroutes:num(msg.reroutes),cache:num(msg.cache),via:routes.includes(msg.via)?msg.via:'-',v6:routes.includes(msg.v6)?msg.v6:'-',tun:msg.tun===true,
      tx:num(msg.tx),rx:num(msg.rx),connections:num(msg.connections),up:num(msg.up),down:num(msg.down),switches:num(msg.switches),
      rows:msg.rows.slice(0,14).filter(r=>routes.includes(r.name)).map(r=>({name:r.name,score:Math.min(100,num(r.score)),ok:num(r.ok),all:num(r.all),ms:num(r.ms),v6:r.v6===true}))};
  };
  const servers=[],sessions=new Map(),links=new Map();
  const preferred=c.controller;
  const started=Date.now();
  let state={name:preferred,started,since:started,reason:'configured'},closing=false;
  const retry=new Map();
  const gateway=p=>c.gateway&&p.control?createHmac('sha256',p.control).update('gw-v1/'+c.gateway).digest('hex').slice(0,24):undefined;
  const report=(p,value)=>{
    if(!value)return;
    const {review,...rest}=value;
    return {...rest,gateway:gateway(p),reviewInMs:Number.isFinite(review)?Math.min(hour,Math.max(0,review-Date.now())):undefined};
  };
  function accept(p,m){
    if(!m||!Array.isArray(m.rows))return;
    const value=clean(m);
    if(p.ip){
      retry.delete(p);
      value.sameGateway=!!m.gateway&&m.gateway===gateway(p);
    }
    value.v6=confirmedV6(value.rows,value.v6);
    const leader=names.includes(m.leader)?m.leader:null;
    const offer=m.offer;
    if(leader===p.name&&names.includes(offer?.prefer)&&Number.isFinite(offer.bonus)&&offer.bonus>=0&&offer.bonus<=30)
      value.offer={prefer:offer.prefer,bonus:offer.bonus};
    const now=Date.now();
    const q=m.quality;
    if(q&&['n','span','cost','p50','p90','bad'].every(k=>Number.isFinite(q[k])&&q[k]>=0)&&q.n<=61&&q.span<=hour&&q.cost<=60000)
      value.quality={n:q.n,span:q.span,cost:q.cost,p50:q.p50,p90:q.p90,bad:q.bad,emergency:q.emergency===true};
    value.review=reviewAt(m.reviewInMs,now);
    records.set(p.name,{...value,leader,sample:Number.isSafeInteger(m.sample)?m.sample:0,time:now});
    if(p.ip)links.set(p.tag||p.name,now);
  }
  // One listener per local transport address. Both address and key must match.
  for(const host of new Set(peers.map(p=>p.bind||c.self.ip))){
    const group=peers.filter(p=>(p.bind||c.self.ip)===host);
    const owners=new WeakMap();
    const server=tls.createServer({...options,handshakeTimeout:3500,pskCallback:(s,id)=>{
      const p=group.find(x=>x.ip===s.remoteAddress&&x.name===id);
      if(p)owners.set(s,p);
      return p?p.control:null;
    }},s=>{
      const p=owners.get(s);
      if(!p)return s.destroy();
      line(s,msg=>{
        accept(p,msg);
        if(s.writableLength>16384)return s.destroy();
        s.write(JSON.stringify({...policy(),report:report(p,records.get(c.self.name))})+'\n');
      });
    });
    const counts=new Map();
    server.on('connection',s=>{
      track(s);
      const ip=s.remoteAddress,n=counts.get(ip)||0;
      if(!group.some(p=>p.ip===ip)||n>=3)return s.destroy();
      counts.set(ip,n+1);
      s.once('close',()=>counts.set(ip,Math.max(0,counts.get(ip)-1)));
    });
    server.on('error',()=>{if(!closing)for(const s of sockets)s.destroy()});
    server.maxConnections=40;
    servers.push(server);
    try{
      server.listen(listenPort,host);
      await once(server,'listening');
    }catch(e){
      // A later bind can fail after the first transport is already listening.
      close();
      throw e;
    }
  }
  function close(){
    closing=true;
    for(const server of servers)server.close();
    for(const s of sockets)s.destroy();
  }
  function publish(msg){
    const self=c.self.name;
    accept({name:self},msg);
    const me=records.get(self);
    me.leader=state.name;me.review=state.review;
    state=elect(records,state,preferred);
    c.controller=state.name;
    c.remote=records.get(state.name)?.offer;
    me.leader=state.name;me.review=state.review;
    if(state.name===self)me.offer=policy();
    if(closing)return;
    for(const p of peers){
      const now=Date.now();
      if(retry.get(p)?.after>now)continue;
      const link=sessions.get(p);
      if(link){
        if(now-link.born>=hour||now-link.reply>9000){link.s.destroy();continue}
        if(link.ready&&!link.busy)link.send();
        continue;
      }
      const s=track(tls.connect({...options,host:p.ip,port:listenPort,localAddress:p.bind||c.self.ip,
        pskCallback:()=>({identity:self,psk:p.control}),checkServerIdentity:()=>undefined}));
      const channel={s,born:now,reply:now,send(){
        if(!s.writable||s.writableLength>16384)return s.destroy();
        channel.busy=true;
        s.write(JSON.stringify(report(p,records.get(self)))+'\n');
      }};
      sessions.set(p,channel);
      s.once('close',()=>{
        sessions.delete(p);
        if(closing||channel.ready&&Date.now()-channel.reply<4500)return;
        const wait=Math.min(15000,(retry.get(p)?.wait||1250)*2);
        retry.set(p,{wait,after:Date.now()+wait});
      });
      line(s,v=>{
        if(!s.authorized||!channel.busy)return s.destroy();
        channel.busy=false;channel.reply=Date.now();
        if(v.report)accept(p,v.report);
      });
      s.once('secureConnect',()=>{
        if(!s.authorized||!s.getEphemeralKeyInfo()?.type)return s.destroy();
        channel.ready=true;channel.send();
      });
    }
  }
  return {publish,sessions:()=>[...sessions.values()].filter(x=>x.ready).map(x=>x.born),online:()=>state.name===c.self.name||Date.now()-(records.get(state.name)?.time||0)<liveMs,
    live:name=>Date.now()-(links.get(name)||0)<liveMs,
    view:()=>({preferred,reason:state.reason,review:state.review,links:[...links].filter(([,t])=>Date.now()-t<liveMs).map(([k])=>k)}),
    close};
}
