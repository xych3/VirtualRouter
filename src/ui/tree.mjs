import {splitOrigins} from '../traffic/attribution.mjs';
// Favorite order is local to siblings. Selection follows stable keys as rows move.
export const keyOf=r=>r.id||r.key;
export const proxyApp=app=>/^(?:(?:verge-|clash-)?mihomo|xray|v2ray|clash|sing-box|clash-meta)(?:[-_].*)?$/i.test(app);
export function pinned(rows,u,compare){
  if(!u.pins?.size)return compare?rows.sort(compare):rows;
  const rank=new Map([...(u.pins||[])].map((k,i)=>[k,i]));
  return rows.sort((a,b)=>(rank.get(keyOf(a))??Infinity)-(rank.get(keyOf(b))??Infinity)||compare?.(a,b)||0);
}
const groupKey=r=>JSON.stringify([!r.inbound&&proxyApp(r.app)?'proxy':r.inbound?'peer':'app',r.source,r.app.toLowerCase()]);
const blank=()=>({up:0,down:0,tx:0,rx:0,count:0,tcp:0,udp:0,exits:[]});
function add(group,row){
  for(const name of ['up','down','tx','rx','count','tcp','udp'])group[name]+=row[name]||0;
  if(!group.exits.includes(row.exit))group.exits.push(row.exit);
}
function display(group){
  group.exits.sort();
  group.exit=group.exits.join('/');
  return group;
}
// Merge siblings only. TUN and peer counters stay separate from the
// application-side loopback counters underneath a local proxy.
export function roots(rows,identify){
  const groups=new Map();
  for(const r of rows){
    const key=groupKey(r);
    const group=groups.get(key)||{...r,...blank(),overlay:0,native:0,missing:0,key,proxyRoot:!r.inbound&&(proxyApp(r.app)||typeof identify==='function'&&identify(r))};
    group.overlay+=r.overlay||0;
    group.native+=r.native||0;group.missing+=r.missing||0;
    add(group,r);groups.set(key,group);
  }
  return [...groups.values()].map(display);
}
function byApplication(rows){
  const groups=new Map();
  let total=0;
  for(const r of rows){
    const name=r.app.toLowerCase();
    const key=JSON.stringify(['client',r.proxy.toLowerCase(),name]);
    const g=groups.get(key)||{...blank(),app:r.app,proxy:r.proxy,originApp:true,key,pids:new Set(),flows:[],
      confirmed:0,unknown:false,warming:true,inferred:false};
    if(r.pid)g.pids.add(r.pid);
    if(r.exe)g.exe=r.exe;
    g.unknown||=!!r.unknown;
    g.inferred||=!!r.inferred;
    if(r.resolved)g.confirmed+=r.count;
    for(const f of r.flows){
      g.flows.push(f);
      if(!f.warming)g.warming=false;
    }
    add(g,r);
    total+=r.up+r.down;
    groups.set(key,g);
  }
  return [...groups.values()].map(g=>({
    ...display(g),pids:[...g.pids],scopeTotal:total,resolved:g.confirmed===g.count,
    source:!g.pids.size?'PROXY':g.pids.size===1?'PID '+[...g.pids][0]:'PID x'+g.pids.size
  }));
}
const matches=(r,q)=>[r.source,r.app,r.exit,r.proxy,r.endpoint,r.domains,r.net,r.pid,r.pids,r.srcPort].join(' ').toLowerCase().includes(q);
export function tree(groups,raw,u,showIdle,decorate,compare,path){
  const byKey=new Map(),q=u.query.trim().toLowerCase(),out=[],present=new Set();
  for(const r of raw){
    if(r.forced||!r.inbound&&proxyApp(r.app))continue;
    const key=groupKey(r);
    if((!u.expanded.has(key)&&!q)||(!showIdle&&r.up+r.down===0))continue;
    if(!byKey.has(key))byKey.set(key,[]);
    byKey.get(key).push({...decorate(r,u),child:true,parentKey:key});
  }
  const routed=u.meterOn?splitOrigins(u.origins,raw):new Map();
  for(const f of raw){
    if(!f.forced)continue;
    const owner=u.portRules?.find(r=>r.port===f.egressPort)?.app;
    if(!owner)continue;
    const key=owner.toLowerCase(),rows=routed.get(key)||[];
    rows.push({...f,proxy:owner,count:1,exit:owner,flows:[{...f,originFlow:true,exit:owner,proxy:owner}]});
    routed.set(key,rows);
  }
  for(const r of groups){
    present.add(r.key);
    if(r.other){
      const full=!q||matches(r,q);
      const parts=r.parts.filter(x=>full||matches(x,q));
      if(!parts.length)continue;
      const open=u.expanded.has(r.key)||!full;
      out.push({...r,open,branch:true});
      if(open)out.push(...parts);
      continue;
    }
    const match=!q||matches(r,q)||path(r,u.self).toLowerCase().includes(q);
    const children=[];
    const clients=r.proxyRoot?byApplication(routed.get(r.app.toLowerCase())||[]):[];
    for(const a of pinned(clients,u,compare)){
      // An observed process-wide route is a hint, never a socket match.
      // Keep ambiguous or incomplete samples unassigned.
      if(!a.confirmed&&r.exits.length===1&&r.exit!=='-'&&!u.origins?.capped&&!u.truncated&&
         !a.flows.some(f=>f.remote!==undefined)){
        a.hint=r.exit;
        a.flows=a.flows.map(f=>({...f,hint:r.exit}));
      }
      present.add(a.key);
      if(!showIdle&&!a.warming&&a.up+a.down===0)continue;
      const full=match||matches(a,q)||path(a,u.self).toLowerCase().includes(q);
      const flows=a.flows.filter(f=>(showIdle||f.warming||f.up+f.down>0)&&(full||matches(f,q)));
      if(!full&&!flows.length)continue;
      const open=u.expanded.has(a.key)||!full;
      children.push({...a,child:true,parentKey:r.key,branch:true,open});
      if(open)for(const flow of pinned(flows,u,compare))children.push({...flow,child:true,parentKey:a.key,rootKey:r.key,scopeTotal:a.scopeTotal});
    }
    if(!r.proxyRoot){
      const list=byKey.get(r.key)||[];
      children.push(...pinned(match?list:list.filter(x=>matches(x,q)),u,compare));
    }
    if(!match&&!children.length)continue;
    const open=u.expanded.has(r.key)||!match;
    out.push({...r,open,branch:true,clients:clients.length,unresolved:clients.filter(a=>!a.resolved).length});
    if(open)out.push(...children);
  }
  if(!q&&!u.frozen)for(const key of u.expanded)if(!present.has(key))u.expanded.delete(key);
  return out;
}

// Reserve slots for ancestors that scrolled off the top. Return real item
// indices so pointer hits, arrows and folding all refer to the same entries.
export function viewport(items,u){
  const height=u.height,indices=new Map(items.map((r,i)=>[keyOf(r),i]));
  let start=Math.max(0,Math.min(u.offset,u.index,items.length-height));
  let sticky=[];
  for(;;){
    const r=items[start];
    sticky=[r?.rootKey,r?.parentKey].filter(Boolean).map(k=>indices.get(k)).filter(i=>i<start).slice(0,height-1);
    if(u.index<start+height-sticky.length)break;
    start=u.index-height+1+sticky.length;
  }
  u.offset=start;
  for(let i=start;i<items.length&&sticky.length<height;i++)sticky.push(i);
  return sticky;
}
