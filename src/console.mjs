import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {existsSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {networkInterfaces} from 'node:os';
import {tunName} from './routing/routes.mjs';
import {join} from 'node:path';
import {home,read} from './mesh/identity.mjs';
import {claim,owner,requested,release} from './runtime/panel-owner.mjs';
import {recorder,monitor} from './runtime/diagnostics.mjs';
import {session,diagnose} from './ui/session.mjs';

const tun=process.argv.includes('--tun');
const router=fileURLToPath(new URL('./router.mjs',import.meta.url));
const emit=recorder(home);
let lastHealth='',external=false;
let stopSent=0,child,guard,guardTimer,guardStart=0,retryAt=0,owned=false;
const panel=session(tun?'TUN':'MONITOR',()=>{
  if(owned)emit('stopping',{external});
  if(child?.connected)child.send('stop',()=>{});
},({action,id})=>{if(child?.connected)child.send({action,id},()=>{})});
const guardFile=fileURLToPath(new URL('./platform/uplink-guard.ps1',import.meta.url));
function guardProcess(extra=[]){
  return spawn(join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',guardFile,'-Owner',String(process.pid),...extra],
    {windowsHide:true,stdio:'ignore'});
}
async function stopGuard(){
  const p=guard;
  if(!p)return;
  const closed=new Promise(done=>p.once('close',done));
  stopSent=Date.now();
  try{writeFileSync(join(home,'uplink-stop-'+p.pid),'stop')}catch{}
  const timeout=setTimeout(()=>p.kill(),35000);
  try{await closed}finally{clearTimeout(timeout)}
  if(existsSync(join(home,'uplink-lease.json'))){
    const recovery=guardProcess(['-RestoreOnly']);
    await new Promise(done=>{
      const limit=setTimeout(()=>recovery.kill(),20000);
      recovery.on('error',()=>{});
      recovery.once('close',()=>{clearTimeout(limit);done()});
    });
    if(existsSync(join(home,'uplink-lease.json')))emit('guard-timeout');
  }
}
function guardUplink(){
  if(!tun||panel.stopping())return;
  if(!guardTimer){
    const c=read();
    if(!c.uplinkGuard&&(!c.wired||c.fallbackNics?.length))return;
    guardTimer=setInterval(guardUplink,5000);
  }
  if(guard){
    let last=guardStart;
    try{
      const h=JSON.parse(readFileSync(join(home,'uplink-health.json'),'utf8'));
      if(h.owner===process.pid&&h.guard===guard.pid&&Date.parse(h.at)>=guardStart){
        last=Date.parse(h.at);
        const health=[h.primary,h.backup,h.leased,h.wired,h.issue].join('/');
        if(health!==lastHealth){
          emit('uplink',{primary:h.primary,backup:h.backup,leased:h.leased,wired:h.wired,failures:h.failures,issue:h.issue});
          lastHealth=health;
        }
        const text=h.backup==='wire'?'主网 '+h.primary+(h.wired?' / 有线应急':''):
          '主网 '+h.primary+' / 备用 '+h.backup+(h.leased?' / 使用备用':'');
        panel.warn(h.issue?'网卡检测 '+h.issue:h.primary!=='healthy'||!['healthy','wire'].includes(h.backup)||h.leased||h.wired?text:null);
      }
    }catch{}
    if(stopSent||Date.now()-last>120000){
      panel.warn('网卡监测超时，正在恢复');
      if(!stopSent){
        stopSent=Date.now();emit('guard-timeout');
        try{writeFileSync(join(home,'uplink-stop-'+guard.pid),'stop')}catch{}
      }else if(Date.now()-stopSent>35000&&!guard.killed){
        // A hung cmdlet may never reach finally. The replacement takes the
        // same mutex and restores the on-disk lease before any new probe.
        guard.kill();
      }
    }
    return;
  }
  if(Date.now()<retryAt)return;
  stopSent=0;guardStart=Date.now();
  // On Windows a detached PowerShell can exit 0 before executing -File.
  const p=guardProcess();
  guard=p;
  emit('guard-start',{pid:p.pid});
  const lost=code=>{
    if(guard!==p)return;
    emit('guard-exit',{code:typeof code==='number'?code:null});
    if(stopSent)try{rmSync(join(home,'uplink-stop-'+p.pid),{force:true})}catch{}
    guard=null;retryAt=Date.now()+(stopSent?0:5000);
    if(stopSent&&!panel.stopping()){guardUplink();return}
    if(!panel.stopping())panel.warn('网卡监测已退出，5 秒后重启');
  };
  p.once('error',lost);p.once('close',lost);p.unref();
}
async function restart(){
  panel.show('restart');
  const stop=spawn(process.execPath,[router,'--stop'],{windowsHide:true,stdio:'ignore'});
  const code=await new Promise(resolve=>{
    stop.on('error',()=>resolve(1));
    stop.once('close',resolve);
  });
  if(code!==0)throw Error('Previous instance');
  const end=Date.now()+45000;
  while(!panel.stopping()&&(owner()||existsSync(join(home,'run.pid'))||networkInterfaces()[tunName])){
    if(Date.now()>=end)throw Error('Previous instance');
    await pause(250);
  }
}
function run(start){
  return new Promise(resolve=>{
    child=spawn(process.execPath,[router,...(tun?['--tun']:[])],{
      detached:true,windowsHide:true,stdio:['ignore','ignore','pipe','ipc']});
    if(panel.input())child.send({action:'input',id:panel.input()},()=>{});
    emit('worker-start',{pid:child.pid});
    let report;
    try{report=monitor(emit,read())}catch{}
    let issue='',reload=false;
    child.stderr.on('data',b=>{issue=(issue+b.toString()).slice(-4096)});
    child.on('error',e=>{issue=e.code||'Engine spawn failed'});
    child.on('message',msg=>{
      if(msg.stage)panel.stage(msg.stage);
      if(msg.reload){reload=true;if(msg.dns)process.env.VR_DNS=msg.dns}
      if(msg.notice)panel.notify(msg.notice);
      if(msg.preferences)panel.preferences(msg.preferences,msg.exceptions);
      if(msg.status){
        try{report?.(msg.status)}catch{}
        panel.live(msg,start);
      }
    });
    child.once('close',(code,signal)=>{
      const category=issue.match(/Physical link lost|Physical default route changed|Network changed|Transport changed|Engine API unavailable|Engine exited|TUN route not active|Tailscale unavailable|EADDRINUSE|EACCES/i)?.[0];
      emit('worker-exit',{code,signal,elapsed:Date.now()-start,reason:category||(code?diagnose(issue).reason:'stop')});
      child=null;
      resolve({code,issue,reload});
    });
  });
}
const watch=setInterval(()=>{if(owned&&requested()){external=true;panel.stop()}},250);
let retries=0;
try{
  if(process.argv.includes('--restart')){
    try{await restart()}catch(e){await panel.retry(e.message,0)}
  }
  while(!panel.stopping()){
    const start=Date.now();
    panel.show('starting',{start,stage:'device'});
    let detail;
    try{
      if(!owned){claim();owned=true;emit('panel-start',{tun})}
      guardUplink();
      const {code,issue,reload}=await run(start);
      if(reload&&!panel.stopping()){retries=0;continue}
      if(code===0||panel.stopping())break;
      detail=issue;
    }catch(e){detail=e.message}
    if(Date.now()-start>90000)retries=0;
    if(owned)emit('retry',{attempt:retries+1,reason:diagnose(detail).reason});
    await panel.retry(detail,retries++);
  }
}finally{
  clearInterval(watch);clearInterval(guardTimer);
  try{await stopGuard();await panel.finish()}finally{if(owned){emit('panel-end');release()}}
}
