import test from 'node:test';
import assert from 'node:assert/strict';
import {counters} from '../src/traffic/interfaces.mjs';
import {originRows} from '../src/traffic/origins.mjs';
import {splitOrigins} from '../src/traffic/attribution.mjs';
import {meter} from '../src/traffic/traffic.mjs';
import {dashboard,uiState,flowPath} from '../src/ui/ui.mjs';
import {roots} from '../src/ui/tree.mjs';

const ips=['192.0.2.1','192.0.2.2'];
function example(){
  const rows=ips.map((ip,i)=>({src:32001+i,port:8080,server:70,client:'Editor',pid:45,proxy:'verge-mihomo',tx:100+i,rx:500+i}));
  const links=rows.map(({src,port,server},i)=>({src,port,server,remote:ips[i]}));
  const sockets=ips.map((remote,i)=>({src:53003+i,port:443,server:70,remote}));
  const snapshot=originRows({state:'ok',rows,links,sockets,time:1000});
  const read=meter('host');
  const traffic=read(sockets.map(({src,port,remote},i)=>({
    id:'tun'+i,upload:400+i,download:800+i,chains:[i?'peer':'local'],
    metadata:{network:'tcp',type:'tun/system',processPath:'verge-mihomo.exe',destinationIP:remote,destinationPort:port,sourcePort:src}
  })),1000);
  return {snapshot,raw:traffic.detail.raw,traffic,rows,links,sockets};
}
test('one application aggregates multiple confirmed paths and keeps each TUN byte once',()=>{
  const {snapshot,traffic,raw}=example();
  const grouped=splitOrigins(snapshot,raw).get('verge-mihomo');
  assert.equal(grouped.length,2);
  assert.deepEqual(grouped.map(x=>[x.app,x.exit,x.tx,x.rx,flowPath(x,'host')]),
    [['Editor','host',100,500,'PROXY'],['Editor','peer',101,501,'PROXY']]);
  const u=uiState();
  u.origins=snapshot;
  for(const g of roots(traffic.groups,true))u.expanded.add(g.key);
  const s={pool:{origins:true},self:'host',records:{host:{}},traffic:traffic.totals,detail:traffic.detail};
  const text=dashboard(s,u,134,30).map(l=>l.text).join('\n');
  assert.match(text,/来源 +应用 +路径 +出口/);
  assert.doesNotMatch(text,/MIXED|个出口|本机代理|本机入口|出口连接/);
  for(const row of u.items.filter(r=>r.originApp))assert.equal(u.items.find(g=>g.key===row.parentKey).exit,row.exit);
  assert.equal(u.items.length,2);
  assert.deepEqual(u.items.map(r=>flowPath(r,'host')),['PROXY','PROXY']);
  assert.equal(u.items[1].tx,201);assert.equal(u.items[1].count,2);
  u.expanded.add(u.items[1].key);dashboard(s,u,134,30);
  assert.deepEqual(u.items.slice(2).map(x=>x.exit).sort(),['host','peer']);
  assert.equal(u.items.filter(r=>!r.child).reduce((n,r)=>n+r.tx,0),801);
  assert.equal(traffic.totals.all.rx,1601);
});
test('unknown, ambiguous and truncated proxy tuples cannot be assigned to an exit',()=>{
  const {snapshot,raw}=example();
  const resolve=()=>splitOrigins(snapshot,raw).get('verge-mihomo');
  raw.push({...raw[0],exit:'other'});
  assert.equal(resolve().filter(r=>r.resolved).length,1);
  snapshot.capped=true;
  const [unresolved]=resolve();
  assert.equal(unresolved.count,2);assert.equal(unresolved.exit,'verge-mihomo');
  assert.equal(flowPath(unresolved,'host'),'PROXY');
  snapshot.capped=false;
  for(const r of raw)r.inbound=true;
  assert.equal(resolve()[0].resolved,false);
});
test('unmapped PID or missing port never borrows a different proxy socket',()=>{
  const {snapshot,raw}=example();
  const output=()=>splitOrigins(snapshot,raw).get('verge-mihomo');
  snapshot.sockets[0].server++;
  snapshot.sockets[1].src++;
  assert.equal(output().length,1);assert.equal(output()[0].resolved,false);
});
test('single-exit fallback requires complete ownership evidence, labels inference',()=>{
  const {rows,sockets,raw}=example();
  const snap=originRows({state:'ok',time:1000,rows,sockets});
  assert.equal(splitOrigins(snap,raw).get('verge-mihomo')[0].resolved,false);
  raw.forEach(r=>r.exit='peer');
  const result=splitOrigins(snap,raw).get('verge-mihomo')[0];
  assert.ok(result.inferred&&result.flows.every(r=>r.inferred));assert.equal(result.exit,'peer');
  assert.equal(splitOrigins(snap,raw.slice(1)).get('verge-mihomo')[0].resolved,false);
});
test('hardware deltas include a second NIC and bypass traffic without counting virtual totals',()=>{
  const sample=counters();
  assert.equal(sample([[1,500,700],[2,1000,1000]],0).ready,false);
  const nic=sample([[1,1524,1724],[1,1524,1724],[2,2024,4072]],2000);
  assert.deepEqual([nic.up,nic.down,nic.tx,nic.rx,nic.count],[1024,2048,2048,4096,2]);
  const s={self:'host',records:{host:{}},traffic:{nic,all:{up:70,down:80},history:[]}};
  const text=dashboard(s,uiState(),130,30).map(l=>l.text).join('\n');
  assert.match(text,/网卡上传 1.0K\/s/);assert.match(text,/网卡下载 2.0K\/s/);
  assert.match(text,/活跃/);
});
test('NIC hotplug, reset and long gaps baseline independently',()=>{
  const read=counters();
  read([[1,20,20]],0);
  assert.equal(read([[1,50,40],[2,800000,900000]],2000).tx,30);
  assert.equal(read([[2,800001,900001]],4000).tx,31);
  assert.equal(read([[2,1,1]],6000).ready,false);
  assert.equal(read([[2,40,40]],26000).ready,false);
  assert.equal(read([[2,50,42]],28000).rx,23);
});
test('NIC history is a separate series from per-app time buckets',()=>{
  const group={key:'a',source:'host',app:'App',exit:'peer',tx:100,rx:100};
  const nic={all:{tx:2048,rx:4096},covered:4000,bins:[{tx:2048,rx:4096}]};
  const usage={all:{tx:100,rx:100},covered:9000,local:group,peer:{tx:0,rx:0},groups:[group]};
  const s={self:'host',records:{host:{}},detail:{physical:{1:nic},usage:{1:usage}}};
  const u=uiState();u.history=true;
  const text=dashboard(s,u,132,28).map(l=>l.text).join('\n');
  assert.match(text,/网卡合计 6.0K/);assert.match(text,/应用合计 200B/);
  assert.equal(u.items[0].tx,100);
  u.trend=true;dashboard(s,u,132,28);assert.equal(u.items[0].tx,2048);
});

