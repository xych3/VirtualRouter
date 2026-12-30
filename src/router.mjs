import {preferences,poolOf,base,installLanes,selectors,selectFamily,preparePolicy,dialPlan,blocked,updateMetric,webCheckDue} from './routing/pool.mjs';
import {enableNames,observations} from './traffic/names.mjs';
import {discovery} from './routing/discovery.mjs';
import {change} from './runtime/settings.mjs';
import {applyExceptions,exceptions,attachPorts,processPorts} from './routing/bypass.mjs';
import {Usage,persistSummary} from './traffic/usage.mjs';
import {physicalMeter} from './traffic/interfaces.mjs';
import {meter} from './traffic/traffic.mjs';
import {flowWatch,probeDelay} from './traffic/flows.mjs';
import {membership,wireFor,transports,localNic} from './mesh/links.mjs';
import {history,extreme} from './mesh/election.mjs';
import {physical,resolverChoice,activeUplink,usable,changed,wiredRequired} from './routing/uplink.mjs';
import {spawn,execFileSync,execFile} from 'node:child_process';
import {readFileSync,writeFileSync,renameSync,existsSync,unlinkSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {isIPv4} from 'node:net';
import {networkInterfaces} from 'node:os';
import {home,check,read,directory,known,enrollment,withEngine} from './mesh/identity.mjs';
import {config,api,localBoundary,score,confirmedV6,closePeerFlow,tunName} from './routing/routes.mjs';
import {control} from './mesh/control.mjs';
import {RouteHistory,openHistory} from './routing/experience.mjs';
import {startLearning} from './routing/learning.mjs';
import {directPlan,readDirect} from './routing/direct.mjs';
import {roundLookup,testSite,testV6,viaPeer} from './routing/probes.mjs';
import {attachSwitch} from './routing/switch.mjs';
import {requestStop} from './runtime/panel-owner.mjs';
import {paint} from './ui/screen.mjs';
import {appVersion,summaryVersion} from './runtime/version.mjs';

const args=process.argv.slice(2),once=args.includes('--once'),tun=args.includes('--tun');
const timeout=Number(args.find(x=>x.startsWith('--seconds='))?.split('=')[1]||0);
let boundary,usage,nics,manual,bindings,consoleInput,learner,stop=false,kid,active,ctl,clock,board,info='Starting',failure,ready=false;
const lock=join(home,'run.pid'),quit=join(home,'stop'),summary=join(home,'summary.json');
const shell=join(process.env.SystemRoot||'C:/Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
const ps=(script,adapter='')=>execFileSync(shell,['-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop';"+script],{env:{...process.env,VR_NIC:adapter},windowsHide:true,timeout:20000,encoding:'utf8'}).trim();
function log(x){info=x;if(!process.stdout.isTTY)console.log(x)}
function end(){
  stop=true;
  if(kid?.pid&&kid.exitCode===null)kid.kill();
}
if(process.send){
  process.on('disconnect',end);
  process.on('message',m=>{if(m==='stop')end();else if(m?.action==='input'&&['mouse','keyboard','none'].includes(m.id))consoleInput=m.id});
}
for(const event of ['SIGINT','SIGTERM','SIGHUP','SIGBREAK'])process.on(event,end);
async function assess(plan,sites,webOnly=false){
  const results=plan.probes.map(()=>[]),resolve=roundLookup();
  const tasks=[];
  const targets=webOnly?sites:[...sites,['v6','https://dns.alidns.com/',1]];
  for(const [j,site] of targets.entries()){
    for(const [i,p] of plan.probes.entries())tasks.push(async()=>{results[i][j]=j===sites.length?await testV6(p):await testSite(site,p,plan.exitDNS?name=>viaPeer(p,name):resolve)});
  }
  await Promise.all(Array.from({length:4},async()=>{while(tasks.length&&!stop){await tasks.shift()();if(tasks.length)await delay(250)}}));
  if(stop)return [];
  return results.map((data,i)=>{
    if(webOnly)return score(plan.probes[i].name,data);
    const {ok:v6,ms:v6ms}=data.pop();
    return {...score(plan.probes[i].name,data),v6,v6ms};
  });
}
function policy(c){return {prefer:c.primary,bonus:0}}
const boot=stage=>{if(process.connected)process.send({stage},()=>{})};
async function main(){
  boot('device');
  const profile=read();
  const c=args.includes('--check')&&process.env.VR_ENGINE?withEngine(profile,process.env.VR_ENGINE):profile;
  const allowed=[c.nic,...(c.fallbackNics||[])];
  c.protectedAdapters=allowed;
  const paired=enrollment(c);
  const wire=wireFor(c),forced=args.includes('--wired-only');
  const guarded=c.uplinkGuard||!!wire||allowed.length>1;
  function health(){
    if(guarded&&tun)try{return JSON.parse(readFileSync(join(home,'uplink-health.json'),'utf8'))}catch{}
  }
  boot('network');
  const selected=guarded?await physical(allowed):c.nic;
  check(selected||wire,'Waiting for a configured physical default route');
  if(selected)c.nic=selected;
  c.primary=c.controller;
  const file=join(home,'quality.json');
  let samples=[],quality;
  try{
    const saved=JSON.parse(readFileSync(file,'utf8'));
    if(saved.self===c.self.name&&Array.isArray(saved.samples))samples=saved.samples.filter(x=>x&&Number.isFinite(x.at)).slice(-120);
  }catch{}
  check(!forced||wire,'Wired peer not configured or local cable address unavailable');
  c.relayOnly=forced||wiredRequired(wire,selected,health(),process.ppid);
  if(c.relayOnly)c.nic=wire.nic;
  const physicalIP=()=>networkInterfaces()[c.nic]?.find(x=>x.family==='IPv4'&&!x.internal&&!x.address.startsWith('169.254.'))?.address;
  const initialIP=physicalIP();
  boot('peers');
  const ts=membership(c,c.relayOnly);
  const peers=transports(c,ts),records=new Map();
  const lan=peers.find(p=>p.bind)?.tag;
  const available=x=>x==='local'?!c.relayOnly:ctl.live(x);
  let devices=directory(c,ts);
  check(!tun||!networkInterfaces()[tunName],'Existing TUN');
  const nic=c.nic;
  const uplinkInfo=async(probe)=>{
    const file=fileURLToPath(new URL('./platform/read-uplink.ps1',import.meta.url));
    const {stdout}=await promisify(execFile)(shell,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',file,...(probe?['-Probe']:[])],
      {env:{...process.env,VR_NIC:nic,VR_LOCAL_IP:initialIP||''},timeout:18000,windowsHide:true});
    const data=JSON.parse(stdout);
    const mac=data.mac.toLowerCase();
    c.gateway=/^([0-9a-f]{2}-){5}[0-9a-f]{2}$/.test(mac)&&!/^(00-){5}00$/.test(mac)?mac:undefined;
    data.servers=data.servers.filter(isIPv4);
    return data;
  };
  c.dns=c.relayOnly?'223.5.5.5':resolverChoice(await uplinkInfo(tun),process.env.VR_DNS);
  check(isIPv4(c.dns),'No physical DNS address');
  if(tun){
    const ok=ps("$a=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator);$b=@(Get-NetRoute -AddressFamily IPv4|Where-Object DestinationPrefix -in '0.0.0.0/1','128.0.0.0/1');$r=Find-NetRoute -RemoteIPAddress 1.1.1.1 -ErrorAction SilentlyContinue|Where-Object DestinationPrefix; if(!$a){'admin'}elseif($b.Count){'conflict'}else{$r.InterfaceAlias -eq $env:VR_NIC}",nic);
    check(ok!=='admin','Run elevated before --tun');
    check(ok!=='conflict','Conflicting tunnel routes');
    check(c.relayOnly||ok==='True','Waiting for Windows to select a configured physical route');
  }
  const localSites=join(home,'sites.json');
  const sites=JSON.parse(readFileSync(existsSync(localSites)?localSites:new URL('../sites.json',import.meta.url),'utf8').replace(/^\uFEFF/,''));
  check(sites.length>0&&sites.length<=24&&sites.every(([n,url,w])=>/^[a-z0-9.-]{1,24}$/i.test(n)&&/^https:\/\/[a-z0-9.-]+\/[a-z0-9._/-]*$/i.test(url)&&w>0&&Number.isFinite(w)),'Invalid sites list');
  const validate=args.includes('--check');
  boot('policy');
  const policyFile=readDirect(home);
  if(tun||validate){
    c.direct=await directPlan(c,policyFile,undefined,validate?async()=>true:undefined);
    if(stop)return;
  }
  boundary=localBoundary(home,c);c.localBoundary=boundary.path;c.localHostBoundary=boundary.hostPath;
  const plan=config(c,peers,tun||validate);
  const prefs=preferences(home);
  let four={all:[],pool:[]},six={all:[],pool:[]};
  const family=key=>key.startsWith('[')?'ip6':'ip4';
  const poolFor=key=>family(key)==='ip6'?six:four;
  if((tun||validate)&&(c.webFallback!==false||c.direct.learn||c.direct.ports.length||c.direct.servers.length)){
    if(c.direct.learn){
      try{learner=await startLearning(home,c.nic,log,validate)}
      catch(e){if(validate)throw e;log('Direct learning unavailable')}
      if(stop)return;
    }
    const experience=c.webFallback===false?null:{
      allTcp:c.allTcpLearning===true,
      history:validate?new RouteHistory():openHistory(home,log),
      scope:JSON.stringify([c.nic,initialIP,c.dns,c.relayOnly]),
      context(key){
        const set=poolFor(key);
        return {mode:prefs.get()[family(key)].mode,normal:set.pool.map(r=>r.name),
          costs:new Map(set.all.map(r=>[r.name,r.cost]))};
      }
    };
    active=await attachSwitch(plan,c.extraTargets||[],log,undefined,c.direct,c.webFallback!==false,learner,experience);
  }
  if((tun||validate)&&!c.relayOnly){
    manual=exceptions(home,c.direct.remoteApps||[],prefs.get().remote,validate);
    applyExceptions(plan,manual.path);
  }
  if(tun||validate){
    bindings=processPorts(home,validate);
    attachPorts(plan,bindings.rules,bindings.gate);
  }
  enableNames(plan);
  installLanes(plan);
  preparePolicy(plan,prefs.get());
  // Before the first sample a saved strict policy must also cover local TCP.
  active?.pool((key,prefer)=>{
    const {mode,fail}=prefs.get()[family(key)];
    if(mode==='fixed'&&fail!=='auto')return [];
    return c.relayOnly?[lan]:['local'];
  },prefs.get);
  boot('engine');
  const input=JSON.stringify(plan.engine);
  const checkArgs=['check','-c','stdin'];
  try{execFileSync(c.engine,checkArgs,{input,windowsHide:true,stdio:['pipe','ignore','ignore']})}catch{throw Error('sing-box config validation failed')}
  if(args.includes('--check')){console.log('Config OK');return}
  let lastMetadata=Date.now(),dnsCandidate,metadataBusy=false;
  async function refreshMetadata(){
    if(!tun||c.relayOnly||metadataBusy||Date.now()-lastMetadata<300000)return;
    metadataBusy=true;lastMetadata=Date.now();
    try{
      const data=await uplinkInfo(true),next=resolverChoice(data,c.dns);
      if(!next||next===c.dns){dnsCandidate=null;return}
      if(dnsCandidate!==next&&data.servers.includes(c.dns)){dnsCandidate=next;return}
      if(!stop&&process.connected){
        process.send({reload:true,dns:next},()=>{});
        end();
      }
    }catch{dnsCandidate=null}
    finally{metadataBusy=false}
  }
  ctl=await control(c,peers,records,()=>policy(c));
  if(stop)return;
  kid=spawn(c.engine,['run','-c','stdin'],{windowsHide:true,stdio:['pipe','ignore','pipe']});
  kid.stdin.on('error',()=>{});kid.stdin.end(input);
  let diagnostic='';
  kid.stderr.on('data',b=>{
    diagnostic=(diagnostic+b.toString()).slice(-4096);
    if(/FATAL/i.test(diagnostic)){
      const line=diagnostic.replace(/\x1b\[[0-9;]*m/g,'').split(/FATAL/i).pop();
      const port=line.match(/:(\d{2,5})\b/)?.[1];
      if(/EADDRINUSE|address already in use|only one usage|10048|通常每个套接字/i.test(line))
        failure='EADDRINUSE'+(port?' port '+port:'');
      else if(/access permissions|access is denied|10013|访问权限/i.test(line))failure='EACCES';
      else failure||='Engine error';
    }
  });
  kid.once('error',()=>{failure='Engine spawn failed';end()});
  kid.once('close',()=>{if(!stop){failure||='Engine exited';end()}});
  const name=x=>x==='local'?c.self.name:x;
  let v4={},v6={},rows=[],switches=0,stats={},prior,busy=false,next=0,round=0;
  let engineVersion='';
  for(let i=0;i<100&&!stop;i++){
    try{
      const meta=await api(plan,'/version');
      engineVersion=String(meta.version||'').match(/\b\d+\.\d+\.\d+\b/)?.[0]||'';
      ready=true;break;
    }catch{await delay(250)}
  }
  check(ready,failure||'Control API not ready');
  boot('verify');
  if(tun){
    const actual=ps("(Find-NetRoute -RemoteIPAddress 1.1.1.1|Where-Object DestinationPrefix).InterfaceAlias");
    check(actual===tunName,'TUN route not active');
  }
  // Overlay presence does not prove that the relay service is listening.
  // Keep the engine default until a path passes both heartbeat and HTTPS checks.
  if(tun&&c.relayOnly){
    active?.rank([lan]);
    v4={name:lan,since:0};v6={...v4};
  }
  const begun=Date.now();
  const inspect=flowWatch(id=>closePeerFlow(plan,id),c.direct?.remoteApps);
  usage=new Usage(home);
  if(process.platform==='win32')nics=physicalMeter(home,tun?kid.pid:0);
  const observed=observations();
  const traffic=meter(c.self.name,key=>active?.exit(key),kid.pid);
  let writtenAt=0,lastState;
  let probeStart=0,probes=0,fastChecks=0;
  const linksUI=discovery(message=>{if(process.connected)process.send({notice:message},()=>{})},()=>stop,()=>{
    failure='Transport changed';end();
  });
  let pendingFrame=false,errors=0,peakUp=0,peakDown=0;const recent=[];
  const update=async()=>{
    if(stop||busy)return;busy=true;
    try{
      const [x,batch]=await Promise.all([api(plan,'/connections'),nics?.snapshot()]);
      if(stop)return;
      const now=Date.now();
      const nic=nics?.update(batch,now);
      bindings?.observe(batch,kid.pid);
      const {totals,detail,groups,interval}=traffic(x.connections,now,batch?.direct,nic);
      usage.sample(now,interval,groups);
      nics?.record(now,nic,totals.gaps);
      const physical=nic?.ready;
      const {tx,rx,up,down}=physical?nic:totals.all;
      stats={tx,rx,connections:totals.all.count,up,down};
      if(prior?.physical!==physical)recent.length=0;
      prior={tx,rx,time:now,physical};recent.push(prior);
      while(recent.length>1&&now-recent[0].time>60000)recent.shift();
      const sec=Math.max(1,(now-recent[0].time)/1000);
      stats.meanUp=Math.max(0,tx-recent[0].tx)/sec;stats.meanDown=Math.max(0,rx-recent[0].rx)/sec;
      stats.peakUp=peakUp=Math.max(peakUp,stats.up);stats.peakDown=peakDown=Math.max(peakDown,stats.down);
      const web=active?.stats();
      const msg={quality,sample:round,...stats,hits:web?.hits||0,reroutes:web?.reroutes||0,cache:web?.table.length||0,tun,switches,via:v4.name===blocked?'-':name(v4.name||'local'),v6:name(confirmedV6(rows,v6.name)),rows:rows.map(({tests,...r})=>({...r,name:name(r.name)}))};
      ctl.publish(msg);
      const direct=c.direct&&{ready:c.direct.ready,total:c.direct.total,excluded:c.direct.exclude.length};
      const flows=inspect(x.connections,now);
      flows.probeBudget=probes;flows.dialLimited=web?.limited||0;
      // Compact evidence of the actual split, without addresses or application names.
      const exits={};
      for(const row of detail.groups){
        if(row.inbound)continue;
        const id=row.exit;
        if(id===c.self.name||plan.probes.some(p=>p.name===id))exits[id]=(exits[id]||0)+row.count;
      }
      totals.exits=exits;
      const members=new Set([c.self.name,...rows.map(x=>base(name(x.name)))]);
      const pool={version:summaryVersion,appVersion,node:process.version,engine:engineVersion,fastChecks,health4:prefs.get().ip4.mode==='fixed'?'':four.health,reason4:four.reason,reason6:six.reason,v4:four.pool.map(x=>x.name),v6:six.pool.map(x=>x.name),relayOnly:c.relayOnly,
        options4:four.all.map(x=>base(x.name)),options6:six.all.map(x=>base(x.name)),
        same:four.all.filter(x=>x.same).map(x=>base(x.name)),...prefs.get()};
      const status={consoleInput,traffic:totals,pool,flows,direct,mesh:ctl.view(),uplink:c.relayOnly?lan:c.nic,at:new Date().toISOString(),self:c.self.name,controller:c.controller,policy:policy(c),online:ctl.online(),records:Object.fromEntries([...records].filter(([id])=>members.has(id))),routes:rows,web};
      const stateKey=JSON.stringify([status.uplink,status.online,status.controller,status.consoleInput,pool.v4,pool.v6,pool.ip4,pool.ip6,pool.paused]);
      if(stateKey!==lastState||now-writtenAt>=7000){
        if(persistSummary(summary,status)){writtenAt=now;lastState=stateKey}
        else status.summaryError=true;
      }
      errors=0;
      status.devices=devices.filter(d=>members.has(d.name));
      const names=observed(x.connections,now);
      detail.routes=(active?.privateRows(now)||[]).map(row=>({...row,names:names(row.endpoint)}));
      detail.usage=usage.snapshots(now);
      detail.ports=bindings?.get();
      if(nics){detail.physical=nics.usage(now);detail.breakdown=nics.breakdown(now)}
      status.linkPlan=linksUI.status();
      status.detail=detail;
      status.exceptions=manual?.get();
      status.remoteApps=c.direct?.remoteApps;
      if(process.connected){
        if(!pendingFrame){
          pendingFrame=true;
          try{process.send({status,info:c.nic+' / '+info,next},()=>{pendingFrame=false})}
          catch{pendingFrame=false}
        }
      }
      else if(process.stdout.isTTY)paint(status,info,begun,next);
    }catch(e){if(++errors>=3){failure='Engine API unavailable';end()}else log('Sampling delayed')}
    finally{busy=false}
  };
  let checking=false,pending=null,lastCheck=0;
  async function watch(){
    if(stop)return;
    try{
      boundary.refresh();void refreshMetadata();
      if(enrollment(read())!==paired){failure='Transport changed';end();return}
    }catch{failure='Pairing configuration unavailable';end();return}
    if(checking)return;
    if(Boolean(wireFor(c))!==Boolean(wire)||(!c.relayOnly&&(!usable(c.nic)||physicalIP()!==initialIP))){
      failure='Physical link lost';stop=true;end();return;
    }
    if(forced||!guarded||Date.now()-lastCheck<10000)return;
    checking=true;lastCheck=Date.now();
    try{
      const state=health();
      const current=await activeUplink(allowed,c.nic,wire,state,process.ppid);
      const next=wire&&wiredRequired(wire,current,state,process.ppid)?wire.nic:current;
      const choice=changed(pending,next,c.nic);
      pending=choice.pending;
      if(!stop&&choice.restart){failure='Physical default route changed';stop=true;end()}
    }catch{pending=null}
    finally{checking=false}
  }
  board=setInterval(()=>{void watch();void update()},2500);await update();
  const chosen=new Map();
  let sampled=null,inFlight=false,refreshAt=0;
  const measured=new Map(),due=new Map(),epoch=new Map();
  const regular=Math.min(300,Math.max(90,c.interval||300))*1000;
  const small=sites.filter(([id])=>['DBLP','Microsoft','Baidu','arXiv'].includes(id));
  const quick=small.length>=3?small:sites.slice(0,4);
  const enabled=n=>available(n)&&(n==='local'||c.relayOnly||
    !prefs.get().paused.includes(base(n)));
  function invalidate(n){
    measured.delete(n);epoch.set(n,(epoch.get(n)||0)+1);
  }
  const ack=message=>{if(process.connected)process.send({notice:message},()=>{})};
  let pendingAck=false;
  process.on('message',m=>{
    if(stop||!m?.action||m.action==='input')return;
    const {action,id}=m,policy=prefs.get();
    try{
      if(action==='probe'){if(inFlight)return ack('正在检测');next=0;return ack('已安排检测，沿用探测限频')}
      if(action==='clear'){active?.clear();return ack('已清除 TCP 路径历史与回退缓存')}
      if(!tun)return ack('当前窗口只读');
      if(action==='scanLinks'||action==='applyLinks')return void linksUI.execute(action);
      if(action==='port'){
        if(!bindings)return ack('代理规则不可用');
        bindings.edit(id,[...(manual?.get().apps||[]),...(c.direct?.remoteApps||[])],kid.pid);
        ack('已保存进程代理规则，正在重载');
        process.send({reload:true},()=>end());return;
      }
      if(action==='exception'){
        if(id?.kind==='app'&&!id.remove&&bindings?.rules.some(x=>x.exe.toLowerCase()===id.value?.toLowerCase()))
          return ack('请先移除该进程的固定代理');
        if(!manual)return ack('有线应急期间无法修改直连');
        manual.edit(id);
      }else{
        if(action==='pause'&&!c.peers.some(p=>p.name===id))return;
        const changed=change(policy,action,id,(key,alias)=>
          (key==='ip4'?four:six).all.some(x=>base(x.name)===alias&&enabled(x.name)));
        if(changed.remote!==policy.remote&&manual)manual.remote(changed.remote);
        try{prefs.set(changed)}
        catch(e){if(changed.remote!==policy.remote)manual?.remote(policy.remote);throw e}
        if(['policy','reset','pause'].includes(action)||policy.transfer!==changed.transfer||
          policy.adaptive!==changed.adaptive||policy.learned!==changed.learned)active?.reset();
      }
      if(process.connected)process.send({preferences:prefs.get(),exceptions:manual?.get()},()=>{});
      pendingAck=true;
    }catch(e){
      const error={unavailable:'该地址族当前不可用',pinned:'请先解除该出口的固定策略',
        'Invalid local exception':'地址、网络前缀或进程名无效','Proxy loop':'目标端口由受管进程或路由器监听，已拒绝回环',
        'Invalid proxy':'请检查端口、进程名或保护进程限制','Direct conflict':'请先移除进程直连，远控保护进程不能绑定代理'};
      ack(error[e.message]||'未保存，请检查配置和权限');
    }
  });
  active?.pool((key,prefer)=>dialPlan(poolFor(key),key,enabled,c.relayOnly?lan:null,prefer,
    prefs.get()[family(key)],prefs.get().adaptive&&c.webFallback!==false),prefs.get);
  let previous=new Set(),lastTs=Date.now(),first=true;
  const topology=t=>c.peers.filter(p=>!t.independent&&known(t,p)).map(p=>p.name).join(',');
  while(!stop){
    if(failure)throw Error(failure);
    const now=Date.now();
    if((!ts.independent&&!localNic(c.self.ip))||(tun&&!networkInterfaces()[tunName]))throw Error('Network changed');
    if(now-lastTs>60000){
      lastTs=now;
      const current=membership(c,c.relayOnly);
      if(!!ts.independent!==!!current.independent||topology(ts)!==topology(current))throw Error('Transport changed');
      devices=directory(c,current);
    }
    const allowed=plan.probes.filter(p=>enabled(p.name));
    const present=new Set(allowed.map(p=>p.name));
    for(const n of previous)if(!present.has(n))invalidate(n);
    previous=present;
    if(sampled){
      const {batch,rev,full,webOnly}=sampled;sampled=null;
      for(const r of batch)if(present.has(r.name)&&rev.get(r.name)===epoch.get(r.name)){
        measured.set(r.name,updateMetric(r,measured.get(r.name),now,webOnly));
        if(!webOnly)due.set(r.name,now+(extreme(r)?60000:regular));
        else if(extreme(r))due.set(r.name,Math.min(due.get(r.name)||now,now+60000));
      }
      round++;
      if(full){
        const native=measured.get('local');
        if(native){
          const reading=history(samples,native);
          samples=reading.samples;quality=reading.quality;
          try{
            writeFileSync(file+'.new',JSON.stringify({self:c.self.name,samples}),{mode:0o600});
            renameSync(file+'.new',file);
          }catch{log('History retained in memory')}
        }
        next=now+(extreme(native)?60000:regular);
      }
      if(once){console.log(JSON.stringify(batch.map(({tests,...r})=>r)));break}
    }
    if(!inFlight&&now-begun>1500){
      const full=once||(!first&&now>=next&&!probeDelay(probeStart));
      const webOnly=webCheckDue({now,next,probeStart,watch:active?.delays,live:enabled,
        enabled:!full&&!first&&tun&&!c.relayOnly&&prefs.get().ip4.mode!=='fixed'&&
          allowed.length>=2&&quick.length>=3&&allowed.every(p=>measured.has(p.name)&&now<due.get(p.name))});
      const needed=allowed.filter(p=>full||webOnly||now>=(due.get(p.name)||0)||!measured.has(p.name)&&now>=(refreshAt||0));
      if(needed.length){
        const list=full?sites:quick,rev=new Map(epoch);
        if(full||first){probeStart=now;next=now+30000}
        if(webOnly){probeStart=now;fastChecks++;log('Slow web paths / bounded IPv4 check')}
        first=false;refreshAt=now+15000;
        if(!webOnly)for(const {name} of needed)due.set(name,now+30000);
        const exitDNS=c.publicDnsViaExit===true||c.relayOnly;
        probes=needed.length*(list.length*(exitDNS?2:1)+(webOnly?0:2));
        inFlight=true;
        void assess({probes:needed,exitDNS},list,webOnly).then(batch=>{sampled={batch,rev,full,webOnly}},
          ()=>{failure='Probe failed'}).finally(()=>{inFlight=false});
      }else if(once)break;
    }
    const list=[...measured.values()];
    const opts={records,live:enabled,policy:prefs.get(),relayOnly:c.relayOnly,self:c.self.name,now};
    const only=c.relayOnly?lan:null;
    const {ip4,ip6}=opts.policy;
    four=selectFamily(poolOf(list,opts),ip4,v4,now,round,only);
    six=selectFamily(c.ipv6?poolOf(list,{...opts,v6:true}):{all:[],pool:[]},ip6,v6,now,round,only);
    const show=new Set([...four.all,...six.all].map(x=>x.name));
    rows=list.filter(r=>show.has(r.name)||r.name==='local');
    const a=four.primary,b=six.primary;
    if(v4.name&&v4.name!==a.name||v6.name&&v6.name!==b.name)switches++;
    v4=a;v6=b;
    for(const [tag,path] of selectors(plan,four,six,a.name,b.name)){
      if(stop||chosen.get(tag)===path)continue;
      await api(plan,'/proxies/'+tag,{name:path});
      check((await api(plan,'/proxies/'+tag)).now===path,'Selection mismatch');
      chosen.set(tag,path);
    }
    if(pendingAck&&opts.policy===prefs.get()){
      pendingAck=false;
      ack('已保存，对新连接生效');
    }
    await delay(600);
  }
  if(failure)throw Error(failure);
}
let owner=false;
try{
  if(args.includes('--stop')){
    requestStop();
    if(existsSync(lock))writeFileSync(quit,'stop');
  }else if(args.includes('--check')){
    // The config checker never starts the TUN or modifies a running session.
    await main();
  }else{
    if(existsSync(lock)){
      const pid=Number(readFileSync(lock,'utf8'));
      try{process.kill(pid,0);throw Error('VirtualRouter already running')}catch(e){if(e.code!=='ESRCH')throw e}
      unlinkSync(lock);
    }
    if(existsSync(quit))unlinkSync(quit);
    writeFileSync(lock,String(process.pid),{flag:'wx'});owner=true;
    const due=timeout?Date.now()+timeout*1000:Infinity;
    clock=setInterval(()=>{if(existsSync(quit)||Date.now()>=due)end()},300);
    await main();
  }
}catch(e){console.error('VirtualRouter:',e.message.split('\n')[0].slice(0,120));process.exitCode=1}
finally{
  stop=true;clearInterval(clock);clearInterval(board);boundary?.close();active?.close();bindings?.close();manual?.close();nics?.close();usage?.flush();learner?.close();ctl?.close();end();
  if(owner&&existsSync(lock))unlinkSync(lock);
  if(owner&&existsSync(quit))unlinkSync(quit);
  if(process.connected)process.disconnect();
}
