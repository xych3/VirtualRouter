import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {read,save,home} from '../mesh/identity.mjs';

const run=promisify(execFile);
const lease=()=>existsSync(join(home,'uplink-lease.json'));
const clean=s=>typeof s==='string'&&s.length>0&&s.length<=128&&!/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(s);
function report(row){
  const times=row.times,rounds=times.length/5;
  const ok=times.filter(n=>Number.isFinite(n)&&n>=0).sort((a,b)=>a-b);
  const mid=Math.floor(ok.length/2);
  const median=ok.length?Math.round((ok[mid]+ok[Math.floor((ok.length-1)/2)])/2):null;
  const p90=ok[Math.ceil(ok.length*.9)-1]??null;
  let healthy=0;
  for(let i=0;i<times.length;i+=5)
    if(times[i]>=0&&(times[i+1]>=0||times[i+2]>=0))healthy++;
  return {...row,median,p90,ok:ok.length,healthy,rounds,ready:healthy>=Math.ceil(rounds*2/3)&&ok.length>=times.length*.6};
}
export function recommend(input){
  const rows=input.filter(r=>clean(r.name)&&clean(r.id)&&Number.isFinite(r.cost)&&Array.isArray(r.times)&&
    r.times.length>=5&&r.times.length%5===0&&r.times.every(Number.isFinite)).map(report).sort((a,b)=>a.cost-b.cost);
  const main=rows[0];
  const independent=r=>!!(r.network&&main.network&&r.network!==main.network);
  const spare=rows.slice(1).filter(r=>r.ready&&r.id!==main.id&&r.cost>main.cost&&r.cost<=9949)
    .sort((a,b)=>Number(independent(b))-Number(independent(a))||b.healthy-a.healthy||b.ok-a.ok||a.p90-b.p90||a.median-b.median)[0];
  const issue=rows.length<2?'需要两张有 IPv4 默认路由的物理网卡':main.cost===rows[1].cost?'主路由优先级相同，请先区分 Windows 跃点数':
    !main.ready?'主卡未通过控制端与公网复测':!spare?'暂无合格备用链路':'';
  const summary=rows.map(r=>({name:r.name,ok:r.ok,total:r.times.length,median:r.median,p90:r.p90,rate:r.rate,ready:r.ready}));
  const pair=issue?null:[main,spare];
  const text=issue||main.name+' → '+spare.name+(independent(spare)?'':'（可能共用上游）');
  return {pair,summary,text,at:Date.now()};
}
export async function scan(rounds=3){
  if(lease())throw Error('Temporary failover in progress');
  const file=fileURLToPath(new URL('../platform/measure-links.ps1',import.meta.url));
  const {stdout}=await run(join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',file,'-Rounds',String(rounds)],
    {timeout:140000,windowsHide:true,maxBuffer:131072});
  return recommend(JSON.parse(stdout.replace(/^\uFEFF/,'')));
}
export function configure(c,plan){
  if(!plan?.pair||Date.now()-plan.at>180000)throw Error('Scan required');
  const [a,b]=plan.pair;
  const next={...c,nic:a.name,fallbackNics:[b.name],primaryId:a.id,backupId:b.id,
    uplinkGuard:true,linkRevision:randomUUID()};
  if(c.nic!==a.name||c.primaryId&&c.primaryId!==a.id){
    delete next.homeProfile;delete next.rescueProfile;
  }
  // Association is only allowed with the active, verified saved profile.
  if(b.saved&&b.saved===b.network)next.backupProfile=b.saved;
  else delete next.backupProfile;
  return next;
}
export async function install(plan,stopping=()=>false){
  const before=read();
  if(!plan?.pair||Date.now()-plan.at>180000)throw Error('Scan required');
  const latest=await scan(1);
  if(stopping()||lease()||!latest.pair||latest.pair.some((r,i)=>
    ['name','id','cost','network','saved'].some(k=>r[k]!==plan.pair[i][k]))||
    JSON.stringify(read())!==JSON.stringify(before))throw Error('Changed during scan');
  save(configure(before,plan));
}
// Only sanitized results are sent to the interactive owner, after summary persistence.
export function discovery(notify,stopping,reload){
  let plan,busy=false,last=0;
  return {
    status:()=>({busy,text:plan?.text,rows:plan?.summary,canApply:!!plan?.pair&&!busy&&Date.now()-plan.at<180000}),
    async execute(action){
      if(busy)return notify('正在检测网卡，请稍候');
      busy=true;
      try{
        if(action==='scanLinks'){
          if(Date.now()-last<30000)return notify('请稍后再测');
          last=Date.now();plan=null;notify('正在逐卡验证公网和控制端');
          plan=await scan();
          if(!stopping())notify(plan.text);
        }else if(action==='applyLinks'){
          notify('正在复核网卡，成功后将重载路由');
          await install(plan,stopping);
          reload();
        }
      }catch{plan=null;notify('检测失败、网络已变化或正在切换。原设置保留，请重新检测')}
      finally{busy=false}
    }
  };
}
