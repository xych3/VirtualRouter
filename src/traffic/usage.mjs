// 5-minute buckets, one private file per UTC day. Never store destinations,
// connection IDs, process paths or DNS hints. All amounts are byte deltas.
import {mkdirSync,readFileSync,writeFileSync,renameSync,unlinkSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
const day=86400000,period=300000;
const bucket=at=>Math.floor(at/period)*period;
const fileName=d=>'usage-'+d+'.json';
const dayNumber=t=>Math.floor(t/day);
const sum=()=>({tx:0,rx:0});
const add=(row,tx,rx)=>{row.tx+=tx;row.rx+=rx};
const valid=n=>Number.isSafeInteger(n)&&n>=0;
// A locked or full status directory must not take down a healthy data plane.
// Persist only the public portion before attaching any local UI details.
export function persistSummary(file,status){
  try{
    const {detail,exceptions,devices,remoteApps,...publicStatus}=status;
    writeFileSync(file+'.new',JSON.stringify(publicStatus),{mode:0o600});
    renameSync(file+'.new',file);
    return true;
  }catch{return false}
}
export class Usage {
  data=new Map(); dirty=new Set(); unreadable=new Set(); flushAt=0; next=0; failed=false;
  constructor(home,now=Date.now()){
    this.dir=join(home,'usage');
    this.today=dayNumber(now);
    try{
      mkdirSync(this.dir,{recursive:true,mode:0o700});
      for(const d of this.files()){
        if(d<this.today-30){unlinkSync(this.file(d));continue}
        if(d>this.today)continue;
        try{
          const rows=JSON.parse(readFileSync(this.file(d),'utf8'));
          if(!Array.isArray(rows)||rows.length>day/period)throw Error('Invalid day');
          for(const [time,ms,entries] of rows){
            if(!valid(time)||time!==bucket(time)||dayNumber(time)!==d||!valid(ms)||ms>period)throw Error('Invalid bucket');
            if(!Array.isArray(entries)||entries.length>34)throw Error('Invalid rows');
            const list=new Map();
            for(const r of entries){
              if(!Array.isArray(r)||r.length!==6||!r.slice(0,3).every(v=>typeof v==='string'&&v.length<=100))throw Error('Invalid group');
              if(typeof r[3]!=='boolean'||!valid(r[4])||!valid(r[5]))throw Error('Invalid size');
              list.set(JSON.stringify(r.slice(0,4)),r);
            }
            this.data.set(time,{ms,list});
          }
        }catch{this.unreadable.add(d);this.gap=true}
      }
    }catch{this.failed=true}
  }
  file(d){return join(this.dir,fileName(d))}
  files(){return readdirSync(this.dir).flatMap(n=>/^usage-[0-9]{5}\.json$/.test(n)?[Number(n.slice(6,-5))]:[])}
  sample(now,interval,groups){
    const at=bucket(now),date=dayNumber(now);
    if(this.today!==date){
      this.flush();this.today=date;
      for(const key of this.data.keys())if(dayNumber(key)<date-30)this.data.delete(key);
      for(const d of this.dirty)if(d<date-30)this.dirty.delete(d);
      for(const d of this.unreadable)if(d<date-30)this.unreadable.delete(d);
      this.gap=this.unreadable.size>0;
      try{for(const d of this.files())if(d<date-30)unlinkSync(this.file(d))}catch{this.failed=true}
    }
    if(interval>0&&interval<=10000){
      const row=this.data.get(at)||{ms:0,list:new Map()};
      row.ms=Math.min(period,row.ms+interval);
      for(const g of groups){
        const tx=Math.round(g.up*interval/1000),rx=Math.round(g.down*interval/1000);
        if(!valid(tx)||!valid(rx)||!(tx||rx))continue;
        let dims=[g.source,g.app,g.exit,!!g.inbound];
        let key=JSON.stringify(dims);
        if(!row.list.has(key)&&row.list.size>=32){
          dims=['其他','-','-',!!g.inbound];key=JSON.stringify(dims);
        }
        const entry=row.list.get(key)||[...dims,0,0];
        entry[4]+=tx;entry[5]+=rx;row.list.set(key,entry);
      }
      this.data.set(at,row);
      // Do not replace a damaged day with only the bytes observed since restart.
      if(!this.unreadable.has(date))this.dirty.add(date);
    }
    if(now>=this.flushAt){this.flush();this.flushAt=now+30000}
  }
  flush(){
    try{
      for(const d of this.dirty){
        const file=this.file(d),rows=[];
        for(const [time,row] of this.data)if(dayNumber(time)===d)rows.push([time,row.ms,[...row.list.values()]]);
        writeFileSync(file+'.new',JSON.stringify(rows),{mode:0o600});
        renameSync(file+'.new',file);this.dirty.delete(d);
      }
      this.failed=false;
    }catch{this.failed=true}
  }
  snapshots(now=Date.now()){
    if(this.cached&&now>=this.next-10000&&now<this.next)return this.cached;
    this.next=now+10000;
    const result={warning:this.unreadable.has(this.today)?'当日文件不可读，新增统计仅保留在内存':this.failed?'本机流量记录写入失败':this.gap?'部分时间段记录不可读':''};
    for(const days of [1,7,30]){
      const from=now-days*day,series=days===1?24:days;
      const stat={local:sum(),peer:sum(),all:sum(),covered:0,bins:Array.from({length:series},sum)};
      const keys=new Map();
      for(const [time,row] of this.data){
        if(time<=from-period||time>now)continue;
        stat.covered+=row.ms;
        const bin=stat.bins[Math.max(0,series-1-Math.floor((now-time)/(days===1?3600000:day)))];
        for(const [key,[source,app,exit,inbound,tx,rx]] of row.list){
          const group=keys.get(key)||{source,app,exit,inbound,key,...sum()};
          add(group,tx,rx);keys.set(key,group);
          add(stat.all,tx,rx);add(inbound?stat.peer:stat.local,tx,rx);add(bin,tx,rx);
        }
      }
      const ranked=[...keys.values()].sort((a,b)=>b.tx+b.rx-a.tx-a.rx);
      stat.groups=ranked;
      if(ranked.length>256){
        // Keep the totals reconcilable without increasing the IPC row budget.
        const rest=new Map();
        stat.groups=ranked.slice(0,254);
        for(const row of ranked.slice(254)){
          const key='rest:'+row.inbound;
          const item=rest.get(key)||{source:'其他',app:'未列出',exit:'-',inbound:row.inbound,key,...sum()};
          add(item,row.tx,row.rx);rest.set(key,item);
        }
        stat.groups.push(...rest.values());
      }
      result[days]=stat;
    }
    return this.cached=result;
  }
}
