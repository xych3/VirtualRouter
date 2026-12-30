// Passive per-destination TCP measurements. The caller supplies only exits
// currently allowed by policy and live for this address family.
import {createCipheriv,createDecipheriv,createHmac,randomBytes} from 'node:crypto';
import {readFileSync,writeFileSync,renameSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {historyKey} from '../mesh/identity.mjs';

const hour=3600000,life=14*24*hour,capacity=1024;
const cooldown=[180000,900000,hour,3*hour,6*hour];
const recent=(r,now)=>r.at<=now&&now-r.at<life;
const weight=(r,now)=>2**(-Math.max(0,now-r.at)/(12*hour));
export function endpoint(ip,port){return (ip.includes(':')?'['+ip+']':ip)+':'+port}
export function fields(key){
  const i=key.lastIndexOf(':');
  return {endpoint:key,address:key.slice(0,i).replace(/^\[|\]$/g,''),port:Number(key.slice(i+1))};
}
export function openHistory(folder,log){
  try{return new RouteHistory({folder,secret:historyKey(folder),log})}
  catch{log('TCP history unavailable on disk, using memory');return new RouteHistory()}
}
export class RouteHistory {
  records=new Map();salt=randomBytes(16);dirty=false;hits=0;revision=0;
  constructor({folder,secret,log=()=>{},now=Date.now()}={}){
    this.log=log;
    if(!folder)return;
    const file=join(folder,'route-history.bin');
    try{
      if(statSync(file).size>8*1024*1024)throw Error('Oversize history');
      const buf=readFileSync(file);
      const decipher=createDecipheriv('aes-256-gcm',secret,buf.subarray(0,12));
      decipher.setAuthTag(buf.subarray(12,28));
      const data=JSON.parse(Buffer.concat([decipher.update(buf.subarray(28)),decipher.final()]));
      if(data.version!==1||!Array.isArray(data.records))throw Error('Unknown history');
      for(const row of data.records.slice(-capacity)){
        if(!recent(row,now)||!Array.isArray(row.paths))continue;
        row.paths=new Map(row.paths.filter(([,v])=>recent(v,now)).slice(-12));
        if(row.paths.size)this.records.set(row.scope+'|'+row.key,row);
      }
      this.dirty=true;
    }catch(e){
      if(e.code!=='ENOENT'){
        this.records.clear();log('TCP history unreadable, keeping original and using memory');return;
      }
    }
    this.file=file;this.secret=secret;
    this.timer=setInterval(()=>this.flush(),30000);
    this.timer.unref();
  }
  prune(now){
    for(const [id,r] of this.records){
      for(const [p,v] of r.paths)if(!recent(v,now)){r.paths.delete(p);this.dirty=true}
      if(!r.paths.size){this.records.delete(id);this.dirty=true}
    }
  }
  flush(now=Date.now()){
    if(!this.file)return;
    this.prune(now);
    if(!this.dirty)return;
    try{
      const data=JSON.stringify({version:1,records:[...this.records.values()].map(r=>({...r,paths:[...r.paths]}))});
      const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.secret,nonce);
      const body=Buffer.concat([cipher.update(data,'utf8'),cipher.final()]);
      writeFileSync(this.file+'.new',Buffer.concat([nonce,cipher.getAuthTag(),body]),{mode:0o600});
      renameSync(this.file+'.new',this.file);this.dirty=false;this.error=false;
    }catch{
      if(!this.error)this.log('TCP history write delayed');
      this.error=true;
    }
  }
  close(){clearInterval(this.timer);this.flush()}
  clear(){
    this.records.clear();this.revision++;this.hits=0;
    if(this.file){
      this.dirty=true;
      this.flush();
      if(this.dirty)throw Error('Cannot clear TCP history');
    }
  }
  // A timeout affects the next dial immediately. A late reply may replace
  // only its own provisional failure, never a newer observation of this path.
  timeout(scope,key,path,now=Date.now()){
    const id=scope+'|'+key;
    const before=this.records.get(id)?.paths.get(path);
    this.record(scope,key,path,null,now);
    const provisional=this.records.get(id).paths.get(path);
    return (ms,at=Date.now())=>{
      const row=this.records.get(id);
      if(!row||row.paths.get(path)!==provisional||!recent(provisional,at))return false;
      if(before)row.paths.set(path,before);else row.paths.delete(path);
      this.record(scope,key,path,ms,at);
      return true;
    };
  }
  // Aggregate a burst of simultaneous failures into one backoff step.
  record(scope,key,path,elapsed,now=Date.now()){
    const id=scope+'|'+key;
    let r=this.records.get(id);
    if(!r||!recent(r,now))r={key,scope,paths:new Map()};
    const last=r.paths.get(path);
    const v=last&&recent(last,now)?{...last}:{ok:0,fail:0,streak:0,until:0,ms:0,loss:0,at:now};
    const decay=weight(v,now);
    if(elapsed===null){
      v.fail++;
      if(v.until<=now){
        if(now-v.at>24*hour)v.streak=0;
        v.until=now+cooldown[Math.min(v.streak++,cooldown.length-1)];
        v.loss=Math.min(1,.6*v.loss*decay+.4);
      }
    }else{
      const ms=Math.min(60000,Math.max(1,elapsed));
      v.ms=Math.round(ms+(v.ms-ms)*(v.ok ? .7*decay : 0));
      v.ok++;v.streak=0;v.until=0;v.loss*=.6*decay;
    }
    v.at=r.at=now;
    r.paths.delete(path);r.paths.set(path,v);
    if(r.paths.size>12)r.paths.delete(r.paths.keys().next().value);
    this.records.delete(id);this.records.set(id,r);
    if(this.records.size>capacity)this.records.delete(this.records.keys().next().value);
    this.dirty=true;
  }
  rank(scope,key,paths,{mode='auto',costs=new Map(),normal=paths}={},now=Date.now()){
    const r=this.records.get(scope+'|'+key);
    if(!r||!recent(r,now)||paths.length<2)return paths;
    const sample=p=>{const v=r.paths.get(p);return v&&recent(v,now)?v:null};
    const ready=paths.filter(p=>!(sample(p)?.until>now));
    const waiting=paths.filter(p=>!ready.includes(p)).sort((a,b)=>sample(a).until-sample(b).until);
    if(!ready.length)return waiting;
    // Keep a fixed or whole-network primary unless this specific endpoint
    // failed. Expiry permits a normal user-initiated retry, never a probe.
    if(mode!=='auto'&&ready[0]===paths[0])return [...ready,...waiting];
    const recovery=waiting.length>0;
    const score=p=>{
      const v=sample(p),prior=costs.get(p)||500;
      if(!v)return prior;
      const confidence=weight(v,now)*Math.min(.85,v.ok/(v.ok+1));
      return prior+(v.ms-prior)*confidence+v.loss*weight(v,now)*3000;
    };
    const pool=recovery?ready:ready.filter(p=>normal.includes(p));
    if(!pool.length)return [...ready,...waiting];
    const successful=pool.filter(p=>sample(p)?.ok&&!sample(p).streak);
    const choices=recovery&&successful.length?successful:pool;
    let best=choices[0];
    // Preserve target affinity on a cold start and through small jitter.
    for(const p of choices.slice(1)){
      if(!sample(p)&&!sample(best))continue;
      if(score(best)-score(p)>Math.max(45,score(best)*.18))best=p;
    }
    if(sample(best)?.ok)this.hits++;
    return [best,...ready.filter(p=>p!==best),...waiting];
  }
  rows(scope,now=Date.now(),privateView=false,limit=capacity){
    const rows=[];
    for(const r of [...this.records.values()].reverse()){
      if(r.scope!==scope||!recent(r,now))continue;
      const list=[...r.paths].filter(([,v])=>recent(v,now)).reverse();
      if(!list.length)continue;
      const bad=list.filter(([,v])=>v.until>now);
      const [via='-',v]=list.find(([,v])=>v.ok&&!v.streak)||[];
      const id=createHmac('sha256',this.salt).update(r.key).digest('hex').slice(0,8);
      const info=fields(r.key);
      rows.push({id,...(privateView?info:{port:info.port}),bad:bad.map(([p])=>p),via,
        ttl:bad.length?Math.ceil((Math.min(...bad.map(([,v])=>v.until))-now)/1000):0,
        ms:v?.ms||0,ok:list.reduce((n,[,s])=>n+s.ok,0),fail:list.reduce((n,[,s])=>n+s.fail,0),
        ...(privateView?{paths:list.map(([p,s])=>({name:p,ok:s.ok,fail:s.fail,ms:s.ms}))}:{})});
      if(rows.length>=limit)break;
    }
    return rows;
  }
}
