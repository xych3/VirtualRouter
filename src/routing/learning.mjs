import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,renameSync,rmSync} from 'node:fs';
import {networkInterfaces} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {publicAddress} from './direct.mjs';

const run=promisify(execFile);
const day=86400000,windowMs=30*60000,capacity=256;
const digest=value=>createHash('sha256').update(value).digest('hex');
function adapter(nic){
  return JSON.stringify([nic,...(networkInterfaces()[nic]||[]).filter(x=>x.family==='IPv4').map(x=>[x.mac,x.cidr])]);
}
async function profile(nic){
  const script="$ErrorActionPreference='Stop';$i=(Get-NetAdapter -Physical|Where-Object Name -eq $env:VR_NIC|Select-Object -First 1).ifIndex;"+
    "$n=(Get-NetConnectionProfile -InterfaceIndex $i -ErrorAction SilentlyContinue).Name;"+
    "$g=(Get-NetRoute -InterfaceIndex $i -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue).NextHop;"+
    "[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($n -join ',')+'|'+($g -join ',')))";
  const {stdout}=await run(join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-Command',script],
    {env:{...process.env,VR_NIC:nic},timeout:9000,windowsHide:true});
  return stdout.trim();
}
function write(file,value){
  const tmp=file+'.new';
  writeFileSync(tmp,JSON.stringify(value),{mode:0o600});
  renameSync(tmp,file);
}

// One successful transfer is a candidate. Only independent quick responses promote a host.
// No subnet inference, replay, speculative connections or application payload inspection.
export class Learning {
  rows=new Map();
  epoch=0;hits=0;
  constructor(folder,key,log=()=>{},check=false){
    this.log=log;
    this.file=join(folder,'direct-history.json');
    this.path=join(folder,check?'direct-check-'+process.pid+'.json':'direct-routes.json');
    this.check=check;
    this.reset(key);
  }
  reset(key){
    this.epoch++;
    this.key=key;
    this.rows.clear();
    if(!this.check)try{
      const data=JSON.parse(readFileSync(this.file,'utf8'));
      if(data.key===key)for(const {ip,count,at} of data.entries.slice(-capacity)){
        if(publicAddress(ip)&&[1,2].includes(count)&&Number.isSafeInteger(at)&&at<=Date.now())
          this.rows.set(ip,{count,at});
      }
    }catch{}
    this.expire(Date.now());
    this.last=null;
    this.save();
  }
  save(){
    this.dirty=true;
    try{
      const entries=Array.from(this.rows,([ip,v])=>({ip,...v}));
      const ips=entries.filter(v=>v.count===2).map(v=>v.ip+'/32').sort();
      if(this.last!==ips.join(',')){
        write(this.path,{version:3,rules:ips.length?[{ip_cidr:ips}]:[]});
        this.last=ips.join(',');
      }
      if(!this.check)write(this.file,{key:this.key,entries});
      this.dirty=false;
    }catch(e){
      if(this.last===null)throw e;
      this.log('Direct history write delayed');
    }
  }
  expire(now){
    for(const [ip,r] of this.rows){
      if(now-r.at>=(r.count===2?day:windowMs)){this.rows.delete(ip);this.dirty=true}
    }
  }
  has(ip,now=Date.now()){
    const r=this.rows.get(ip);
    return r?.count===2&&now-r.at<day;
  }
  response(ip,elapsed,epoch,now=Date.now()){
    if(this.closed||epoch!==this.epoch||!publicAddress(ip)||!(elapsed>=0&&elapsed<=100))return;
    this.expire(now);
    const prior=this.rows.get(ip);
    if(prior&&now-prior.at<(prior.count===1?2000:60000))return;
    if(!prior&&this.rows.size>=capacity){
      const first=[...this.rows].sort((a,b)=>a[1].count-b[1].count||a[1].at-b[1].at)[0];
      if(first[1].count===2)return;
      this.rows.delete(first[0]);
    }
    this.rows.set(ip,{at:now,count:prior?2:1});
    this.save();
  }
  fail(ip,epoch){
    if(!this.closed&&epoch===this.epoch&&this.rows.delete(ip))this.save();
  }
  stats(now=Date.now()){
    this.expire(now);
    if(this.dirty)this.save();
    const hosts=[...this.rows.values()].filter(x=>x.count===2).length;
    return {hosts,pending:this.rows.size-hosts,hits:this.hits};
  }
  close(){
    this.closed=true;
    clearInterval(this.timer);
    if(this.check)rmSync(this.path,{force:true});
  }
}
export async function startLearning(folder,nic,log,check){
  if(check)return new Learning(folder,'check',log,true);
  let local=adapter(nic),name=await profile(nic).catch(()=>'');
  const learner=new Learning(folder,digest(local+name),log);
  let busy=false,last=Date.now();
  learner.timer=setInterval(async()=>{
    if(busy)return;
    const current=adapter(nic);
    if(current===local&&Date.now()-last<300000)return;
    busy=true;
    try{
      const next=await profile(nic).catch(()=>current===local?name:'');
      if(!learner.closed&&(current!==local||next!==name)){
        learner.reset(digest(current+next));
        local=current;name=next;
      }
    }catch{log('Direct network refresh failed')}
    finally{busy=false;last=Date.now()}
  },5000);
  learner.timer.unref();
  return learner;
}
