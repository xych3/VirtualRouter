import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {networkInterfaces} from 'node:os';
import {dashboard,uiState,handle} from '../src/ui/ui.mjs';
import {config,protectedNetworks} from '../src/routing/routes.mjs';

const send=(u,s,k)=>handle(u,k.length===1?k:'',{name:k},s,()=>assert.fail('unexpected command'));
test('connection sort keys stay in the connection view after a full cycle',()=>{
  const u=uiState();
  send(u,{},'3');
  const seen=new Set();
  for(let i=0;i<36;i++){send(u,{},'s');seen.add(u.sort)}
  assert.deepEqual([...seen].sort((a,b)=>a-b),[0,1,2,3,5,6,7,8,9,10]);
});
const snapshot=()=>{
  const stat={all:{tx:10,rx:11},local:{tx:10,rx:11},peer:{tx:0,rx:0},covered:3600000,
    groups:[{source:'pc',app:'sample',exit:'pc',tx:10,rx:11}],bins:[{tx:10,rx:11}]};
  const physical={...stat,all:{tx:110,rx:161},bins:[{tx:110,rx:161}]};
  return {self:'pc',records:{pc:{tun:true}},detail:{usage:{1:stat},physical:{1:physical},
    breakdown:{1:{groups:[{app:'TUN',tx:80,rx:70},{app:'Tailscale',tx:20,rx:20}]}}}};
};
test('history parent, NIC gap and nested parts obey numeric sort and pinning',()=>{
  const s=snapshot(),u=uiState();
  send(u,s,'h');u.historyOpen.add('nic:other');u.historySort=12;
  const draw=()=>dashboard(s,u,132,27);
  draw();
  assert.deepEqual(u.items.map(r=>r.app),['Other','TUN','Tailscale','Unassigned','sample']);
  u.historyAsc=true;draw();
  assert.deepEqual(u.items.map(r=>r.app),['sample','Other','Unassigned','Tailscale','TUN']);
  u.pins.add('nic:other');draw();assert.equal(u.items[0].app,'Other');
});
test('narrow history still labels each time bucket, and physical-only samples render',()=>{
  const s=snapshot(),u=uiState();
  send(u,s,'h');send(u,s,'t');
  const lines=dashboard(s,u,56,24);
  assert.ok(lines.some(l=>l.text.includes('0h')));
  delete s.detail.usage;send(u,s,'t');
  assert.doesNotThrow(()=>dashboard(s,u,100,24));
});
test('the terminal can hand sizing back to Node after losing its input bridge',()=>{
  const script=[
    "import {syncSize,releaseSize} from './src/ui/screen.mjs'",
    "Object.assign(process.stdout,{_handle:{getWindowSize(a){a[0]=91;a[1]=27;return 0}}})",
    "syncSize(150,45);releaseSize();console.log(syncSize().join('x'))"
  ].join(';');
  assert.equal(execFileSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',stdio:'pipe'}).trim(),'91x27');
});
test('dynamic rules never freeze a second copy of old adapter addresses into static rules',()=>{
  const adapters=networkInterfaces();
  const c={self:{ip:'100.64.0.1'},nic:Object.keys(adapters)[0],dns:'9.9.9.9',localBoundary:'local.json',localHostBoundary:'host.json'};
  const plan=config(c,[{name:'east',ip:'100.64.0.2',port:23456}]);
  for(const name of ['probe-local','probe-east','in-east']){
    const r=plan.engine.route.rules.filter(r=>r.inbound?.includes(name));
    const host=protectedNetworks(c,adapters,name!=='probe-local');
    assert.equal(r[0].rule_set[0],name==='probe-local'?'local-hosts':'local-networks');
    assert.equal(r[1].ip_cidr.some(x=>host.includes(x)),false);
    assert.ok(r[1].ip_cidr.includes('127.0.0.0/8'));
  }
});

import {activeUplink} from '../src/routing/uplink.mjs';
import {RouteHistory} from '../src/routing/experience.mjs';
test('the single-NIC fast path cannot override a missing default route or leave a wired rescue loop',async()=>{
  const interfaces={main:[{family:'IPv4',address:'192.0.2.21'}]};
  const allowed=['main','spare'],state={owner:13,selected:'spare',at:new Date().toISOString()};
  let queries=0;
  const query=async()=>{queries++;return undefined};
  const get=(name,wire)=>activeUplink(allowed,name,wire,state,13,interfaces,query);
  assert.equal(await get('main',false),'main');
  assert.equal(queries,0);
  assert.equal(await get('cable',true),undefined);
  assert.equal(await get('main',true),undefined);
  assert.equal(queries,2);
  state.selected='main';assert.equal(await get('cable',true),'main');
  assert.equal(queries,2);
});
test('late first bytes replace only their own timeout; no double counting or lost newer failures',()=>{
  const h=new RouteHistory(),args=['home','11.0.0.1:443','local'];
  const row=()=>h.rows('home',9000,true)[0];
  const late=h.timeout(...args,5000);
  assert.equal(row().fail,1);assert.ok(row().ttl>0);
  assert.equal(late(5300,5300),true);
  assert.deepEqual([row().ok,row().fail,row().ms,row().ttl],[1,0,5300,0]);
  assert.equal(late(6000,6000),false);
  const old=h.timeout(...args,7000);
  h.record(...args,null,7800);
  assert.equal(old(8300,8300),false);
  assert.equal(row().fail,2);assert.ok(row().ttl>0);
  const expired=h.timeout(...args,8500);
  h.clear();assert.equal(expired(9000,9000),false);
});

import {PassThrough} from 'node:stream';
import {EventEmitter,once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {inputEvents} from '../src/ui/input.mjs';
test('cold starts and retries retain keyboard input and use only one reader after handoff',async t=>{
  const input=new PassThrough(),children=[],modes=[],keys=[],sizes=[];
  input.setRawMode=value=>{input.raw=value};
  const launch=()=>{
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),exitCode:null,signalCode:null});
    child.kill=()=>{child.exitCode=1;child.emit('close')};
    child.stdin.on('finish',child.kill);
    children.push(child);return child;
  };
  const close=inputEvents(ch=>keys.push(ch),()=>{},(...x)=>sizes.push(x),m=>modes.push(m),
    {input,launch,windows:true,retryMs:2,readyMs:1800});
  t.after(close);
  assert.equal(input.raw,true);input.emit('keypress','a',{name:'a'});
  const first=children[0];
  const ack=once(first.stdin,'data');first.stdout.write('PREPARED\n');
  assert.equal(String((await ack)[0]),'1');
  assert.equal(input.raw,false);
  first.stdout.write('READY\nR 80 40\nK 67 99 0\n');
  first.kill();assert.equal(input.raw,true);
  input.emit('keypress','b',{name:'b'});
  for(let i=0;i<2;i++){
    for(let n=0;n<40&&children.length<i+2;n++)await delay(5);
    assert.equal(children.length,i+2);assert.equal(input.raw,true);
    children[i+1].kill();
  }
  await delay(30);
  assert.equal(children.length,3);assert.equal(input.listenerCount('keypress'),1);
  assert.deepEqual(modes,['keyboard','mouse','keyboard']);
  assert.deepEqual(keys,['a','c','b']);assert.deepEqual(sizes,[[80,40]]);
});
