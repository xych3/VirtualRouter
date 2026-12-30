// The controller describes the proxy leg, Windows owns its PID, and the
// TUN records its actual egress. Never assume a fixed policy was applied.
const socketKey=(ip,src,dst)=>[ip,src,dst].join('/');
const one=set=>set?.size===1?[...set][0]:null;
function mark(map,key,exit){
  if(!map.has(key))map.set(key,new Set());
  map.get(key).add(exit||null);
}
export function splitOrigins(snapshot,raw){
  const result=new Map();
  if(!snapshot?.rows?.length)return result;
  const tun=new Map(),all=new Map(),targets=new Map(),ownerExits=new Map();
  for(const r of raw){
    if(r.inbound||r.forced)continue;
    const app=r.app.toLowerCase(),exit=r.exit&&r.exit!=='-'?r.exit:null;
    mark(all,app,exit);
    if(r.net!=='tcp'||!r.address||!r.srcPort)continue;
    const id=socketKey(r.address,r.srcPort,r.port||Number(r.endpoint?.split(':').at(-1)));
    mark(tun,app+'/'+id,exit);
  }
  const proxyNames=new Map();
  for(const a of snapshot.rows)for(const flow of a.flows)proxyNames.set(flow.server,a.proxy.toLowerCase());
  for(const s of snapshot.sockets||[]){
    const app=proxyNames.get(s.server);
    if(!app)continue;
    const exit=one(tun.get(app+'/'+socketKey(s.remote,s.src,s.port)));
    mark(targets,s.server+'/'+s.remote,exit);
    mark(ownerExits,s.server,exit);
  }
  for(const a of snapshot.rows){
    const proxy=a.proxy.toLowerCase(),parts=new Map();
    for(const f of a.flows){
      if(/^sing-box$/i.test(a.app)&&raw.some(r=>r.forced&&r.egressPort===f.port))continue;
      // An unknown upstream on a multiplexed proxy must never be split by
      // connection count or bytes. Require agreement of every candidate.
      const owner=one(ownerExits.get(f.server));
      const unique=owner&&owner===one(all.get(proxy));
      const matched=f.remote?one(targets.get(f.server+'/'+f.remote)):null;
      const exit=snapshot.capped?null:matched||(f.remote===undefined&&unique?owner:null);
      const key=JSON.stringify([a.key,exit]);
      const row=parts.get(key)||{app:a.app,proxy:a.proxy,pid:a.pid,originApp:true,key,exit:exit||a.proxy,
        resolved:!!exit,count:0,up:0,down:0,tx:0,rx:0,flows:[]};
      row.count++;row.flows.push({...f,resolved:!!exit,inferred:!!exit&&!matched,exit:row.exit});
      for(const field of ['up','down','tx','rx'])row[field]+=f[field]||0;
      if(f.unknown)row.unknown=true;
      if(f.warming)row.warming=true;
      if(exit&&!matched)row.inferred=true;
      parts.set(key,row);
    }
    if(!result.has(proxy))result.set(proxy,[]);
    result.get(proxy).push(...parts.values());
  }
  return result;
}
