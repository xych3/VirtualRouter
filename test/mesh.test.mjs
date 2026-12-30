import {test} from 'node:test';
import assert from 'node:assert/strict';
import {elect,history,hour} from '../src/mesh/election.mjs';
import {score,choose,rankPaths,config} from '../src/routing/routes.mjs';
import {wireFor} from '../src/mesh/links.mjs';
const row=(name,ms,ok=14)=>({name,ms,ok,all:21});
function reports(now,values,leader,review=hour){
 return new Map(Object.entries(values).map(([name,ms])=>[name,{time:now,leader,review,
 rows:[row(name,ms)],quality:{n:11,span:3000000,cost:ms,emergency:false}}]));
}
test('latency dominates minor site count or site weight changes',()=>{
 const slow=row('b',791,15),fast=row('a',660,13);
 const rows=[slow,fast,row('c',81,3)];
 assert.deepEqual(rankPaths(rows).map(x=>x.name),['a','b']);
 const pending=choose(rows,{name:'b',since:1},5,100000);
 assert.equal(pending.name,'b');assert.equal(pending.next,'a');
 assert.equal(choose(rows,pending,5,170000).name,'a');
 assert.equal(choose(rows,{}).name,'a');
 assert.equal(choose([row('b',1020),row('a',702)],{name:'b',since:1}).name,'a');
 assert.equal(choose([row('b',686),fast],{name:'b',since:1}).name,'b');
 assert.equal(choose([row('b',0,0),fast],{name:'b'}).name,'a');
 assert.equal(score('a',[{ms:110,ok:true},{ms:190,ok:true},{ok:false,weight:99}]).ms,150);
});
test('a short outage or single bad probe does not move leadership',()=>{
 const now=90000,s={name:'a',since:0},m=reports(now,{a:4300,b:650,c:500},'a');
 assert.equal(elect(m,s,'a',now).name,'a');
 m.get('a').time-=30000;
 assert.equal(elect(m,s,'a',now).name,'a');
 m.get('a').time-=16000;
 assert.equal(elect(m,s,'a',now).name,'c');
 m.get('a').time=now;m.get('a').quality.emergency=true;
 assert.equal(elect(m,s,'a',now).name,'c');
});
test('hourly review uses sustained cost, primary within 5%, and resists oscillation',()=>{
 const s={name:'b',since:0},m=reports(hour,{a:800,b:950,c:790},'b');
 assert.equal(elect(m,s,'a',hour-1).name,'b');
 m.get('a').rows[0].ms=1180;
 const next=elect(m,s,'a',hour);
 assert.equal(next.name,'a');assert.equal(next.review,2*hour);
 for(const r of m.values())r.leader='a';
 m.get('a').quality.cost=805;
 const held=elect(m,{name:'a',since:0},'a',hour);
 assert.equal(held.name,'a');
 m.get('c').quality.cost=600;
 assert.equal(elect(m,{name:'a',since:0},'a',hour).name,'c');
 m.get('c').quality.n=1;
 assert.equal(elect(m,{name:'a',since:0},'a',hour).name,'a');
});
test('one hour history ages out failures and does not weight rapid retries repeatedly',()=>{
 const severe=row('a',4000),good=row('a',500),broken=row('a',350,3);
 const one=history([],severe,1);
 assert.equal(one.quality.emergency,false);
 const two=history(one.samples,broken,30001);
 assert.equal(two.quality.emergency,true);assert.equal(two.quality.n,1);
 const clear=history(two.samples,good,hour+40000);
 assert.equal(clear.quality.cost,500);assert.equal(clear.quality.n,1);
});
test('two isolated leaders reconcile before hourly failback',()=>{
 const m=reports(50000,{a:500,b:600},'b');m.get('a').leader='a';
 for(const name of ['a','b'])assert.equal(elect(m,{name,since:0},'a',50000).name,'b');
});

test('wired-only mode has no overlay listeners and no transit to a second peer',()=>{
 const c={nic:'Ethernet',self:{ip:'100.75.0.1'},dns:'223.5.5.5',relayOnly:true,ipv6:true};
 const p={name:'west',tag:'west@lan',bind:'169.254.33.1',nic:'Ethernet',ip:'169.254.33.2',port:22441,rx:'a',tx:'b'};
 const plan=config(c,[p],true);
 const g=plan.engine;
 assert.equal(g.inbounds[0].listen,p.bind);
 assert.equal(g.outbounds[1].bind_interface,p.nic);
 assert.ok(g.outbounds.filter(x=>x.type==='selector').every(x=>x.outbounds.length===1&&x.default===p.tag));
 assert.ok(g.route.rules.filter(x=>x.inbound.includes('in-west@lan')).every(x=>x.action==='reject'));
 assert.deepEqual(plan.probes.map(x=>x.name),[p.tag]);
 assert.throws(()=>wireFor({...c,peers:[],wired:{local:p.bind,remote:p.ip,peer:'west'}}));
});

import {control} from '../src/mesh/control.mjs';
import {randomBytes} from 'node:crypto';
import {setTimeout as pause} from 'node:timers/promises';
test('two authenticated transports exchange reports without a central listener',async t=>{
 const key=randomBytes(32);
 const a={name:'a',ip:'127.0.0.2'},b={name:'b',ip:'127.0.0.3'};
 const one=new Map(),two=new Map();
 const open=async(self,p,records)=>{
   const ctl=await control({controller:'missing',self},[{...p,bind:self.ip,tag:p.name+'@lan',control:key}],records,()=>({prefer:'a',bonus:12}));
   t.after(()=>ctl.close());
   return ctl;
 };
 const left=await open(a,b,one),right=await open(b,a,two);
 left.publish({rows:[],via:'b@lan',tx:42});
 right.publish({rows:[],via:'a@lan',tx:99});
 for(let i=0;i<60&&(!one.has('b')||!two.has('a'));i++)await pause(50);
 assert.equal(one.get('b')?.tx,99);
 assert.equal(two.get('a')?.tx,42);
 assert.equal(left.live('b@lan'),true);
 assert.equal(right.live('a@lan'),true);
});
