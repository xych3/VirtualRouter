import {userAgent} from '../runtime/version.mjs';
import {connect,isIPv4} from 'node:net';
import {connect as tls} from 'node:tls';
import {lookup} from 'node:dns/promises';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {dial,take,publicTarget} from './switch.mjs';

export function requestFor(ip,port=443){
  if(!publicTarget(ip,port))throw Error('Non-public probe target');
  if(isIPv4(ip))return Buffer.from([5,1,0,1,...ip.split('.').map(Number),port>>8,port&255]);
  const [a,b]=ip.split('::').map(x=>x?x.split(':'):[]);
  const groups=b?[...a,...Array(8-a.length-b.length).fill('0'),...b]:a;
  if(groups.length!==8||ip.includes('.')||ip.includes('%'))throw Error('Unsupported address');
  const bytes=Buffer.alloc(22);
  bytes.set([5,1,0,4]);groups.forEach((g,i)=>bytes.writeUInt16BE(parseInt(g,16),4+2*i));
  bytes.writeUInt16BE(port,20);return bytes;
}

// Resolve once per target and round. Every peer must see the same numeric
// address. The probe listener never accepts domain destinations.
export function roundLookup(resolve=lookup){
  const entries=new Map();
  return name=>{
    if(!entries.has(name))entries.set(name,new Promise(done=>{
      const timer=setTimeout(()=>done(null),2500);
      resolve(name,{family:4}).then(x=>done(x.address),()=>done(null)).finally(()=>clearTimeout(timer));
    }));
    return entries.get(name);
  };
}
// Optional probe DNS follows the candidate path even if the user's
// strict selector is still blocked. Only the configured HTTPS test names
// are resolved here. No names cross a SOCKS or peer destination boundary.
export function dnsQuery(host){
  const labels=host.replace(/\.$/,'').split('.');
  if(host.length>253||labels.some(s=>!/^[-a-z0-9]{1,63}$/i.test(s)))throw Error('Invalid test name');
  const q=Buffer.concat([randomBytes(2),Buffer.from([1,0,0,1,0,0,0,0,0,0]),
    ...labels.flatMap(x=>[Buffer.from([x.length]),Buffer.from(x)]),Buffer.from([0,0,1,0,1])]);
  return q;
}
export function dnsAnswer(q,b){
  if(b.length<q.length||b.readUInt16BE(0)!==q.readUInt16BE(0)||(b.readUInt16BE(2)&0xfa0f)!==0x8000||
     b.readUInt16BE(4)!==1||!q.subarray(12).equals(b.subarray(12,q.length)))return null;
  let p=q.length;
  for(let n=b.readUInt16BE(6);n>0;n--){
    while(true){
      if(p>=b.length)return null;
      const len=b[p++];
      if(!len)break;
      if((len&192)===192){p++;break}
      if(len>63)return null;
      p+=len;
    }
    if(p+10>b.length)return null;
    const size=b.readUInt16BE(p+8);
    if(p+10+size>b.length)return null;
    if(size===4&&b.readUInt32BE(p)===65537){
      const ip=b.subarray(p+10,p+14).join('.');
      if(publicTarget(ip,443))return ip;
    }
    p+=10+size;
  }
  return null;
}
export async function viaPeer(proxy,hostname){
  const raw=connect({host:'127.0.0.1',port:proxy.port});
  raw.on('error',()=>raw.destroy());
  const timer=setTimeout(()=>raw.destroy(),2800);
  try{
    await dial(raw,{username:'probe',password:proxy.password},requestFor('223.5.5.5',53));
    const q=dnsQuery(hostname);
    raw.write(Buffer.concat([Buffer.from([q.length>>8,q.length&255]),q]));
    const len=(await take(raw,2)).readUInt16BE();
    if(len<12||len>4096)return null;
    return dnsAnswer(q,await take(raw,len));
  }catch{return null}
  finally{clearTimeout(timer);raw.destroy()}
}
export async function testSite([label,url,weight],proxy,resolve,pinned){
  let raw,secure,timer;
  const start=performance.now();
  const result=code=>({label,weight,code,ok:code>=200&&(code<400||!!pinned&&code===404),ms:Math.round(performance.now()-start)});
  try{
    const {hostname,pathname,protocol}=new URL(url);
    if(protocol!=='https:')return result(0);
    const req=requestFor(pinned||await resolve(hostname));
    raw=connect({host:'127.0.0.1',port:proxy.port});
    raw.on('error',()=>raw.destroy());
    timer=setTimeout(()=>{secure?.destroy();raw.destroy()},Math.max(1,7000-(performance.now()-start)));
    await dial(raw,{username:'probe',password:proxy.password},req);
    secure=tls({socket:raw,servername:hostname,rejectUnauthorized:true,ALPNProtocols:['http/1.1']});
    secure.on('error',()=>secure.destroy());
    const closed=()=>{throw Error('No response')};
    const wait=async event=>{
      if(secure.destroyed)throw Error('Closed');
      const ac=new AbortController();
      try{return await Promise.race([once(secure,event,{signal:ac.signal}),once(secure,'close',{signal:ac.signal}).then(closed)])}
      finally{ac.abort()}
    };
    await wait('secureConnect');
    secure.write('HEAD '+pathname+' HTTP/1.1\r\nHost: '+hostname+'\r\nUser-Agent: '+userAgent+'\r\nConnection: close\r\n\r\n');
    let line='';
    while(!line.includes('\n')&&line.length<1024){
      if(secure.readableEnded)return result(0);
      const data=secure.read();
      if(data)line+=data.subarray(0,1024).toString('ascii');else await wait('readable');
    }
    return result(Number(/^HTTP\/1\.[01] ([1-5]\d\d)\b/.exec(line)?.[1])||0);
  }catch{return result(0)}
  finally{clearTimeout(timer);secure?.destroy();raw?.destroy()}
}
export async function testV6(peer,run=testSite){
  const first=await run(['v6','https://dns.alidns.com/',1],peer,null,'2400:3200::1');
  return first.ok?first:run(['v6','https://one.one.one.one/',1],peer,null,'2606:4700:4700::1111');
}
