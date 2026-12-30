// Client-side TCP deltas stay in this console. Never add them to TUN or history.
import {isIP} from 'node:net';
import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
const valid=n=>Number.isSafeInteger(n)&&n>0;
const label=s=>typeof s==='string'&&s.length>0&&s.length<=128&&!/[\\/\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(s)?s:'-';
export function originRows(snapshot,previous){
  const at=snapshot?.time,dt=(at-previous?.at)/1000;
  if(snapshot?.state!=='ok'||!Array.isArray(snapshot.rows)||!valid(at))
    return {state:['off','unsupported'].includes(snapshot?.state)?snapshot.state:'error',rows:[]};
  const items=new Map(),samples=new Map(),links=new Map();
  const tuple=r=>[r.server,!!r.six,r.src,r.port].join('/');
  const validRow=r=>r&&valid(r.server)&&valid(r.src)&&valid(r.port)&&r.src<=65535&&r.port<=65535&&isIP(r.remote);
  const sockets=(snapshot.sockets||[]).slice(0,4096).filter(validRow);
  for(const link of (snapshot.links||[]).slice(0,4096)){
    if(!validRow(link))continue;
    const k=tuple(link);
    links.set(k,links.has(k)&&links.get(k)!==link.remote?null:link.remote);
  }
  for(const r of snapshot.rows.slice(0,2048)){
    if(!r||![r.pid,r.server,r.src,r.port].every(valid)||r.src>65535||r.port>65535||r.server===r.pid)continue;
    const app=label(r.client),proxy=label(r.proxy);
    if(proxy==='-')continue;
    const key=JSON.stringify(['origin',proxy,app,r.pid,r.server]);
    const id=JSON.stringify([key,!!r.six,r.src,r.port]);
    if(samples.has(id))continue;
    const group=items.get(key)||{app,proxy,pid:r.pid,key,originApp:true,count:0,up:0,down:0,tx:0,rx:0,flows:[]};
    const old=previous?.samples?.get(id);
    const measured=[r.tx,r.rx].every(n=>Number.isSafeInteger(n)&&n>=0);
    const fresh=measured&&old&&r.tx>=old.tx&&r.rx>=old.rx&&dt>0&&dt<=10;
    const endpoint=(r.six?'[::1]':'127.0.0.1')+':'+r.port;
    const row={app,proxy,server:r.server,remote:links.get(tuple(r)),originFlow:true,id,key:id,srcPort:r.src,endpoint,net:'tcp',pid:r.pid,
      tx:measured?r.tx:0,rx:measured?r.rx:0,unknown:!measured,warming:!fresh,
      up:fresh?(r.tx-old.tx)/dt:0,down:fresh?(r.rx-old.rx)/dt:0};
    samples.set(id,measured?{tx:r.tx,rx:r.rx}:null);
    group.count++;group.flows.push(row);
    for(const k of ['up','down','tx','rx'])group[k]+=row[k];
    if(!measured)group.unknown=true;
    if(!fresh)group.warming=true;
    items.set(key,group);
  }
  return {state:'ok',rows:[...items.values()],samples,sockets,at,capped:snapshot.rows.length>=2048||sockets.length>=4096||snapshot.links?.length>=4096};
}
export function sampleOrigins(done,ended){
  const exe=join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
  const file=fileURLToPath(new URL('../platform/origin-reader.ps1',import.meta.url));
  const child=spawn(exe,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',file,'-Owner',String(process.pid)],
    {windowsHide:true,stdio:['pipe','pipe','ignore']});
  let previous,finished=false;
  const finish=()=>{if(!finished){finished=true;ended()}};
  child.on('error',finish).on('close',finish);
  child.stdin.on('error',()=>{});
  createInterface({input:child.stdout}).on('line',line=>{
    try{previous=originRows(JSON.parse(line),previous)}catch{previous={state:'error',rows:[]}}
    done(previous);
  });
  return {kill(){child.stdin.end()}};
}
export function originWatcher(refresh,sample=sampleOrigins){
  let pending,generation=0,next=0,last=0;
  function clear(ui){
    if(!pending&&!ui.origins)return;
    generation++;
    pending?.kill();pending=null;next=0;
    ui.origins=null;
  }
  return {clear,update(ui,active,now=Date.now()){
    if(!active)return clear(ui);
    if(ui.frozen)return;
    if(pending&&now-last>18000)clear(ui);
    if(pending||now<next)return;
    const token=++generation;
    last=now;
    pending=sample(result=>{
      if(token!==generation)return;
      last=Date.now();
      if(ui.frozen)return;
      ui.origins=result;
      refresh();
    },()=>{
      if(token!==generation)return;
      pending=null;next=Date.now()+15000;
      ui.origins={state:'error',rows:[]};refresh();
    });
  }};
}