import {handle} from '../src/ui/ui.mjs';
import {Usage} from '../src/traffic/usage.mjs';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const socket=(src,app='ssh')=>({app,pid:5101,local:'192.0.2.2',remote:'198.51.100.10',src,port:22,tx:12000,rx:16000});
test('direct SSH and Python bytes are counted once on the same sample, with a visible NIC remainder',t=>{
  const dir=mkdtempSync(join(tmpdir(),'vr-count-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const read=meter('host'),sockets=[socket(2021),socket(2022),socket(2023,'python')];
  const start=Date.now()-4000;
  const first=read([],start,sockets);
  assert.equal(first.totals.all.tx,0);
  for(const s of sockets){s.tx+=10000;s.rx+=2000}
  const nic={up:16000,down:3400,tx:32000,rx:6800,ready:true,history:[]};
  const v=read([],start+2000,sockets,nic);
  assert.deepEqual([v.totals.all.up,v.totals.all.down,v.totals.native.count],[15000,3000,3]);
  assert.equal(v.totals.out.count,0);
  assert.doesNotMatch(JSON.stringify(v.totals),/ssh|python|192\.0|198\.51|5101/);
  const state={self:'host',records:{host:{}},traffic:v.totals,detail:v.detail},u=uiState();
  const draw=()=>dashboard(state,u,140,31);
  draw();assert.equal(u.items[0].app,'ssh');assert.equal(u.items[0].count,2);
  assert.equal(flowPath(u.items[0],'host'),'DIRECT');
  assert.equal(u.items.at(-1).app,'Other');assert.equal(u.items.at(-1).up,1000);
  assert.equal(u.items.reduce((a,x)=>a+x.down,0),nic.down);
  handle(u,'',{name:'return'},state,()=>{});draw();
  assert.equal(u.items.filter(x=>x.child&&x.port===22).length,2);
  u.page=2;draw();assert.equal(u.items.length,3);
  const usage=new Usage(dir,start);usage.sample(start+2000,v.interval,v.groups);usage.flush();
  assert.doesNotMatch(readFileSync(usage.file(usage.today),'utf8'),/198\.51|5101|192\.0/);
  for(const d of [1,7,30])assert.deepEqual(usage.snapshots(start+2000)[d].all,{tx:30000,rx:6000});
});
test('duplicate sockets, the engine and loopback are excluded; counters rebase after reset or PID reuse',()=>{
  const read=meter('host',undefined,100);
  const row=socket(4400),rows=[row,row,{...row,src:4401,pid:100},{...row,src:4402,local:'127.0.0.1'}];
  const tunnel={id:'tun',chains:['west'],metadata:{network:'tcp',type:'tun/system',processPath:'ssh.exe',
    destinationIP:row.remote,destinationPort:22,sourcePort:4400},upload:123,download:321};
  assert.equal(read([tunnel],1000,rows).totals.native.count,0);
  assert.equal(read([],2000,rows).totals.native.count,1);
  row.tx=1;assert.equal(read([],3000,rows).totals.all.up,0);
  row.tx=99;assert.equal(read([],4000,rows).totals.all.up,98);
  row.pid++;row.tx=200;assert.equal(read([],5000,rows).totals.all.up,0);
  row.tx=null;const b=read([],6000,rows);assert.equal(b.totals.native.missing,1);assert.ok(b.detail.raw[0].unknown);
  row.tx=400;assert.equal(read([],7000,rows).totals.all.up,0);
});
test('proxy inner leg remains inspectable without charging bytes alongside the actual uplink',()=>{
  const read=meter('host');
  const conn=(app,exit,id)=>({id,metadata:{network:'tcp',type:'tun/system',processPath:app+'.exe',destinationIP:'192.0.2.15',destinationPort:443},chains:[exit],upload:400,download:900});
  const v=read([conn('Browser','process-proxy-http-8123','one'),conn('xray','local','two')],1000);
  assert.equal(v.detail.raw.length,2);assert.equal(v.totals.all.count,1);assert.equal(v.totals.all.rx,900);
  assert.equal(v.totals.out.count,0);assert.equal(v.totals.forced,1);
  const state={self:'host',records:{host:{}},traffic:v.totals,detail:{...v.detail,ports:{rules:[{port:8123,app:'xray'}]}}},u=uiState();
  dashboard(state,u,132,26);handle(u,'',{name:'return'},state,()=>{});dashboard(state,u,132,26);
  assert.deepEqual(u.items.map(r=>r.app),['xray','Browser']);assert.equal(flowPath(u.items[1],'host'),'PROXY');
  state.detail.ports.rules[0].app='PrivateRelay';
  state.detail.groups[0].app='PrivateRelay';
  const client=uiState();
  dashboard(state,client,132,26);handle(client,'',{name:'return'},state,()=>{});dashboard(state,client,132,26);
  assert.deepEqual(client.items.map(r=>r.app),['PrivateRelay','Browser']);
});
test('keyboard proxy editor pins a displayed system port, validates manual ports and requires confirmation',()=>{
  const state={self:'host',records:{host:{}},detail:{ports:{system:{kind:'http',port:8888},rules:[]}}};
  const u=uiState(),sent=[];u.selected={exe:'browser.exe'};
  const key=k=>handle(u,k.length===1?k:'',{name:k},state,v=>sent.push(v));
  key('p');key('a');assert.ok(u.prompt);assert.equal(sent.length,0);key('y');
  assert.deepEqual(sent[0].id,{exe:'browser.exe',kind:'http',port:8888});
  key('p');key('s');key('0');key('return');assert.ok(u.editor);key('backspace');
  for(const n of '1090')key(n);key('return');key('y');
  assert.deepEqual(sent[1].id,{exe:'browser.exe',kind:'socks5',port:1090});
  key('p');key('h');key('escape');assert.equal(sent.length,2);
});

test('Tailscale TCP stays on its real program, tunnel residuals deduct relayed returns once',()=>{
  const read=meter('host');
  const tcp={...socket(5010,'Remote'),overlay:true};
  const tun=(id,upload,download)=>({id,metadata:{network:'tcp',type:id==='in'?'shadowsocks/in-east':'tun/system',processPath:'OtherTool.exe'},chains:[id==='in'?'local':'peer'],upload,download});
  read([tun('in',0,0),tun('out',0,0)],1000,[tcp]);
  tcp.tx+=2000;tcp.rx+=500;
  const card={up:4000,down:1400,ms:1000,ready:true,mesh:{up:2600,down:900},tun:{up:340,down:140}};
  const v=read([tun('in',50,100),tun('out',300,50)],2000,[tcp],card);
  assert.equal(v.totals.overlay.up,2000);
  assert.equal(v.totals.all.up,2350);assert.equal(v.totals.all.down,650);
  assert.equal(v.groups.find(r=>r.app==='Remote').overlay,1);
  assert.deepEqual(v.totals.gaps.map(p=>[p.up,p.down]),[[200,300],[40,90],[1410,360]]);
  assert.doesNotMatch(JSON.stringify(v.totals),/Remote|198\.51\./);
});
test('NIC difference opens, keeps stable subtotals and collapses back to its own row',()=>{
  const u=uiState(),t={nic:{ready:true,up:300,down:80,history:[]},all:{up:100,down:60},gaps:[
    {app:'Tailscale',up:180,down:10,tx:420,rx:160},{app:'TUN',up:10,down:6,tx:23,rx:87}]};
  const s={self:'home',records:{home:{}},traffic:t,detail:{groups:[]}};
  const draw=()=>dashboard(s,u,134,30);
  const enter=()=>handle(u,'',{name:'return'},s,()=>{});
  draw();enter();draw();
  assert.deepEqual(u.items.map(r=>r.app),['Other','Tailscale','TUN','Unassigned']);
  for(const key of ['up','down','tx','rx'])assert.equal(u.items.slice(1).reduce((n,r)=>n+r[key],0),u.items[0][key]);
  assert.match(u.items[1].note,/TCP/);
  handle(u,'',{name:'down'},s,()=>{});draw();enter();draw();
  assert.equal(u.items.length,1);assert.equal(u.selected.app,'Other');
});
test('historical NIC residual never charges more than the period difference',()=>{
  const u=uiState();u.history=true;
  const stat={all:{tx:100,rx:42},local:{tx:100,rx:42},peer:{tx:0,rx:0},covered:4000,groups:[]};
  const s={self:'n',records:{n:{}},detail:{physical:{1:{covered:4500,all:{tx:104,rx:90}}},usage:{1:stat},
    breakdown:{1:{groups:[{app:'Tailscale',tx:500,rx:0},{app:'TUN',tx:40,rx:38}]}}}};
  dashboard(s,u,130,30);
  handle(u,'',{name:'return'},s,()=>{});dashboard(s,u,130,30);
  assert.deepEqual(u.items.map(r=>[r.tx,r.rx]),[[4,48],[4,0],[0,38],[0,10]]);
});
test('reset or overlap with the physical total cannot create a negative or cumulative gap spike',()=>{
  const read=meter('host'),a=socket(5001);
  read([],1000,[a]);a.tx+=9000;
  const v=read([],2000,[a],{ready:true,ms:1000,up:10,down:20,mesh:{up:30,down:1000},tun:{up:306,down:1024}});
  assert.deepEqual(v.totals.gaps.map(r=>[r.tx,r.rx]),[[0,20],[0,0],[0,0]]);
  assert.equal(read([],50000,[a],{ready:false}).totals.gaps,undefined);
});
