import {spawn,execFileSync,execFile} from 'node:child_process';
import {readFileSync,writeFileSync,renameSync,existsSync,unlinkSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {join} from 'node:path';
import {isIPv4} from 'node:net';
import {networkInterfaces} from 'node:os';
import {home,check,read,tail,keys,verify,directory} from './identity.mjs';
import {config,api,score,choose} from './routes.mjs';
import {control} from './control.mjs';
import {attachSwitch} from './switch.mjs';
import {paint} from './screen.mjs';

const args=process.argv.slice(2),once=args.includes('--once'),tun=args.includes('--tun');
const timeout=Number(args.find(x=>x.startsWith('--seconds='))?.split('=')[1]||0);
let stop=false,kid,active,ctl,clock,board,info='Starting',failure,ready=false;
const lock=join(home,'run.pid'),quit=join(home,'stop'),summary=join(home,'summary.json');
const ps=script=>execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop';"+script],{windowsHide:true,timeout:20000,encoding:'utf8'}).trim();
function log(x){info=x;if(!process.stdout.isTTY)console.log(x)}
function end(){
  stop=true;
  if(kid?.pid&&kid.exitCode===null)kid.kill();
}
if(process.send){
  process.on('disconnect',end);
  process.on('message',m=>{if(m==='stop')end()});
}
for(const event of ['SIGINT','SIGTERM','SIGHUP','SIGBREAK'])process.on(event,end);
function test(site,proxy,v6=false){
  const [label,url,weight]=site;
  const cmd=['-q','--silent','--head','--noproxy','','--connect-timeout','5','--max-time','7','--config','-','--output','NUL',
    '--write-out','%{http_code} %{time_total}','--socks5','127.0.0.1:'+proxy.port];
  if(v6)cmd.push('-6','--resolve','dns.alidns.com:443:[2400:3200::1]');
  else cmd.push('-4');
  cmd.push(url);
  return new Promise(resolve=>{
    const p=execFile('curl.exe',cmd,{windowsHide:true,timeout:8500},(err,out)=>{
      const [code,s]=out.split(' ').map(Number);
      resolve({label,weight,ok:!err&&code>=200&&(code<400||v6&&code===404),code:code||0,ms:Math.round((s||0)*1000)});
    });
    p.stdin.on('error',()=>{});p.stdin.end('proxy-user = "probe:'+proxy.password+'"\n');
  });
}
async function assess(plan,sites){
  const results=plan.probes.map(()=>[]);
  const tasks=[];
  for(const [j,site] of [...sites,['v6','https://dns.alidns.com/',1]].entries()){
    for(const [i,p] of plan.probes.entries())tasks.push(async()=>{results[i][j]=await test(site,p,j===sites.length)});
  }
  await Promise.all(Array.from({length:6},async()=>{while(tasks.length&&!stop)await tasks.shift()()}));
  if(stop)return [];
  return results.map((data,i)=>{
    const v6=data.pop().ok;
    return {...score(plan.probes[i].name,data),v6};
  });
}
function policy(c){
  const fallback={prefer:c.controller,bonus:12};
  if(c.controller!==c.self.name)return c.remote||fallback;
  try{
    const p=JSON.parse(readFileSync(join(home,'policy.json'),'utf8').replace(/^\uFEFF/,''));
    if([c.self,...c.peers].some(x=>x.name===p.prefer)&&Number.isFinite(p.bonus)&&p.bonus>=0&&p.bonus<=30)return {prefer:p.prefer,bonus:p.bonus};
  }catch{}
  return fallback;
}
async function main(){
  const c=read(),ts=tail();verify(c,ts);
  const peers=keys(c),records=new Map();
  let devices=directory(c,ts);
  check(!tun||!networkInterfaces().VirtualRouter0,'Existing TUN');
  const nic=c.nic.replaceAll("'","''");
  c.dns=ps("(Get-DnsClientServerAddress -InterfaceAlias '"+nic+"' -AddressFamily IPv4).ServerAddresses|Select-Object -First 1");
  check(isIPv4(c.dns),'No physical DNS address');
  if(tun){
    const ok=ps("$a=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator);$b=@(Get-NetRoute -AddressFamily IPv4|Where-Object DestinationPrefix -in '0.0.0.0/1','128.0.0.0/1');$r=Find-NetRoute -RemoteIPAddress 1.1.1.1|Where-Object DestinationPrefix; $a -and !$b.Count -and $r.InterfaceAlias -eq '"+nic+"'");
    check(ok==='True','Run elevated and stop other TUNs before --tun');
  }
  const localSites=join(home,'sites.json');
  const sites=JSON.parse(readFileSync(existsSync(localSites)?localSites:new URL('../sites.json',import.meta.url),'utf8').replace(/^\uFEFF/,''));
  check(sites.length>0&&sites.length<=24&&sites.every(([n,url,w])=>/^[a-z0-9.-]{1,24}$/i.test(n)&&/^https:\/\/[a-z0-9.-]+\/[a-z0-9._/-]*$/i.test(url)&&w>0&&Number.isFinite(w)),'Invalid sites list');
  const plan=config(c,peers,tun);
  if(tun&&c.webFallback!==false)active=await attachSwitch(plan,c.extraTargets||[],log);
  const input=JSON.stringify(plan.engine);
  const checkArgs=['check','-c','stdin'];
  try{execFileSync(c.engine,checkArgs,{input,windowsHide:true,stdio:['pipe','ignore','ignore']})}catch{throw Error('sing-box config validation failed')}
  if(args.includes('--check')){console.log('Config OK');return}
  ctl=await control(c,peers,records,()=>policy(c));
  if(stop)return;
  kid=spawn(c.engine,['run','-c','stdin'],{windowsHide:true,stdio:['pipe','ignore','pipe']});
  kid.stdin.on('error',()=>{});kid.stdin.end(input);
  kid.stderr.on('data',b=>{if(/FATAL/.test(b.toString()))failure='Engine error. Check interfaces, ports and permissions.'});
  kid.once('exit',()=>{if(!stop){failure='Engine exited. Check ports and permissions.';end()}});
  const name=x=>x==='local'?c.self.name:x;
  let v4={},v6={},rows=[],switches=0,stats={},prior,busy=false,next=0,round=0;
  for(let i=0;i<100&&!stop;i++){
    try{await api(plan,'/version');ready=true;break}catch{await delay(250)}
  }
  check(ready,failure||'Control API not ready');
  if(tun){
    const actual=ps("(Find-NetRoute -RemoteIPAddress 1.1.1.1|Where-Object DestinationPrefix).InterfaceAlias");
    check(actual==='VirtualRouter0','TUN route not active');
  }
  const initial=peers.find(p=>p.name===c.controller&&Object.values(ts.Peer||{}).some(x=>x.ID===p.id&&x.Online));
  if(tun&&initial){
    for(const tag of ['best','best6'])await api(plan,'/proxies/'+tag,{name:initial.name});
    active?.rank([initial.name,'local']);
    v4={name:initial.name,since:0};v6={name:initial.name,since:0};
  }
  const begun=Date.now();
  let errors=0,peakUp=0,peakDown=0;const recent=[];
  const update=async()=>{
    if(stop||busy)return;busy=true;
    try{
      const x=await api(plan,'/connections');errors=0;
      const now=Date.now(),dt=prior?(now-prior.time)/1000:0;
      const tx=x.uploadTotal||0,rx=x.downloadTotal||0;
      stats={tx,rx,connections:x.connections?.length||0,up:dt?Math.max(0,tx-prior.tx)/dt:0,down:dt?Math.max(0,rx-prior.rx)/dt:0};
      prior={tx,rx,time:now};recent.push(prior);
      while(recent.length>1&&now-recent[0].time>60000)recent.shift();
      const sec=Math.max(1,(now-recent[0].time)/1000);
      stats.meanUp=Math.max(0,tx-recent[0].tx)/sec;stats.meanDown=Math.max(0,rx-recent[0].rx)/sec;
      stats.peakUp=peakUp=Math.max(peakUp,stats.up);stats.peakDown=peakDown=Math.max(peakDown,stats.down);
      const web=active?.stats();
      const msg={...stats,hits:web?.hits||0,reroutes:web?.reroutes||0,cache:web?.table.length||0,tun,switches,via:name(v4.name||'local'),v6:name(v6.name||'local'),rows:rows.map(({tests,...r})=>({...r,name:name(r.name)}))};
      ctl.publish(msg);
      const status={at:new Date().toISOString(),self:c.self.name,controller:c.controller,policy:policy(c),online:ctl.online(),records:Object.fromEntries(records),routes:rows,web};
      writeFileSync(summary+'.new',JSON.stringify(status),{mode:0o600});renameSync(summary+'.new',summary);
      status.devices=devices;
      if(process.connected)process.send({status,info,next},()=>{});
      else if(process.stdout.isTTY)paint(status,info,begun,next);
    }catch(e){if(++errors>=3){failure='Engine API unavailable';end()}else log('Sampling delayed')}
    finally{busy=false}
  };
  board=setInterval(update,2500);await update();
  async function select(tag,old,choices){
    const p=policy(c);
    const ranked=choices.map(x=>({...x,score:x.score+(name(x.name)===p.prefer&&x.ok?p.bonus:0)}));
    const choice=choose(ranked,old,c.margin);
    if(tag==='best6'&&!choices.length){
      const preferred=rows.find(x=>x.ok&&name(x.name)===p.prefer);
      if(preferred)choice.name=preferred.name;
    }
    if(old.name!==choice.name){
      await api(plan,'/proxies/'+tag,{name:choice.name});
      check((await api(plan,'/proxies/'+tag)).now===choice.name,'Selection mismatch');
      if(old.name)switches++;
    }
    return choice;
  }
  while(!stop){
    if(!networkInterfaces()[c.nic]||!networkInterfaces().Tailscale?.some(n=>n.address===c.self.ip))throw Error('Network unavailable');
    if(round){
      const current=tail();verify(c,current);
      devices=directory(c,current);
    }
    log('Measuring '+sites.length+' HTTPS sites');rows=await assess(plan,sites);
    if(stop)break;
    v4=await select('best',v4,rows);
    active?.rank([v4.name,'local',...rows.filter(r=>r.ok).sort((a,b)=>b.score-a.score).map(r=>r.name)]);
    v6=await select('best6',v6,rows.filter(r=>r.v6).map(r=>({...r,ok:Math.max(1,r.ok)})));
    log('IPv4 '+name(v4.name)+' / IPv6 '+name(v6.name)+' / '+v4.reason);
    next=Date.now()+(round++===0&&rows.some(r=>!r.ok)?50:Math.max(90,c.interval))*1000;
    await update();
    if(once){console.log(JSON.stringify(rows.map(({tests,...r})=>r)));break}
    while(!stop&&Date.now()<next){
      if(!networkInterfaces().Tailscale?.some(i=>i.address===c.self.ip)||!networkInterfaces()[c.nic]||(tun&&!networkInterfaces().VirtualRouter0))throw Error('Network changed');
      await delay(2000);
    }
  }
  if(failure)throw Error(failure);
}
let owner=false;
try{
  if(args.includes('--stop')){
    if(existsSync(lock))writeFileSync(quit,'stop');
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
  stop=true;clearInterval(clock);clearInterval(board);active?.close();ctl?.close();end();
  if(owner&&existsSync(lock))unlinkSync(lock);
  if(owner&&existsSync(quit))unlinkSync(quit);
  if(process.connected)process.disconnect();
}
