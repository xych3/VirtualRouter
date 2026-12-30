import {connect,isIPv4,BlockList} from 'node:net';
import {networkInterfaces} from 'node:os';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {private4} from './routes.mjs';

const reserved=new BlockList();
for(const prefix of private4){
  const [address,len]=prefix.split('/');
  reserved.addSubnet(address,Number(len));
}
export const publicAddress=ip=>isIPv4(ip)&&!reserved.check(ip);
function valid(ok){if(!ok)throw Error('Invalid direct policy')}
function port(n){valid(Number.isInteger(n)&&n>=1&&n<=65535);return n}
function network(value,strict=true){
  valid(typeof value==='string');
  const [address,bits='32',...rest]=value.split('/');
  valid(!rest.length&&isIPv4(address)&&/^(?:[89]|[12]\d|3[0-2])$/.test(bits));
  const n=address.split('.').reduce((v,x)=>v*256+Number(x),0);
  const base=(n&(-1<<(32-Number(bits))))>>>0;
  valid(!strict||base===n);
  return [24,16,8,0].map(i=>(base>>>i)&255).join('.')+'/'+bits;
}
export function parseDirect(data={}){
  valid(data&&typeof data==='object'&&!Array.isArray(data));
  const {networks=[],servers=[],ports=[22,873],connected=true,learn=true,remoteApps=[]}=data;
  valid(Object.keys(data).every(k=>['networks','servers','ports','connected','learn','remoteApps'].includes(k)));
  valid(typeof learn==='boolean'&&typeof connected==='boolean'&&[networks,servers,ports].every(x=>Array.isArray(x)&&x.length<=32));
  valid(Array.isArray(remoteApps)&&remoteApps.length<=3&&remoteApps.every(x=>['AweSun.exe','RustDesk.exe','ToDesk.exe'].includes(x)));
  const prefixes=networks.map(x=>network(x));
  const targets=servers.map(s=>{
    valid(isIPv4(s?.ip)&&!reserved.check(s.ip));
    return {ip:s.ip,port:port(s.port)};
  });
  return {remoteApps:[...new Set(remoteApps)],networks:prefixes,servers:targets,ports:[...new Set(ports.map(port))],connected,learn};
}
export function readDirect(home){
  let raw;
  try{raw=readFileSync(join(home,'direct.json'),'utf8')}
  catch(e){if(e.code==='ENOENT')return parseDirect();throw e}
  try{return parseDirect(JSON.parse(raw.replace(/^\uFEFF/,'')))}
  catch{throw Error('Invalid direct policy')}
}
// Only configured endpoints are checked, before installing TUN. Never send application data.
function reachable({ip,port}){
  return new Promise(resolve=>{
    const socket=connect({host:ip,port,family:4});
    const finish=ok=>{socket.destroy();resolve(ok)};
    socket.setTimeout(2200,()=>finish(false));
    socket.once('error',()=>finish(false));
    socket.once('connect',()=>finish(true));
  });
}
export async function directPlan(c,policy,interfaces=networkInterfaces(),test=reachable){
  if(c.relayOnly)return {exclude:[],ports:[],servers:[],ready:0,total:0};
  const extra=new Set(policy.networks);
  if(policy.connected){
    for(const name of [c.nic,...(c.fallbackNics||[])]){
      for(const r of interfaces[name]||[]){
        if(r.family!=='IPv4'||r.internal||!r.cidr||reserved.check(r.address))continue;
        if(Number(r.cidr.split('/')[1])>=8)extra.add(network(r.cidr,false));
      }
    }
  }
  const results=await Promise.all(policy.servers.map(test));
  const ready=policy.servers.filter((_,i)=>results[i]);
  for(const {ip} of ready)extra.add(ip+'/32');
  return {exclude:[...extra],remoteApps:policy.remoteApps,learn:policy.learn,ports:policy.ports,servers:policy.servers,ready:ready.length,total:results.length};
}
