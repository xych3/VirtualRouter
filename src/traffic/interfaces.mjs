import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Usage} from './usage.mjs';

// Independent deltas per physical adapter. Never subtract an adapter that
// disappeared or bill old counters when a USB adapter is reinserted.
export function counters(){
  let prev=new Map(),last,tx=0,rx=0;
  const history=[];
  return (rows,at)=>{
    if(!Array.isArray(rows)||rows.length>1024||!Number.isFinite(at))throw Error('Invalid counters');
    const next=new Map(),ms=at-last;
    let sent=0,received=0,n=0;
    for(const row of rows){
      if(!Array.isArray(row)||row.length!==3||!row.every(x=>Number.isSafeInteger(x)&&x>=0))continue;
      const [id,a,b]=row;
      if(next.has(id))continue;
      next.set(id,{a,b});
      const old=prev.get(id);
      if(!old||ms<=0||ms>10000||a<old.a||b<old.b)continue;
      sent+=a-old.a;received+=b-old.b;n++;
    }
    prev=next;last=at;
    if(!n){history.length=0;return {at,count:next.size,ready:false}}
    tx+=sent;rx+=received;
    const up=sent*1000/ms,down=received*1000/ms;
    history.push({at,up,down});
    while(history.length>1&&at-history[0].at>300000)history.shift();
    return {at,ms,count:next.size,up,down,tx,rx,ready:true,history:history.slice()};
  };
}

// One request per engine snapshot. Hardware and TCP deltas cover the same
// interval. Never reuse a previous socket batch if the helper stalls.
export function physicalMeter(home,engine=0){
  const usage=new Usage(join(home,'physical'));
  const exe=join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
  const file=fileURLToPath(new URL('../platform/interface-reader.ps1',import.meta.url));
  const measure=counters(),mesh=counters(),tun=counters();
  const gaps=new Usage(join(home,'breakdown'));
  let proc,pending,retry=0,closed=false;
  function launch(){
    const child=spawn(exe,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',file,
      '-Owner',String(process.pid),'-Engine',String(engine)],{windowsHide:true,stdio:['pipe','pipe','ignore']});
    proc=child;
    const finish=()=>{
      if(child!==proc)return;
      proc=null;retry=Date.now()+15000;
      pending?.(null);pending=null;
    };
    child.once('error',finish).once('close',finish);
    child.stdin.on('error',finish);
    createInterface({input:child.stdout}).on('line',line=>{
      if(closed||child!==proc||!pending)return;
      const done=pending;pending=null;
      try{done(JSON.parse(line))}catch{done(null)}
    });
  }
  async function snapshot(){
    if(closed||Date.now()<retry||pending)return null;
    const startup=!proc;
    if(startup)try{launch()}catch{retry=Date.now()+15000;return null}
    const current=proc;
    return new Promise(resolve=>{
      const slow=setTimeout(()=>resolve(null),startup?2200:1200);
      const lost=setTimeout(()=>{if(current===proc)current.kill()},15000);
      pending=data=>{clearTimeout(slow);clearTimeout(lost);resolve(data)};
      current.stdin.write('sample\n');
    });
  }
  return {
    snapshot,
    update(data,now){
      try{
        const nic=measure(data?.cards||[],now);
        const layer=sample=>sample.ready?{up:sample.up,down:sample.down}:null;
        nic.mesh=layer(mesh(data?.mesh||[],now));
        nic.tun=layer(tun(data?.tun||[],now));
        if(nic.ready)usage.sample(now,nic.ms,[{source:'NIC',app:'-',exit:'-',up:nic.up,down:nic.down}]);
        return nic;
      }catch{return {ready:false,count:0}}
    },
    record(now,nic,rows){if(nic?.ready&&rows)gaps.sample(now,nic.ms,rows)},
    breakdown:now=>gaps.snapshots(now),
    usage:now=>usage.snapshots(now),
    close(){
      closed=true;pending?.(null);pending=null;
      if(proc){
        const child=proc;
        child.stdin.end();
        const kill=setTimeout(()=>child.kill(),4000);
        kill.unref();child.once('close',()=>clearTimeout(kill));
      }
      usage.flush();gaps.flush();
    }
  };
}
