import {readFileSync,writeFileSync,existsSync,renameSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {networkInterfaces} from 'node:os';
import {generateKeyPairSync,createHash,createPrivateKey,createPublicKey,diffieHellman,hkdfSync,randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {isIPv4} from 'node:net';
export const home=resolve(process.env.VIRTUALROUTER_HOME||join(process.env.LOCALAPPDATA||'.','VirtualRouter'));
export const file=join(home,'device.json');
export const engineDigest='60b7336156e510111d69ebe58a82d3cef4f96450ee1c4aa65927bd2c4bf4f663';
export const hash=x=>createHash('sha256').update(x).digest('hex');
export function validateLinks(c){
  const valid=(s,max=256)=>typeof s==='string'&&s.trim().length>0&&s.length<=max&&!/[\x00-\x1f\x7f"<>]/.test(s);
  check(valid(c.nic)&&!/[?*\[\]]/.test(c.nic),'Invalid physical NIC');
  check(c.fallbackNics==null||Array.isArray(c.fallbackNics)&&c.fallbackNics.every(n=>valid(n)&&!/[?*\[\]]/.test(n)),'Invalid backup NIC');
  for(const key of ['backupProfile','homeProfile','rescueProfile'])
    if(c[key]!=null&&c[key]!=='')check(valid(c[key]),'Invalid WLAN profile');
  return c;
}
export const read=()=>validateLinks(JSON.parse(readFileSync(file,'utf8')));
export function check(x,msg){if(!x)throw Error(msg)}
export function save(c){
  mkdirSync(home,{recursive:true});
  const part=file+'.'+randomBytes(8).toString('hex');
  writeFileSync(part,JSON.stringify(c,null,2),{mode:0o600,flag:'wx'});renameSync(part,file);
}
function dpapi(x,op){
  const ps=join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
  const command="$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$b=[Convert]::FromBase64String([Console]::In.ReadToEnd());[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::"+op+"($b,$null,'CurrentUser'))";
  return execFileSync(ps,['-NoProfile','-NonInteractive','-Command',command],{input:x,windowsHide:true,encoding:'utf8',timeout:15000}).trim();
}
// Separate local data key. Never reuse a mesh credential for traffic history.
export function historyKey(folder){
  const path=join(folder,'route-key.dpapi');
  try{
    const key=Buffer.from(dpapi(readFileSync(path,'utf8'),'Unprotect'),'base64');
    check(key.length===32,'Invalid history key');
    return key;
  }catch(e){if(e.code!=='ENOENT')throw e}
  const key=randomBytes(32);
  writeFileSync(path,dpapi(key.toString('base64'),'Protect'),{flag:'wx',mode:0o600});
  return key;
}
export function tail(){
  const exe=join(process.env.ProgramFiles,'Tailscale/tailscale.exe');
  const s=JSON.parse(execFileSync(exe,['status','--json'],{windowsHide:true,timeout:9000,maxBuffer:8388608}));
  check(!s.ExitNodeStatus,'Release the existing exit node.');
  check(s.BackendState==='Running'&&s.Self.ID,'Tailscale unavailable');
  return s;
}
export const known=(ts,p)=>Object.values(ts.Peer||{}).some(n=>n.ID===p.id&&n.TailscaleIPs?.includes(p.ip));
export function verify(c,ts){
  const matches=(n,x)=>n?.ID===x.id&&n.TailscaleIPs?.includes(x.ip);
  check(matches(ts.Self,c.self),'Local Tailscale identity mismatch');
  check(networkInterfaces()[c.nic]?.some(n=>n.family==='IPv4'&&!n.internal),'Physical NIC unavailable');
  verifyEngine(c);
}
export function verifyEngine(c){
  check(c.digest===engineDigest&&hash(readFileSync(c.engine))===engineDigest,'Engine digest changed');
}
export function withEngine(c,path){
  const next={...c,engine:resolve(path),digest:engineDigest};
  verifyEngine(next);
  return next;
}
export function usableAlias(name){
  return typeof name==='string'&&/^[a-z][a-z0-9-]{0,15}$/.test(name)&&
    !['local','best','best6','system','web','direct-transfer','direct-learned'].includes(name);
}
export function removePeer(c,name){
  check(c.peers.some(p=>p.name===name),'Unknown peer');
  const next={...c,peers:c.peers.filter(p=>p.name!==name)};
  if(c.controller===name)next.controller=c.self.name;
  if(c.wired?.peer===name)delete next.wired;
  return next;
}
// Workers own the listeners. A saved membership change must retire the old
// listeners even if the Tailscale inventory has not changed.
export function enrollment(c){
  const card=p=>[p.id,p.name,p.ip,p.pub];
  return JSON.stringify([card(c.self),c.peers.map(card),c.wired||null]);
}
export function init(name,nic,path){
  check(!existsSync(file),'Already initialized');
  check(usableAlias(name),'Use a unique lowercase alias');
  check(nic&& !/^(Tailscale|VirtualRouter|Loopback)/i.test(nic),'Choose a physical NIC');
  validateLinks({nic});
  const {engine,digest}=withEngine({},path);
  const ts=tail(),id=ts.Self.ID,ip=ts.Self.TailscaleIPs.find(isIPv4);
  const {publicKey,privateKey}=generateKeyPairSync('x25519');
  const pub=publicKey.export({type:'spki',format:'der'}).toString('base64');
  const enc=dpapi(privateKey.export({type:'pkcs8',format:'der'}).toString('base64'),'Protect');
  const c={self:{name,id,ip,pub},engine,nic,digest,enc,peers:[],controller:name,interval:300,margin:10};
  verify(c,ts);save(c);return c;
}
export const card=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
export function trust(c,token){
  const {name,id,ip,pub}=JSON.parse(Buffer.from(token,'base64url'));
  check(usableAlias(name)&&isIPv4(ip)&&typeof id==='string','Invalid invitation');
  check(createPublicKey({type:'spki',format:'der',key:Buffer.from(pub,'base64')}).asymmetricKeyType==='x25519','Invalid key');
  if(c.peers.some(p=>card(p)===token))return;
  check(c.peers.length<12&&[c.self,...c.peers].every(p=>p.id!==id&&p.name!==name&&p.ip!==ip&&p.pub!==pub),'Duplicate peer or key change');
  const ts=tail();verify(c,ts);check(known(ts,{id,ip}),'Unknown or changed peer '+name);
  c.peers.push({name,id,ip,pub});save(c);
}
export function keys(c,scope){
  const key=createPrivateKey({type:'pkcs8',format:'der',key:Buffer.from(dpapi(c.enc,'Unprotect'),'base64')});
  const seen=new Set();
  return c.peers.map(p=>{
    const secret=diffieHellman({privateKey:key,publicKey:createPublicKey({type:'spki',format:'der',key:Buffer.from(p.pub,'base64')})});
    const context=[c.self.id,p.id].sort().join('/');
    const derive=(purpose,size)=>Buffer.from(hkdfSync('sha256',secret,scope?'VirtualRouter/'+scope:'VirtualRouter/v1',purpose+'/'+context,size));
    const port=21000+derive('port',2).readUInt16BE()%15000;
    check(!seen.has(port),'Port collision. Re-pair with a fresh identity.');seen.add(port);
    return {...p,port,control:derive('status',32),rx:derive('data/'+c.self.id,16).toString('base64'),tx:derive('data/'+p.id,16).toString('base64')};
  });
}
export function directory(c,ts){
  return [c.self,...c.peers].map(p=>{
    const entry=[ts.Self,...Object.values(ts.Peer||{})].find(x=>x.ID===p.id&&x.TailscaleIPs.includes(p.ip));
    return {name:p.name,host:String(entry?.HostName||'?').replace(/[^a-z0-9_.-]/gi,'?').slice(0,63),online:!!entry?.Online};
  });
}
