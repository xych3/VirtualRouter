// Each node measures its OWN physical exit once per probe round.
// Only aggregates cross authenticated links. Heartbeats never add quality samples.
export const liveMs=16000;
export const hour=3600000;
export const grace=45000;
export const extreme=r=>!!r&&r.all>0&&(!r.ok||r.ok/r.all<0.35||r.ms>=3000);
export function history(samples,row,now=Date.now()){
  const list=samples.filter(x=>x.at>now-hour&&x.at<=now&&Number.isFinite(x.ms)&&x.ms>0);
  if(row)list.push({at:now,ms:row.ok?Math.max(1,row.ms):7000,bad:extreme(row)});
  // Limit restarts/early retries to one observation per minute for the hourly comparison.
  const buckets=[...new Map(list.map(x=>[Math.floor(x.at/60000),x])).values()];
  const sorted=buckets.map(x=>x.ms).sort((a,b)=>a-b);
  const n=sorted.length,span=n?buckets[n-1].at-buckets[0].at:0;
  const p50=n?(sorted[Math.floor((n-1)/2)]+sorted[Math.floor(n/2)])/2:0;
  const p90=sorted[Math.max(0,Math.ceil(n*0.9)-1)]||0;
  const bad=buckets.filter(x=>x.bad).length;
  const cost=Math.round(0.8*p50+0.2*p90+2000*bad/Math.max(n,1));
  const severe=list.slice(-2);
  return {samples:list.slice(-120),quality:{n,span,p50,p90,bad,cost,
    emergency:severe.length===2&&severe.every(x=>x.bad)&&severe[1].at-severe[0].at>=20000}};
}
export function elect(records,state,primary,now=Date.now()){
  const start=state.since??state.started??now;
  const review=state.review??start+hour;
  const hold={...state,since:start,review};
  const change=(name,reason,next=now+hour)=>({name,reason,since:now,review:next});
  const live=[...records].filter(([,r])=>now-r.time<liveMs);
  const choices=live.map(([name,r])=>{
    const row=r.rows.find(x=>x.name===name),q=r.quality;
    const ready=q?.n>=6&&q.span>=2400000&&q.cost>0;
    return {name,row,q,ready,r,healthy:!!row?.ok&&!extreme(row),
      votes:live.filter(([,v])=>v.review&&v.leader===name).length};
  });
  const old=choices.find(x=>x.name===state.name);
  const sort=(a,b)=>a.row.ms-b.row.ms||Number(b.name===primary)-Number(a.name===primary)||a.name.localeCompare(b.name);
  const healthy=choices.filter(x=>x.healthy).sort(sort);
  const majority=healthy.find(x=>x.votes>live.length/2&&x.votes>=2);
  // A newly rejoined member follows an existing group instead of taking it over.
  if(majority&&majority.name!==state.name&&(state.started!=null||now-start>grace))
    return change(majority.name,'rejoined',majority.r.review||now+hour);
  if(!old){
    if(now-(records.get(state.name)?.time??start)<grace)return hold;
    const best=healthy[0]||choices.filter(x=>x.row?.ok).sort(sort)[0]||
      choices.sort((a,b)=>a.name.localeCompare(b.name))[0];
    return best?change(best.name,'heartbeat lost'):hold;
  }
  if(old.q?.emergency&&extreme(old.row)&&healthy.length)return change(healthy[0].name,'severe degradation');
  // Resolve a 1:1 partition on rejoin, respecting the surviving non-primary leader.
  if(choices.length===2&&healthy.length===2&&healthy.every(x=>x.votes===1)&&
     state.name===primary&&now-start>grace&&state.reason!=='hourly'){
    const survivor=healthy.find(x=>x.name!==primary);
    return change(survivor.name,'rejoined',survivor.r.review||now+hour);
  }
  // A leader's authenticated handoff is authoritative for this component.
  const nominee=healthy.find(x=>x.name===old.r.leader&&x.name!==old.name);
  if(nominee&&old.r.review&&old.r.review>review+10000&&old.r.review<=now+hour+60000)
    return change(nominee.name,'handoff',old.r.review);
  if(old.r.leader===old.name&&old.r.review&&old.r.review>now&&Math.abs(old.r.review-review)>5000)
    return {...hold,review:old.r.review};
  if(now<review)return hold;
  const renewed=change(state.name,'hourly hold');
  if(!old.ready)return renewed;
  const ranked=healthy.filter(x=>x.ready).sort((a,b)=>a.q.cost-b.q.cost||a.name.localeCompare(b.name));
  if(!ranked.length)return renewed;
  const anchor=ranked.find(x=>x.name===primary);
  const best=anchor&&anchor.q.cost<=ranked[0].q.cost*1.05?anchor:ranked[0];
  if(best.name===old.name)return renewed;
  if(best.name===primary?best.q.cost<=old.q.cost*1.05:best.q.cost<old.q.cost*0.9)
    return change(best.name,'hourly');
  return renewed;
}
