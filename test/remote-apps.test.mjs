import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../src/routing/routes.mjs';
import {parseDirect,directPlan} from '../src/routing/direct.mjs';
import {flowWatch} from '../src/traffic/flows.mjs';
const names=['AweSun.exe','RustDesk.exe','ToDesk.exe'];
test('remote tools use physical egress only when enrolled, before the IPv6 and web selectors',async()=>{
  const c={self:{ip:'100.75.0.1'},nic:'wifi',dns:'192.0.2.1',ipv6:true};
  const peers=[{name:'north',tag:'north@lan',ip:'169.254.1.1',port:5000}];
  const rules=()=>config(c,peers,true).engine.route.rules;
  const remote=r=>r.process_name?.some(n=>names.includes(n));
  assert.equal(rules().filter(remote).length,0);
  const policy=parseDirect({remoteApps:names});
  c.direct=await directPlan(c,policy,{});
  const r=rules(),apps=r.filter(remote);
  assert.equal(apps.length,2);
  assert.equal(apps[0].udp_timeout,'30s');assert.equal(apps[0].network,'udp');
  assert.deepEqual(apps[0].process_name,['AweSun.exe']);
  assert.deepEqual(apps[1].process_name,names);assert.equal(apps[1].network,undefined);
  assert.ok(apps.every(v=>v.outbound==='local'&&v.inbound.join('')==='system'));
  assert.ok(r.indexOf(apps[1])<r.findIndex(v=>v.outbound==='best6'));
  c.relayOnly=true;
  assert.equal(rules().filter(remote).length,0);
  assert.equal((await directPlan(c,policy,{})).remoteApps,undefined);
  for(const remoteApps of [['*'],['app.exe'],'AweSun.exe',null])assert.throws(()=>parseDirect({remoteApps}));
});
test('only opted-in unanswered local idle AweSun UDP can use short fallback cleanup',()=>{
  const list=names.map(processPath=>({id:randomUUID(),metadata:{type:'tun/system',network:'udp',processPath},chains:['local'],upload:1,download:0}));
  const clone=()=>({...list[0],id:randomUUID()});
  const active=clone(),answered={...clone(),download:1},away={...clone(),chains:['peer']};
  const tcp={...clone(),metadata:{...list[0].metadata,network:'tcp'}};
  list.push(active,answered,away,tcp);
  const deleted=[],check=flowWatch(async id=>deleted.push(id),names);
  const normal=flowWatch(()=>assert.fail('default must not close local UDP'));
  let f;
  for(let t=1;t<=35001;t+=2500){
    active.upload++;f=check(list,t);normal(list,t);
  }
  assert.deepEqual(deleted,[list[0].id]);
  assert.equal(f.remoteLocal,6);assert.equal(f.remoteOther,1);
  assert.equal(f.staleAweUDP,1);
});
