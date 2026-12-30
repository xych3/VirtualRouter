import {randomBytes,randomInt} from 'node:crypto';
import {networkInterfaces} from 'node:os';
import {writeFileSync,renameSync,rmSync} from 'node:fs';
import {join} from 'node:path';
export const tunName='VirtualRouter';

export const private4=['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16',
 '172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16',
 '198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/3'];
export const special6=['2001::/23','2001:db8::/32','2002::/16','3fff::/20'];
export function protectedNetworks(c,adapters=networkInterfaces(),onLink=true){
  const names=new Set([c.nic,...(c.fallbackNics||[]),...(c.protectedAdapters||[])]);
  const cidrs=new Set();
  for(const [name,rows] of Object.entries(adapters))for(const r of rows){
    if(r.internal||r.scopeid||name===tunName)continue;
    const six=r.family==='IPv6';
    cidrs.add(r.address+(six?'/128':'/32'));
    // Keep on-link prefixes away from authenticated forwarding clients.
    // sing-box accepts host/prefix notation and masks it on input.
    if(onLink&&names.has(name)&&r.cidr&&Number(r.cidr.split('/')[1])>=(six?16:8))
      cidrs.add(r.cidr);
  }
  return [...cidrs].sort();
}
export function localBoundary(folder,c){
  const path=join(folder,'local-networks-'+process.pid+'.json');
  const hostPath=join(folder,'local-hosts-'+process.pid+'.json');
  let previous,previousHost;
  function writeIfChanged(target,prev,ip_cidr){
    const data=JSON.stringify({version:3,rules:ip_cidr.length?[{ip_cidr}]:[]});
    if(prev===data)return prev;
    writeFileSync(target+'.new',data,{mode:0o600});
    renameSync(target+'.new',target);
    return data;
  }
  function refresh(adapters=networkInterfaces()){
    previous=writeIfChanged(path,previous,protectedNetworks(c,adapters,true));
    previousHost=writeIfChanged(hostPath,previousHost,protectedNetworks(c,adapters,false));
  }
  refresh();
  return {path,hostPath,refresh,close(){
    for(const f of [path,path+'.new',hostPath,hostPath+'.new'])rmSync(f,{force:true});
  }};
}
export function config(c,peers,tun=false){
  const method='2022-blake3-aes-128-gcm',localhost='127.0.0.1';
  const api=randomInt(37000,39500),secret=randomBytes(32).toString('hex');
  const inbound=[],outbound=[{type:'direct',tag:'local',bind_interface:c.nic}],rules=[];
  // Do not embed stale addresses in static rules when the matching
  // rule set is refreshed. Keep static protection in standalone plans.
  const host=c.localBoundary?[]:protectedNetworks(c);
  const selfHost=c.localHostBoundary?[]:protectedNetworks(c,undefined,false);
  const localRule=(tag,set='local-networks')=>(set==='local-hosts'?c.localHostBoundary:c.localBoundary)?[{inbound:[tag],rule_set:[set],action:'reject'}]:[];
  for(const p of peers){
    const tag='in-'+(p.tag||p.name);
    inbound.push({type:'shadowsocks',tag,listen:p.bind||c.self.ip,listen_port:p.port,method,password:p.rx,udp_timeout:'2m'});
    outbound.push({type:'shadowsocks',tag:p.tag||p.name,server:p.ip,server_port:p.port,method,password:p.tx,bind_interface:p.nic||'Tailscale',...(c.tunnelUdpOverTcp===true&&!p.bind?{udp_over_tcp:{enabled:true,version:2}}:{})});
    rules.push(...localRule(tag),{inbound:[tag],ip_cidr:[...private4,...special6,...host],action:'reject'},
      {inbound:[tag],source_ip_cidr:[p.ip+'/32'],ip_cidr:['0.0.0.0/0','2000::/3'],action:c.relayOnly?'reject':'route',...(c.relayOnly?{}:{outbound:'local'})},
      {inbound:[tag],action:'reject'});
  }
  const candidates=outbound.map(x=>x.tag).filter(x=>!c.relayOnly||x.endsWith('@lan'));
  if(!candidates.length)throw Error('No relay candidate');
  for(const tag of ['best','best6'])outbound.push({type:'selector',tag,outbounds:candidates,default:candidates[0],interrupt_exist_connections:false});
  const probes=candidates.map((name,i)=>{
    const tag='probe-'+name,port=api+3000+i,password=randomBytes(16).toString('hex');
    const localOnly=name==='local';
    const set=localOnly&&c.localHostBoundary?'local-hosts':'local-networks';
    const deny=localOnly?selfHost:host;
    inbound.push({type:'socks',tag,listen:localhost,listen_port:port,users:[{username:'probe',password}]});
    rules.push(...localRule(tag,set),
      {inbound:[tag],ip_cidr:[...private4,...special6,...deny],action:'reject'},
      {inbound:[tag],ip_cidr:['0.0.0.0/0','2000::/3'],action:'route',outbound:name},
      {inbound:[tag],action:'reject'});
    return {name,port,password};
  });
  if(tun){
    inbound.push({type:'tun',tag:'system',interface_name:tunName,address:['198.19.253.1/30',...(c.ipv6?['fd6a:8870:6565::1/126']:[])],
      mtu:1280,stack:'gvisor',auto_route:true,strict_route:false,dns_mode:'native',
      dns_address:['198.19.253.2',...(c.ipv6?['fd6a:8870:6565::2']:[])],
      route_address:['0.0.0.0/0',...(c.ipv6?['2000::/3']:[])],
      route_exclude_address:[...private4,...(c.relayOnly?[]:c.direct?.exclude||[]),...(c.ipv6?special6:[])]});
    // If a physical bind ever falls back into our own TUN, drop the
    // second traversal before a selector can create a new outbound dial.
    if(c.engine)rules.push({inbound:['system'],process_path:[c.engine],action:'reject',method:'drop'});
    rules.push({inbound:['system'],process_name:['tailscaled.exe','tailscale.exe','tailscale-ipn.exe'],action:'route',outbound:'local'},
      {inbound:['system'],port:53,ip_cidr:['198.19.253.2/32',...(c.ipv6?['fd6a:8870:6565::2/128']:[])],action:'hijack-dns'});
    // A local exit is still inside TUN. Do not create host routes shared by other apps.
    const apps=c.direct?.remoteApps;
    if(!c.relayOnly&&apps?.length){
      const local={inbound:['system'],action:'route',outbound:'local'};
      if(apps.includes('AweSun.exe'))rules.push({...local,network:'udp',process_name:['AweSun.exe'],udp_timeout:'30s'});
      rules.push({...local,process_name:apps});
    }
    rules.push({inbound:['system'],ip_version:6,action:'route',outbound:'best6'});
  }
  return {api,secret,probes,engine:{log:{level:'warn'},inbounds:inbound,outbounds:outbound,
    dns:{servers:[
      {tag:'system-dns',type:c.relayOnly?'tcp':'udp',server:c.dns,...(c.relayOnly?{detour:'best'}:{bind_interface:c.nic})},
      {tag:'aaaa',type:c.relayOnly||c.publicDnsViaExit===true?'tcp':'udp',server:'223.5.5.5',detour:'best'}],
      rules:[{domain_suffix:['.local','.lan','.ts.net','.home','.internal','.localhost','.localdomain','.arpa','.corp'],domain_regex:['^[^.]+\\.?$'],...(c.relayOnly?{action:'reject'}:{action:'route',server:'system-dns'})},{query_type:c.publicDnsViaExit===true?['A','AAAA']:['AAAA'],action:'route',server:'aaaa'}],
      final:'system-dns',strategy:c.ipv6?'prefer_ipv4':'ipv4_only'},
    route:{...((c.localBoundary||c.localHostBoundary)?{rule_set:[
      ...(c.localBoundary?[{tag:'local-networks',type:'local',format:'source',path:c.localBoundary}]:[]),
      ...(c.localHostBoundary?[{tag:'local-hosts',type:'local',format:'source',path:c.localHostBoundary}]:[])
    ]}:{}),default_domain_resolver:'system-dns',auto_detect_interface:!c.relayOnly,rules,final:'best'},
    experimental:{clash_api:{external_controller:localhost+':'+api,secret}}}};
}
export async function closePeerFlow(plan,id){
  if(!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id))throw Error('Invalid flow ID');
  const r=await fetch('http://127.0.0.1:'+plan.api+'/connections/'+id,
    {method:'DELETE',headers:{Authorization:'Bearer '+plan.secret},signal:AbortSignal.timeout(1000)});
  if(!r.ok)throw Error('Flow cleanup failed');
}
export async function api(plan,path,data){
  const r=await fetch('http://127.0.0.1:'+plan.api+path,{method:data?'PUT':'GET',headers:{Authorization:'Bearer '+plan.secret,'Content-Type':'application/json'},
    body:data?JSON.stringify(data):undefined,signal:AbortSignal.timeout(3000)});
  if(!r.ok)throw Error('Local selector status '+r.status);
  if(r.status!==204)return r.json();
}
export function confirmedV6(rows,selected){
  return selected&&rows.some(r=>r.name===selected&&r.v6===true)?selected:'-';
}
export function score(name,tests){
  const good=tests.filter(t=>t.ok).map(x=>Math.max(1,x.ms)).sort((a,b)=>a-b);
  const n=good.length;
  const ms=n?Math.round((good[(n-1)>>1]+good[n>>1])/2):0;
  // SCORE is a monotonic display of latency. Reachability gates admission separately.
  const score=n?Math.round(1000/(1+ms/1000))/10:0;
  // An authenticated HTTP policy denial is neither usable content nor
  // a transport failure. Keep the status visible, require a quorum.
  const denied=tests.filter(x=>[403,418,429].includes(x.code)).length;
  const all=Math.max(Math.ceil(tests.length/2),tests.length-denied);
  return {name,score,ok:n,all,ms,tests,...(denied?{denied,tested:tests.length}:{})};
}
export function rankPaths(rows){
  const live=rows.filter(x=>x.ok&&x.ms>0);
  const most=Math.max(0,...live.map(x=>x.ok));
  // Small site differences never outweigh latency. Exclude large coverage gaps.
  const pool=live.filter(x=>x.ok>=Math.ceil(most*0.65)&&x.ok>=Math.ceil(x.all*0.35));
  const usable=pool.length?pool:live.filter(x=>x.ok===most);
  return usable.sort((a,b)=>a.ms-b.ms||b.ok-a.ok||a.name.localeCompare(b.name));
}
export function choose(rows,state,margin=5,now=Date.now()){
  const ranked=rankPaths(rows);
  const best=ranked[0],current=ranked.find(x=>x.name===state.name);
  if(!best)return {name:'local',since:now,reason:'no healthy route'};
  if(!current)return {name:best.name,since:now,reason:'fastest available'};
  const gain=current.ms-best.ms;
  if(best===current||gain<Math.max(30,current.ms*margin/100))
    return {name:current.name,since:state.since,reason:'stable'};
  if(gain>=Math.max(200,current.ms*0.30)||current.ms>=3000)
    return {name:best.name,since:now,reason:'large latency gain'};
  if(state.next!==best.name||now-state.since<60000)return {...state,next:best.name,reason:'confirm latency'};
  return {name:best.name,since:now,reason:'lower median'};
}

// Rank before filtering so a weak alternative cannot displace the only working exit.
// Overlay and wired aliases represent the same physical peer.
export function defaultPaths(rows,self,records,family,now=Date.now()){
  const ranked=rankPaths(rows);
  const forward=ranked.filter(row=>{
    if(row.name==='local')return true;
    const peer=records.get(row.name.split('@')[0]);
    return !peer?.tun||now-peer.time>=16000||peer[family]?.split('@')[0]!==self;
  });
  return forward.length?forward:ranked;
}
