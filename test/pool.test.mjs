import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import {DelayWatch} from '../src/routing/switch.mjs';
import {webCheckDue,selectFamily,dialPlan} from '../src/routing/pool.mjs';
import {meter} from '../src/traffic/traffic.mjs';
import {config,api} from '../src/routing/routes.mjs';
import {dashboard,handle,uiState,cellSize} from '../src/ui/ui.mjs';
import {poolOf,distribute,updateMetric,planFor,installLanes,selectors,stablePrimary} from '../src/routing/pool.mjs';

const now=700000;
const row=(name,ms=100)=>updateMetric({name,ok:15,all:21,ms,v6:false},null,now);
const opts={self:'aa',policy:{mode:'auto',paused:[]},live:()=>true,records:new Map(),now};
const local=row('local'),b=row('bb'),c=row('cc');
test('a severe slowdown uses a proven alternative, even over the wire, without changing fixed rules',()=>{
  const records=new Map([['bb',{sameGateway:true}],['cc',{time:now,tun:true,via:'aa'}]]);
  const set=poolOf([row('local',2600),row('bb@lan',1200),row('bb',3200),row('cc',450)],{...opts,records});
  assert.equal(set.health,'relief');
  assert.deepEqual(set.pool.map(x=>x.name),['bb@lan']);
  assert.equal(stablePrimary(set,{name:'local',since:now},now,1).name,'bb@lan');
  const fixed=selectFamily(set,{mode:'fixed',target:'local',fail:'block'},null,now,1);
  assert.deepEqual(dialPlan(fixed,'x',()=>true,null),['local']);
  assert.equal(dialPlan(set,'x',()=>true,null,true)[0],'local');
});
test('similar slow paths keep a direct default and destination fallbacks regardless of peer claims',()=>{
  const records=new Map([['bb',{time:now,rows:[{name:'bb',ms:10}]}]]);
  const p=poolOf([row('local',2200),row('bb',2040),row('cc',3500)],{...opts,records});
  assert.equal(p.health,'shared');
  assert.deepEqual(planFor(p,'example'),['local','bb','cc']);
  const lost=poolOf([{...row('local',2200),ok:2},row('bb',2080)],opts);
  assert.equal(lost.pool[0].name,'bb');
  const good=poolOf([row('local',500),row('bb',510)],opts);
  assert.equal(good.pool.length,2);
});
test('a web-only check cannot grant or renew IPv6, and quick triggers are rate limited',()=>{
  const original=updateMetric({...local,v6:true,v6ms:105},null,now-479000);
  const recent=updateMetric(row('local',2500),original,now,true);
  assert.equal(poolOf([recent],{...opts,v6:true}).all.length,1);
  assert.equal(poolOf([recent],{...opts,v6:true,now:now+1200}).all.length,0);
  assert.equal(poolOf([recent],{...opts,now:now+1200}).all.length,1);
  assert.equal(updateMetric(local,null,now,true).v6,false);
  const watch=new DelayWatch();
  const send=t=>[0,1,2].forEach(i=>watch.observe('bb','host'+i,1900,t-4000+i*2000));
  const task={watch,now,enabled:true,next:now+60000,probeStart:now-40000,live:()=>true};
  send(now);
  assert.equal(webCheckDue({...task,enabled:false}),false);
  assert.equal(webCheckDue({...task,next:now+10000}),false);
  assert.equal(webCheckDue({...task,probeStart:now-1000}),false);
  assert.equal(webCheckDue({...task,live:()=>false}),false);
  assert.equal(webCheckDue(task),true);
  send(now+15000);
  assert.equal(watch.take(task.live,now+15000),false);
  assert.equal(watch.take(task.live,now+91000),false);
  send(now+95000);
  assert.equal(watch.take(task.live,now+95000),true);
});
test('a single website, a spike or a minority of slow targets never triggers extra probes',()=>{
  const watch=new DelayWatch();
  for(let i=0;i<10;i++)watch.observe('local','one',3500,now-10000+i*1000);
  assert.equal(watch.take(()=>true,now),false);
  for(let i=0;i<5;i++)watch.observe('cc','h'+i,3200,now);
  assert.equal(watch.take(()=>true,now),false);
  for(let i=0;i<6;i++)watch.observe('bb','h'+i,i<3?2100:400,now-10000+i*2000);
  assert.equal(watch.take(()=>true,now),false);
  assert.equal(JSON.stringify(watch),'{}');
});
test('only fresh, reachable, enabled paths can win or be a fallback',()=>{
  const list=[local,b,c,{...row('dd'),at:0},{...row('ee'),ok:0}];
  const set=poolOf(list,{...opts,live:n=>n!=='bb',policy:{mode:'auto',paused:['cc']}});
  assert.deepEqual(planFor(set,'key'),['local']);
  assert.deepEqual(poolOf(list,{...opts,v6:true}).all,[]);
  const dual=poolOf([...list,{...row('ff'),ok:0,v6:true,v6ms:90}],{...opts,v6:true});
  assert.deepEqual(planFor(dual,'key'),['ff']);
  assert.deepEqual(planFor(poolOf([local,b],{...opts,policy:{mode:'local'}}),'key'),['local']);
});
test('wired path is counted once, same gateway and reverse routes are standby',()=>{
  const records=new Map([['bb',{sameGateway:true}],['cc',{time:now,tun:true,via:'aa'}]]);
  const p=poolOf([local,b,c,row('bb@lan',95)],{...opts,records});
  assert.deepEqual(p.pool.map(x=>x.name),['local']);
  assert.deepEqual(new Set(planFor(p,'key')),new Set(['local','bb@lan','cc']));
  assert.equal(planFor(poolOf([c],{...opts,records}),'key')[0],'cc');
});
test('destination affinity survives unrelated joins, distributes comparable paths and rejects large outliers',()=>{
  const before=poolOf([local,b],opts),after=poolOf([c,row('dd',950),b,local],opts);
  const count=new Set();
  for(let i=0;i<300;i++){
    const key='test-'+i;
    const winner=distribute(after.pool,key)[0];
    count.add(winner);
    if(winner!=='cc')assert.equal(winner,distribute(before.pool,key)[0]);
  }
  assert.deepEqual(count,new Set(['local','bb','cc']));
  assert.equal(stablePrimary(before,{name:'dd',since:1},now,1).name,'local');
  const keep=stablePrimary(before,{name:'bb',since:1},now,2);
  assert.equal(keep.name,'bb');
});
function engine(){
  const peer={name:'bb',ip:'127.0.0.2',port:31847,rx:'AAAAAAAAAAAAAAAAAAAAAA==',tx:'AAAAAAAAAAAAAAAAAAAAAA=='};
  const p=config({self:{ip:'127.0.0.1'},nic:'loopback',dns:'127.0.0.1',ipv6:true},[peer],true);
  installLanes(p);
  return p;
}
test('every destination bucket is covered once after security and peer rules',()=>{
  const p=engine(),rules=p.engine.route.rules;
  for(const family of [4,6]){
    const ranges=rules.filter(r=>r.outbound?.startsWith('lane:'+family)).flatMap(r=>r.ip_cidr);
    assert.equal(ranges.length,family===4?256:512);
    assert.equal(new Set(ranges).size,ranges.length);
  }
  assert.ok(rules.filter(x=>x.inbound.includes('in-bb')).every(r=>r.outbound==='local'||r.action==='reject'));
  const targets=selectors(p,poolOf([local],opts),{pool:[]},'local','local');
  assert.equal(targets.length,18);
  assert.ok(targets.every(([,v])=>v==='local'));
});
test('real engine accepts all selector tags over loopback, no TUN or public traffic',{skip:!process.env.VR_ENGINE},async t=>{
  const p=engine();
  p.engine.inbounds=[];
  p.engine.route={default_domain_resolver:'system-dns',final:'best'};
  delete p.engine.dns.servers[0].bind_interface;
  p.engine.outbounds.splice(0,2,{type:'direct',tag:'local'},{type:'direct',tag:'bb'});
  const child=spawn(process.env.VR_ENGINE,['run','-c','stdin'],{windowsHide:true,stdio:['pipe','ignore','inherit']});
  t.after(async()=>{if(child.exitCode===null){const done=once(child,'exit');child.kill();await done}});
  child.stdin.end(JSON.stringify(p.engine));
  for(let n=0;n<50;n++){try{await api(p,'/version');break}catch{await wait(100)}}
  assert.match((await api(p,'/version')).version,/\b1\.14\.10\b/);
  const s=poolOf([b],opts);
  for(const [tag,name] of selectors(p,s,s,'bb','bb')){
    await api(p,'/proxies/'+tag,{name});
    assert.equal((await api(p,'/proxies/'+tag)).now,'bb');
  }
});
function demo(){
  const sample=meter('aa',()=> 'bb');
  const connections=['tun/system','shadowsocks/in-cc','socks/probe-bb'].map((type,i)=>({
    id:String(i),metadata:{type,network:'tcp',processPath:'private/browser.exe',destinationIP:'192.0.2.10',destinationPort:443},
    chains:[i===0?'web':'local'],upload:5,download:55
  }));
  sample(connections,1000);
  for(const c of connections)c.download+=100;
  const {totals,detail}=sample(connections,3000);
  return {self:'aa',at:3000,traffic:totals,detail,records:{aa:{tun:true}},routes:[local,b],pool:{mode:'auto',v4:['local','bb']}};
}
test('exit view compares local end-to-end with the peer self-test only while its heartbeat is live',()=>{
  const s=demo(),u=uiState();
  u.page=1;s.at=new Date(now).toISOString();
  s.routes=[local,row('bb',2300)];s.records.bb={time:now-3000,rows:[{name:'bb',ms:480}]};
  for(const w of [45,65,72,90,100,106,120,180]){
    const lines=dashboard(s,u,w,25);
    assert.ok(lines.some(l=>l.text.includes('全程')&&l.text.includes('自测')));
    const item=u.items.find(r=>r.alias==='bb');
    assert.deepEqual([item.ms,item.own,item.gap],['2300ms','480ms',true]);
    const line=lines.flatMap(l=>l.spans||[]).find(p=>p.text.includes('2300ms'));
    assert.ok(line.text.includes('480ms'));
  }
  s.records.bb.time=now-16000;
  dashboard(s,u,120,25);
  assert.equal(u.items[1].own,'-');
});
test('internal legs never inflate totals and peer rates remain distinguishable',()=>{
  const s=demo();
  assert.equal(s.traffic.all.count,2);
  assert.equal(s.traffic.all.down,100);
  assert.equal(s.traffic.peer.down,50);
  assert.equal(s.traffic.out.down,50);
  assert.doesNotMatch(JSON.stringify(s.traffic),/192\.0|private|browser/);
  assert.doesNotMatch(JSON.stringify(s.detail),/private/);
});
test('viewport, drill-down, filter, freeze and confirmation work without a terminal',()=>{
  const u=uiState(),s=demo(),actions=[];
  const draw=(w=99,h=20)=>dashboard(s,u,w,h);
  const key=(k,w=true)=>handle(u,k.length===1?k:'',{name:k},s,m=>actions.push(m),w);
  for(const w of [35,55,79,100,128,170])for(const h of [7,12,24,55]){
    const lines=draw(w,h);assert.equal(lines.length,h);
    assert.ok(lines.every(l=>[...l.text].reduce((n,c)=>n+cellSize(c),0)<=w));
  }
  draw();key('return');draw();assert.equal(u.count,3);assert.equal(u.page,0);assert.ok(u.items[1].child);
  key('3');draw();assert.equal(u.count,2);
  key('/');key('b');key('r');key('return');draw();assert.equal(u.count,1);
  key('escape');key('escape');assert.equal(u.page,0);
  key('2');draw();key('down');draw();key('e');assert.equal(actions.length,0);
  key('escape');key('e');key('y');assert.equal(actions[0].id,'bb');
  key('space');key('x');assert.ok(!u.prompt);
  key('space');key('x',false);key('q');assert.ok(!u.prompt);
  key('5');draw();key('return');draw();key('down');key('return');key('y');assert.equal(actions[1].action,'policy');
});
