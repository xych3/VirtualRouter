import {statSync,renameSync,appendFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';

// A single writer per panel. Only pass explicitly selected event fields.
export function recorder(home,limit=512*1024){
  const file=join(home,'events.jsonl');
  return (event,fields={})=>{
    try{
      const line=JSON.stringify({at:new Date().toISOString(),panel:process.pid,event,...fields})+'\n';
      const bytes=Buffer.byteLength(line);
      if(bytes>limit)return false;
      if(existsSync(file)&&statSync(file).size+bytes>limit){
        if(existsSync(file+'.1'))renameSync(file+'.1',file+'.2');
        renameSync(file,file+'.1');
      }
      appendFileSync(file,line,{mode:0o600});
      return true;
    }catch{return false}
  };
}
export function monitor(write,c){
  let prior='',last=0,sample=-1,burstAt=0,high=0;
  function tag(path){
    const [name,transport]=String(path).split('@');
    if(name==='local'||name===c.self.name)return 'self';
    const i=c.peers.findIndex(p=>p.name===name);
    return i<0?'-':'peer'+(i+1)+(transport==='lan'?'@lan':'');
  }
  return (s,now=Date.now())=>{
    const me=s.records[s.self],f=s.flows;
    if(f&&now-burstAt>=30000&&(me.connections>=Math.max(512,high+256)||f.observedTCP>150||f.observedUDP>150||f.peerNonLocal)){
      write('flow-burst',{connections:me.connections,flows:f});
      burstAt=now;high=me.connections;
    }
    high=Math.min(high,me.connections||0);
    const state={leader:tag(s.controller),links:s.mesh.links.map(tag).sort(),online:s.online,
      via:tag(me.via),v6:tag(me.v6),uplink:s.uplink===c.nic?'primary':s.uplink?.endsWith('@lan')?'wire':'backup'};
    const key=JSON.stringify(state);
    if(key===prior&&sample===me.sample&&now-last<300000)return;
    write(key!==prior?'route':sample!==me.sample?'probe':'heartbeat',{...state,
      reason:['configured','failover','hourly','emergency','stable','heartbeat lost','severe degradation','hourly hold','rejoined','handoff'].includes(s.mesh.reason)?s.mesh.reason:'update',
      flows:f,sample:me.sample,connections:me.connections,tx:me.tx,rx:me.rx,switches:me.switches,
      reroutes:me.reroutes,hits:me.hits,paths:s.routes.slice(0,14).map(r=>({
        path:tag(r.name),ok:r.ok,total:r.all,ms:r.ms,v6:r.v6,
        noResponse:r.tests?.filter(x=>!x.code).length}))});
    prior=key;last=now;sample=me.sample;
  };
}
