import {randomBytes,randomInt} from 'node:crypto';
import {networkInterfaces} from 'node:os';

export const private4=['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16',
 '172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16',
 '198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/3'];
const special6=['2001::/23','2001:db8::/32','2002::/16','3fff::/20'];
export function config(c,peers,tun=false){
  const method='2022-blake3-aes-128-gcm',localhost='127.0.0.1';
  const api=randomInt(37000,39500),secret=randomBytes(32).toString('hex');
  const inbound=[],outbound=[{type:'direct',tag:'local',bind_interface:c.nic}],rules=[];
  const host=Object.values(networkInterfaces()).flat().filter(x=>!x.internal&&!x.scopeid)
    .map(x=>x.address+(x.family==='IPv4'?'/32':'/128'));
  for(const p of peers){
    const tag='in-'+p.name;
    inbound.push({type:'shadowsocks',tag,listen:c.self.ip,listen_port:p.port,method,password:p.rx});
    outbound.push({type:'shadowsocks',tag:p.name,server:p.ip,server_port:p.port,method,password:p.tx,bind_interface:'Tailscale'});
    rules.push({inbound:[tag],ip_cidr:[...private4,...special6,...host],action:'reject'},
      {inbound:[tag],source_ip_cidr:[p.ip+'/32'],ip_cidr:['0.0.0.0/0','2000::/3'],action:'route',outbound:'local'},
      {inbound:[tag],action:'reject'});
  }
  const candidates=outbound.map(x=>x.tag);
  for(const tag of ['best','best6'])outbound.push({type:'selector',tag,outbounds:candidates,default:'local',interrupt_exist_connections:false});
  const probes=candidates.map((name,i)=>{
    const tag='probe-'+name,port=api+3000+i,password=randomBytes(16).toString('hex');
    inbound.push({type:'socks',tag,listen:localhost,listen_port:port,users:[{username:'probe',password}]});
    rules.push({inbound:[tag],ip_cidr:[...private4,...special6,...host],action:'reject'},
      {inbound:[tag],action:'route',outbound:name});
    return {name,port,password};
  });
  if(tun){
    inbound.push({type:'tun',tag:'system',interface_name:'VirtualRouter0',address:['198.19.253.1/30',...(c.ipv6?['fd6a:8870:6565::1/126']:[])],
      mtu:1280,stack:'gvisor',auto_route:true,strict_route:false,route_address:['0.0.0.0/0',...(c.ipv6?['2000::/3']:[])],
      route_exclude_address:[...private4,...(c.ipv6?special6:[])]});
    rules.push({inbound:['system'],process_name:['tailscaled.exe','tailscale.exe','tailscale-ipn.exe'],action:'route',outbound:'local'},
      {inbound:['system'],port:53,ip_cidr:['198.19.253.2/32',...(c.ipv6?['fd6a:8870:6565::2/128']:[])],action:'hijack-dns'},
      {inbound:['system'],ip_version:6,action:'route',outbound:'best6'});
  }
  return {api,secret,probes,engine:{log:{level:'warn'},inbounds:inbound,outbounds:outbound,
    dns:{servers:[{tag:'system-dns',address:'udp://'+c.dns,detour:'local'},{tag:'aaaa',address:'udp://223.5.5.5',detour:'best'}],
      rules:[{domain_suffix:['.local','.lan','.ts.net','.home','.internal','.localhost','.localdomain','.arpa','.corp'],domain_regex:['^[^.]+\\.?$'],server:'system-dns'},{query_type:['AAAA'],server:'aaaa'}],
      final:'system-dns',strategy:c.ipv6?'prefer_ipv4':'ipv4_only'},
    route:{auto_detect_interface:true,rules,final:'best'},
    experimental:{clash_api:{external_controller:localhost+':'+api,secret}}}};
}
export async function api(plan,path,data){
  const r=await fetch('http://127.0.0.1:'+plan.api+path,{method:data?'PUT':'GET',headers:{Authorization:'Bearer '+plan.secret,'Content-Type':'application/json'},
    body:data?JSON.stringify(data):undefined,signal:AbortSignal.timeout(3000)});
  if(!r.ok)throw Error('Local selector status '+r.status);
  if(r.status!==204)return r.json();
}
export function score(name,tests){
  const total=tests.reduce((n,t)=>n+t.weight,0),ok=tests.filter(t=>t.ok);
  const points=ok.reduce((n,t)=>n+t.weight*(75+25/(1+t.ms/500)),0)/total;
  const ms=ok.map(t=>t.ms).sort((a,b)=>a-b);
  return {name,score:Math.round(points*10)/10,ok:ok.length,all:tests.length,ms:ms.length?ms[Math.floor(ms.length/2)]:0,tests};
}
export function choose(rows,state,margin=10,now=Date.now()){
  const best=[...rows].sort((a,b)=>b.score-a.score)[0],current=rows.find(x=>x.name===state.name);
  if(!best?.ok)return {name:'local',since:now,reason:'no healthy route'};
  if(!current?.ok)return {name:best.name,since:now,reason:'healthy route'};
  if(best.name===current.name||best.score-current.score<margin)return {name:current.name,since:state.since,reason:'stable'};
  if(state.next!==best.name||now-state.since<90000)return {...state,next:best.name,reason:'confirm next round'};
  return {name:best.name,since:now,reason:'confirmed improvement'};
}
