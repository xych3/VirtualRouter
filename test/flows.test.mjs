import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {flowWatch,probeDelay,DialGuard} from '../src/traffic/flows.mjs';
import {config,closePeerFlow} from '../src/routing/routes.mjs';
import {monitor} from '../src/runtime/diagnostics.mjs';

const flow=(network='udp',type='shadowsocks/in-peer')=>({id:randomUUID(),metadata:{network,type,
  processPath:'C:\\private\\AweSun.exe (private)',destinationIP:'192.0.2.1',destinationPort:'443',
  sourceIP:'192.0.2.2',sourcePort:'55555'},chains:['local'],upload:4,download:0});
test('only continuous idle peer UDP can be retired, after five minutes',async()=>{
  const deleted=[],sample=flowWatch(async id=>deleted.push(id));
  const a=flow(),b=flow(),tcp=flow('tcp'),tun=flow('udp','tun/system'),moved=flow(),bad=flow(),unknown=flow();
  moved.chains=['other'];bad.id='';delete unknown.upload;
  const list=[a,b,tcp,tun,moved,bad,unknown];
  let f;
  for(let t=100;t<=300100;t+=2500){
    b.download++;
    f=sample(list,t);
  }
  assert.deepEqual(deleted,[a.id]);assert.equal(f.stalePeerUDP,1);
  assert.equal(f.peerNonLocal,1);assert.equal(f.udpApps.awesun,1);
  assert.equal(f.peerTCP,1);assert.equal(f.udpTargets,1);
  assert.ok(!JSON.stringify(f).includes(a.id));
  assert.doesNotMatch(JSON.stringify(f),/private|192\.0|55555/);
  assert.equal(sample(list,320100).stalePeerUDP,0);
  await assert.rejects(closePeerFlow({},''),/Invalid/);
});
test('cleanup has bounded batches and skips missing samples and invalid counters',async()=>{
  const list=Array.from({length:150},()=>flow());
  const deleted=[],sample=flowWatch(async id=>deleted.push(id));
  for(let t=1;t<=300001;t+=5000)sample(list,t);
  await new Promise(r=>setImmediate(r));
  assert.equal(deleted.length,32);
  assert.equal(sample(list,410001).stalePeerUDP,0);
  assert.equal(sample(list,409001).intervalMs,0);
  assert.equal(sample([flow('tcp')],410001).observedTCP,1);
});
test('failed dial cooldown is isolated by path and endpoint and successful dials reset it',()=>{
  const g=new DialGuard();
  for(let i=0;i<12;i++)g.fail('one',1);
  assert.equal(g.blocked('one',300),true);assert.equal(g.blocked('two',300),false);
  assert.equal(g.blocked('one',5001),false);
  for(let i=0;i<12;i++)g.fail('one',6000);
  g.success('one');assert.equal(g.blocked('one',6001),false);
  assert.equal(probeDelay(1000,1001),29999);assert.equal(probeDelay(1000,31000),0);
});
test('engine self-reentry is rejected before any TUN forwarding',()=>{
  const c={self:{ip:'100.75.0.1'},nic:'test',dns:'192.0.2.1',engine:'C:\\app\\sing-box.exe'};
  const cfg=config(c,[{name:'peer',ip:'100.75.0.2',port:12345}],true).engine;
  const rules=cfg.route.rules.filter(r=>r.inbound?.includes('system'));
  assert.equal(rules[0].action,'reject');assert.deepEqual(rules[0].process_path,[c.engine]);
  assert.equal(rules[1].outbound,'local');
  assert.equal(cfg.inbounds.find(i=>i.type==='shadowsocks').udp_timeout,'2m');
});
test('flow burst logging is bounded independently of probe rounds',()=>{
  const events=[],observe=monitor((name,fields)=>events.push({name,fields}),{self:{name:'me'},nic:'wifi',peers:[]});
  const s={self:'me',controller:'me',mesh:{links:[]},records:{me:{sample:1,via:'me',v6:'-',connections:600}},routes:[],flows:flowWatch(()=>{})([flow()])};
  observe(s,40000);observe(s,41000);s.records.me.connections=1200;observe(s,42000);observe(s,71000);
  assert.deepEqual(events.map(e=>e.name),['flow-burst','route','flow-burst']);
  assert.doesNotMatch(JSON.stringify(events),/private|192\.0/);
});
