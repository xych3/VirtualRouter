// Admission, target affinity and cooldowns belong to this host. The leader
// exchanges measurements but never tells a client which egress to use.
import {readFileSync,writeFileSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {normalize} from '../runtime/settings.mjs';
export const base=name=>name.split('@')[0];
export const lanes=8;
export function preferences(home){
  const path=join(home,'pool.json');
  let x={};
  try{x=JSON.parse(readFileSync(path,'utf8'))}catch(e){if(e.code!=='ENOENT')throw Error('Invalid pool policy')}
  let current=normalize(x);
  return {get:()=>current,set(value){
    value=normalize(value);
    writeFileSync(path+'.new',JSON.stringify(value),{mode:0o600});renameSync(path+'.new',path);
    current=value;
  }};
}
function uniform(s){
  let h=2166136261;
  for(let i=0;i<s.length;i++)h=Math.imul(h^s.charCodeAt(i),16777619);
  h=Math.imul(h^(h>>>16),0x7feb352d);h=Math.imul(h^(h>>>15),0x846ca68b);
  return (((h^(h>>>16))>>>0)+1)/4294967297;
}
// Weighted rendezvous hashing. Only destinations whose winner changes move.
// Large penalties and dead links are removed before hashing, never just downweighted.
export function distribute(list,key){
  if(list.length<2)return list.map(x=>x.name);
  const cost=x=>-Math.log(uniform(key+'|'+base(x.name)))/x.weight;
  return list.map(x=>({...x,rank:cost(x)})).sort((a,b)=>a.rank-b.rank).map(x=>x.name);
}
// A short web check must not renew IPv6 evidence or extend the full probe interval.
export function webCheckDue({enabled,now,next,probeStart,watch,live}){
  return !!(enabled&&now-probeStart>=30000&&next-now>30000&&watch?.take(live,now));
}
export function updateMetric(r,old,now,webOnly=false){
  const smooth=(before,value)=>!before||!value||value>before*2||value<before/2?value:Math.round(.55*before+.45*value);
  const v4={...r,at:now,metric:smooth(old?.metric,r.ms)};
  return webOnly?{...v4,v6:!!old?.v6,v6ms:old?.v6ms||0,metric6:old?.metric6||0,at6:old?.at6??old?.at??0}:
    {...v4,metric6:smooth(old?.metric6,r.v6ms),at6:now};
}
export function eligible(r,v6){
  return v6?r.v6&&r.v6ms>0:r.ms>0&&r.all>0&&r.ok>=Math.ceil(r.all*.35);
}
export function poolOf(rows,{self,records,live,policy,relayOnly=false,v6=false,now=Date.now()}){
  const localOnly=policy.mode==='local'&&!relayOnly;
  let all=[];
  for(const r of rows){
    const local=r.name==='local',id=base(r.name);
    if(local?relayOnly:(!live(r.name)||localOnly||(!relayOnly&&policy.paused.includes(id))))continue;
    const age=now-(v6?r.at6??r.at:r.at);
    if(!Number.isFinite(age)||age<0||age>480000||!eligible(r,v6))continue;
    const peer=records.get(id);
    const same=!local&&!!peer?.sameGateway;
    const ms=v6?r.metric6||r.v6ms:r.metric||r.ms;
    const reverse=!local&&peer?.tun&&now-peer.time<16000&&base(peer[v6?'v6':'via']||'-')===self;
    // Co-located uplinks provide little diversity, especially in a shared outage.
    const cost=Math.max(1,ms)*(local?.91:1)*(same?1.35:1)*(reverse?1.25:1);
    all.push({...r,cost,same,reverse});
  }
  all.sort((a,b)=>a.cost-b.cost||a.name.localeCompare(b.name));
  const names=new Set();
  all=all.filter(r=>{const id=base(r.name);if(names.has(id))return false;names.add(id);return true});
  const normal=all.filter(x=>!x.reverse);
  // Compare actual end-to-end measurements, never the other host's advertised speed.
  // Under high latency a near-tie cannot justify a second hop. Keep all valid
  // fallbacks for a specific destination and leave fixed policies untouched.
  const native=normal.find(r=>r.name==='local');
  if(!v6&&native?.ms>=1800&&native.metric>=1800){
    const alternatives=normal.filter(r=>r!==native&&r.ms<=native.ms*.8&&r.metric<=native.metric*.8);
    if(alternatives.length){
      const best=Math.min(...alternatives.map(r=>r.metric));
      const pool=alternatives.filter(r=>r.metric<=best*1.15)
        .map(r=>({...r,cost:r.metric,weight:(best/r.metric)**3})).sort((a,b)=>a.cost-b.cost);
      return {all,pool,health:'relief'};
    }
    if(!normal.some(r=>r!==native&&r.ok/r.all>native.ok/native.all+.2)){
      return {all,pool:[{...native,weight:1}],health:normal.length>1?'shared':'slow'};
    }
  }
  const fastest=(normal.length?normal:all)[0]?.cost;
  const candidates=all.filter(x=>x.cost<=fastest*1.38+35&&(!x.reverse||!normal.length));
  const active=candidates.filter(x=>!x.same||!candidates.some(y=>!y.same));
  const pool=active.map(r=>({...r,weight:(fastest/r.cost)**3}));
  return {all,pool};
}
export function planFor(set,key){
  return [...distribute(set.pool,key),...set.all.filter(r=>!set.pool.some(x=>x.name===r.name)).map(r=>r.name)];
}
export function stablePrimary(set,old,now,round){
  const best=set.pool[0],last=set.all.find(r=>r.name===old?.name);
  if(!best)return {name:'local',since:now};
  const fresh={name:best.name,since:now};
  if(!last||!set.pool.some(r=>r.name===last.name)||last.reverse||last.cost>best.cost*1.6||last.cost>=3000&&best.cost<last.cost*.8)return fresh;
  if(best.name===last.name||last.cost-best.cost<Math.max(45,last.cost*.12))return {name:last.name,since:old.since};
  if(old.next!==best.name)return {...old,next:best.name,round};
  if(round===old.round||now-old.since<120000)return old;
  return fresh;
}
// The engine pins a dial when it opens. Retargeting a selector affects new
// connections only. Keep every safety, peer, DNS and application rule ahead.
export function installLanes(plan){
  const {route,outbounds}=plan.engine;
  const primary=outbounds.find(o=>o.tag==='best');
  if(!plan.engine.inbounds.some(i=>i.type==='tun')||primary.outbounds.length===1)return;
  route.rules=route.rules.filter(r=>r.outbound!=='best6');
  for(const family of [4,6]){
    const rules=Array.from({length:lanes},(_,i)=>{
      const tag='lane:'+family+':'+i;
      outbounds.push({...primary,tag});
      return {inbound:['system'],ip_version:family,ip_cidr:[],action:'route',outbound:tag};
    });
    for(let i=0;i<(family===4?256:512);i++){
      const bucket=Math.floor(uniform('net'+i)*lanes);
      rules[bucket].ip_cidr.push(family===4?i+'.0.0.0/8':(8192+16*i).toString(16)+'::/12');
    }
    route.rules.push(...rules);
  }
}
export function selectors(plan,a,b,four,six){
  return plan.engine.outbounds.filter(x=>x.type==='selector').map(({tag,default:initial})=>{
    const v6=tag==='best6'||tag.startsWith('lane:6:');
    const set=v6?b:a;
    const choice=tag.startsWith('lane:')?distribute(set.pool,tag)[0]:(v6?six:four);
    return [tag,set.blocked?blocked:choice||set.primary?.name||initial];
  });
}

export const blocked='policy:block';
// Keep probe inbounds and peer traffic outside data selectors. If a fixed exit
// cannot fail over, start closed until the first eligible sample arrives.
export function preparePolicy(plan,policy){
  const {outbounds}=plan.engine;
  outbounds.push({type:'block',tag:blocked});
  for(const o of outbounds.filter(x=>x.type==='selector')){
    o.outbounds=[...o.outbounds,blocked];
    const key=o.tag==='best6'||o.tag.startsWith('lane:6:')?'ip6':'ip4';
    const p=policy[key];
    if(p.mode==='fixed'&&p.fail!=='auto')o.default=blocked;
  }
}
export function selectFamily(set,rule,old,now,round,lan){
  const local=lan||'local';
  const automatic=set.pool.length?stablePrimary(set,old,now,round):{name:local,since:now};
  if(rule.mode==='auto')return {...set,primary:automatic};
  const fixed=rule.mode==='fixed';
  const target=fixed?set.all.find(r=>base(r.name)===rule.target):null;
  let winner=target,reason='';
  if(!winner){
    if(!fixed||rule.fail==='auto'){
      winner=set.pool.find(r=>r.name===automatic.name);
      if(fixed)reason=winner?'回退':'';
    }else if(rule.fail==='local'){
      winner=set.all.find(r=>r.name==='local');
      if(winner)reason='退本机';
    }
  }
  const stop=fixed&&!winner;
  const primary=winner?{...automatic,name:winner.name}:stop?{name:blocked,since:now}:automatic;
  return {...set,pool:winner?[{...winner,weight:1}]:[],primary,single:true,blocked:stop,
    reason:stop?'阻断':reason};
}
export function dialPlan(set,key,enabled,lan,prefer=false,rule,adaptive=false){
  const v6=key.startsWith('[');
  if(set.blocked||!set.primary&&rule?.mode==='fixed'&&rule.fail!=='auto')return [];
  if(prefer&&!lan&&!(rule?.mode==='fixed'&&rule.fail==='block')){
    const choices=planFor(set,key).filter(enabled);
    if(v6&&!choices.includes('local'))return choices;
    return enabled('local')?['local',...choices.filter(x=>x!=='local')]:choices;
  }
  if(set.single){
    const first=set.primary.name;
    const allowed=p=>enabled(p)&&(!v6||set.all.some(r=>r.name===p));
    const list=allowed(first)?[first]:[];
    if(!prefer&&adaptive&&(rule?.mode==='whole'||rule?.mode==='fixed'&&rule.fail==='auto')){
      for(const {name} of set.all)if(name!==first&&allowed(name))list.push(name);
    }
    return list;
  }
  const list=planFor(set,key).filter(enabled);
  if(!v6&&!lan&&!list.includes('local')&&enabled('local'))list.push('local');
  return list;
}
