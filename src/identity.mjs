import {readFileSync,writeFileSync,existsSync,renameSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {networkInterfaces} from 'node:os';
import {generateKeyPairSync,createHash,createPrivateKey,createPublicKey,diffieHellman,hkdfSync,randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {isIPv4} from 'node:net';
export const home=resolve(process.env.VIRTUALROUTER_HOME||join(process.env.LOCALAPPDATA||'.','VirtualRouter'));
export const file=join(home,'device.json');
export const hash=x=>createHash('sha256').update(x).digest('hex');
export const read=()=>JSON.parse(readFileSync(file,'utf8'));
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
export function tail(){
  const exe=join(process.env.ProgramFiles,'Tailscale/tailscale.exe');
  const s=JSON.parse(execFileSync(exe,['status','--json'],{windowsHide:true,timeout:9000,maxBuffer:8388608}));
  check(s.BackendState==='Running'&&s.Self.ID&&!s.ExitNodeStatus,'Check Tailscale or release the existing exit node.');
  return s;
}
export function verify(c,ts){
  const matches=(n,x)=>n?.ID===x.id&&n.TailscaleIPs?.includes(x.ip);
  check(matches(ts.Self,c.self),'Local Tailscale identity mismatch');
  check(networkInterfaces()[c.nic]?.some(n=>n.family==='IPv4'&&!n.internal),'Physical NIC unavailable');
  for(const p of c.peers)check(Object.values(ts.Peer||{}).some(n=>matches(n,p)),'Unknown or changed peer '+p.name);
  check(hash(readFileSync(c.engine))===c.digest,'Engine digest changed');
}
export function init(name,nic,path){
  check(!existsSync(file),'Already initialized');
  check(/^[a-z][a-z0-9-]{0,15}$/.test(name)&&!['local','best','best6','system'].includes(name),'Use a unique lowercase alias');
  check(nic&& !/^(Tailscale|VirtualRouter|Loopback)/i.test(nic),'Choose a physical NIC');
  const engine=resolve(path),digest=hash(readFileSync(engine));
  check(digest==='73f9737f3eea2b281634311346e33353c045a4f185114b8e1d577b25d45e356a','Unverified engine. This build targets the tested Windows x64 sing-box binary only.');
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
  check(/^[a-z][a-z0-9-]{0,15}$/.test(name)&&!['local','best','best6','system'].includes(name)&&isIPv4(ip)&&typeof id==='string','Invalid invitation');
  check(createPublicKey({type:'spki',format:'der',key:Buffer.from(pub,'base64')}).asymmetricKeyType==='x25519','Invalid key');
  if(c.peers.some(p=>card(p)===token))return;
  check(c.peers.length<12&&[c.self,...c.peers].every(p=>p.id!==id&&p.name!==name&&p.ip!==ip&&p.pub!==pub),'Duplicate peer or key change');
  c.peers.push({name,id,ip,pub});verify(c,tail());save(c);
}
export function keys(c){
  const key=createPrivateKey({type:'pkcs8',format:'der',key:Buffer.from(dpapi(c.enc,'Unprotect'),'base64')});
  const seen=new Set();
  return c.peers.map(p=>{
    const secret=diffieHellman({privateKey:key,publicKey:createPublicKey({type:'spki',format:'der',key:Buffer.from(p.pub,'base64')})});
    const context=[c.self.id,p.id].sort().join('/');
    const derive=(purpose,size)=>Buffer.from(hkdfSync('sha256',secret,'VirtualRouter/v1',purpose+'/'+context,size));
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
