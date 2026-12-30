// Private, user-editable exceptions. No endpoint or process leaves this machine.
import {isIP} from 'node:net';
import {join} from 'node:path';
import {readFileSync,writeFileSync,renameSync,rmSync} from 'node:fs';
function requireValid(test){if(!test)throw Error('Invalid local exception')}
export function address(input){
  requireValid(typeof input==='string'&&input.length<70);
  const [ip,mask,...extra]=input.trim().split('/');
  const family=isIP(ip);
  requireValid(family&&!ip.includes('%')&&!extra.length);
  const max=family===4?32:128;
  const bits=mask===undefined?max:Number(mask);
  requireValid(mask===undefined||(/^[1-9]\d{0,2}$/.test(mask)&&bits<=max));
  let addr=ip;
  if(family===6)addr=new URL('http://['+ip+']/').hostname.slice(1,-1);
  if(bits<max){
    let n=0n;
    if(family===4)for(const x of ip.split('.'))n=n*256n+BigInt(x);
    else {
      const [left,right]=addr.split('::');
      const a=left?left.split(':'):[],b=right?right.split(':'):[];
      for(const x of [...a,...Array(8-a.length-b.length).fill('0'),...b])n=n*65536n+BigInt('0x'+x);
    }
    requireValid((n&((1n<<BigInt(max-bits))-1n))===0n);
  }
  return addr+'/'+bits;
}
export function application(value){
  requireValid(typeof value==='string'&&value.length<=100&&
    /^[^\\/:*?"<>|\x00-\x1f\x7f-\x9f]+\.exe$/iu.test(value)&&value===value.trim());
  return value;
}
const tag='user-direct';
export function applyExceptions(plan,path){
  const route=plan.engine.route;
  (route.rule_set??=[]).push({tag,type:'local',format:'source',path});
  // Insert after management/DNS guards, ahead of all program, port and lane routing.
  const i=route.rules.findIndex(r=>r.action==='hijack-dns');
  requireValid(i>=0);
  route.rules=route.rules.filter(r=>!(r.inbound?.includes('system')&&r.outbound==='local'&&r.process_name&&!r.process_name.includes('tailscaled.exe')));
  const local={inbound:['system'],rule_set:[tag],action:'route',outbound:'local'};
  route.rules.splice(i+1,0,{...local,network:'udp',process_name:['AweSun.exe'],udp_timeout:'30s'},local);
}
export function exceptions(folder,apps,remote,check=false){
  const file=join(folder,'exceptions.json');
  const path=join(folder,check?'manual-check-'+process.pid+'.json':'manual-routes.json');
  function write(target,value){
    writeFileSync(target+'.new',JSON.stringify(value),{mode:0o600});
    renameSync(target+'.new',target);
  }
  let current={apps:[],nets:[]};
  try{
    const v=JSON.parse(readFileSync(file,'utf8'));
    current={apps:v.apps.map(application),nets:v.nets.map(address)};
  }catch(e){if(e.code!=='ENOENT')throw Error('Invalid local exception')}
  function sync(data,enabled){
    const processes=[...new Set([...data.apps,...(enabled?apps:[])])];
    const rules=[];
    if(processes.length)rules.push({process_name:processes});
    if(data.nets.length)rules.push({ip_cidr:data.nets});
    write(path,{version:3,rules});
  }
  sync(current,remote);
  return {path,get:()=>current,
    remote(value){sync(current,value);remote=value},
    edit({kind,value,remove}){
      const key=kind==='app'?'apps':'nets';
      requireValid(kind==='app'||kind==='net');
      const name=kind==='app'?application(value):address(value);
      const list=current[key];
      const data={...current,[key]:remove?list.filter(x=>x!==name):[...new Set([...list,name])]};
      requireValid(data[key].length<=128);
      sync(data,remote);
      try{write(file,data)}catch(e){sync(current,remote);throw e}
      current=data;
    },
    close(){if(check)rmSync(path,{force:true})}
  };
}


// Process proxy targets are local, explicit and independent from mesh selectors.
// Only the captured executable name and a numeric loopback port are persisted.
const forbidden=/^(?:(?:verge-|clash-)?mihomo|xray|v2ray|clash|sing-box|clash-meta|tailscale(?:d|-ipn)?|virtualrouter|system)(?:[-_].*)?\.exe$/i;
const goodPort=p=>Number.isInteger(p)&&p>=1&&p<=65535;
const goodKind=k=>k==='http'||k==='socks5';
const regexFor=exe=>'(?i)(^|[\\\\/])'+exe.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$';
function binding(v){
  const exe=application(v?.exe);
  if(forbidden.test(exe)||!goodKind(v.kind)||!goodPort(v.port))throw Error('Invalid proxy');
  return {exe,kind:v.kind,port:v.port};
}
function listening(ports,p){
  const entries=ports.filter(r=>r.port===p),first=entries[0];
  // A v6 wildcard may be dual stack. Always dial IPv4 loopback; a v6-only
  // listener will fail closed with no normal route as a fallback.
  return first&&first.pid>0&&first.app&&first.app!=='-'&&entries.every(x=>x.pid===first.pid&&x.app===first.app)?first:null;
}
export function attachPorts(plan,bindings,gate){
  if(!bindings.length)return;
  const {route,outbounds}=plan.engine;
  const at=route.rules.findIndex(r=>r.action==='hijack-dns');
  requireValid(at>=0);
  (route.rule_set??=[]).push({tag:'proxy-guard',type:'local',format:'source',path:gate});
  const system={inbound:['system']};
  const reject={action:'reject',method:'drop'};
  const rules=[{...system,rule_set:['proxy-guard'],...reject}];
  for(const entry of bindings){
    const {exe,kind,port}=binding(entry);
    const tag='process-proxy-'+kind+'-'+port;
    if(!outbounds.some(o=>o.tag===tag)){
      outbounds.push({tag,type:kind==='http'?'http':'socks',server:'127.0.0.1',server_port:port,
        ...(kind==='socks5'?{version:'5'}:{})});
    }
    const match={...system,process_path_regex:[regexFor(exe)]};
    if(kind==='http')rules.push({...match,network:'udp',...reject});
    rules.push({...match,action:'route',outbound:tag});
  }
  route.rules.splice(at+1,0,...rules);
}
export function processPorts(folder,check=false){
  const file=join(folder,'process-ports.json');
  const gate=join(folder,check?'port-check-'+process.pid+'.json':'port-guard.json');
  const save=(path,data)=>{
    writeFileSync(path+'.new',JSON.stringify(data),{mode:0o600});renameSync(path+'.new',path);
  };
  let rules=[];
  try{
    const rows=JSON.parse(readFileSync(file,'utf8'));
    if(!Array.isArray(rows)||rows.length>64)throw Error();
    rules=rows.map(binding);
    if(new Set(rules.map(x=>x.exe.toLowerCase())).size!==rules.length)throw Error();
  }catch(e){if(e.code!=='ENOENT')throw Error('Invalid proxy policy')}
  let ports=[],last='',view={rules,system:null};
  function observe(snapshot,engine){
    ports=Array.isArray(snapshot?.ports)?snapshot.ports:[];
    const current=snapshot?.system;
    const system=current&&goodKind(current.kind)&&goodPort(current.port)?{kind:current.kind,port:current.port}:null;
    const owners=new Set(rules.map(r=>r.exe.toLowerCase()));
    const rows=rules.map(r=>{
      const owner=listening(ports,r.port);
      const loop=!!owner&&(owner.pid===engine||owner.pid===process.pid||owners.has(owner.app.toLowerCase()+'.exe'));
      return {...r,app:owner?.app,available:!!owner&&!loop,loop};
    });
    const deny=rows.filter(x=>!x.available).map(x=>regexFor(x.exe));
    const key=JSON.stringify(deny);
    if(rules.length&&key!==last){
      save(gate,{version:3,rules:deny.length?[{process_path_regex:deny}]:[]});
      last=key;
    }
    view={rules:rows,system};
  }
  observe(null);
  return {rules,gate,observe,get:()=>view,
    edit(value,excluded=[],engine){
      const name=application(value?.exe).toLowerCase();
      const next=rules.filter(x=>x.exe.toLowerCase()!==name);
      if(!value.remove){
        const fresh=binding(value);
        if(excluded.some(x=>x.toLowerCase()===name))throw Error('Direct conflict');
        next.push(fresh);
        if(next.length>64)throw Error('Invalid proxy');
        const bound=new Set(next.map(x=>x.exe.toLowerCase()));
        for(const row of next){
          const owner=listening(ports,row.port);
          if(owner&&(owner.pid===engine||owner.pid===process.pid||bound.has(owner.app.toLowerCase()+'.exe')))
            throw Error('Proxy loop');
        }
      }
      save(file,next);
    },
    close(){if(check)rmSync(gate,{force:true})}
  };
}
