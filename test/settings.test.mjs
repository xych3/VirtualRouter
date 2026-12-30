import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {normalize,change,standard} from '../src/runtime/settings.mjs';
import {address,application,exceptions} from '../src/routing/bypass.mjs';
import {options} from '../src/ui/options.mjs';
import {preferences,preparePolicy,selectFamily,blocked,dialPlan,selectors,installLanes,poolOf} from '../src/routing/pool.mjs';
import {graphScale,uiState,handle,dashboard,pointer} from '../src/ui/ui.mjs';
import {meter} from '../src/traffic/traffic.mjs';

const all=[{name:'east',cost:95},{name:'local',cost:135},{name:'west@lan',cost:250}];
const pool=[{...all[0],weight:1},{...all[1],weight:.4}];
const choose=(rule,rows=all,eligible=pool)=>selectFamily({all:rows,pool:eligible},rule,{},50000,1);
const fix=(target,fail='auto')=>({mode:'fixed',target,fail});
const live=()=>true;
test('preferences preserve defaults, old local mode, pause state and independent address families',t=>{
  const folder=mkdtempSync(join(tmpdir(),'vr-prefs-'));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  assert.equal(normalize({mode:'local'}).ip6.mode,'fixed');
  let p=normalize({paused:['south']});
  assert.equal(p.upFloor,1);assert.equal(p.wheel,1);
  p=change(p,'policy',{key:'ip4',...{mode:'fixed',target:'east'}},live);
  p=change(p,'policy',{key:'ip6',mode:'whole'},live);
  p=change(p,'policy',{key:'ip4',fail:'local'},live);
  p=change(p,'option',{key:'barFloor',value:5});
  preferences(folder).set(p);
  assert.deepEqual(preferences(folder).get(),p);
  assert.equal(p.ip6.mode,'whole');assert.deepEqual(p.ip4,fix('east','local'));
  assert.throws(()=>change(p,'policy',{key:'ip6',mode:'fixed',target:'east'},()=>false));
  assert.throws(()=>change(p,'policy',{key:'ip6',mode:'fixed',target:'south'},live));
  assert.throws(()=>change(p,'pause','east'));
  assert.throws(()=>change(p,'option',{key:'height',value:500}));
  assert.equal(change(p,'reset').barFloor,5);assert.equal(change(p,'displayDefaults').barFloor,1);
});
test('independent fixed, whole and split modes apply to TCP and to both families of selectors',()=>{
  const v4=choose(fix('west')),v6=choose({...standard(),mode:'whole'});
  assert.equal(v4.primary.name,'west@lan');
  assert.deepEqual(dialPlan(v4,'any',live),['west@lan']);
  assert.equal(dialPlan(v4,'transfer',live,null,true)[0],'local');
  assert.equal(choose(standard()).pool.length,2);
  const plan={engine:{inbounds:[{type:'tun'}],outbounds:['best','best6'].map(tag=>({
    tag,type:'selector',outbounds:['local','east','west@lan'],default:'local'})),route:{rules:[]}}};
  installLanes(plan);preparePolicy(plan,normalize({ip4:fix('west','block')}));
  assert.equal(plan.engine.outbounds[0].default,blocked);
  assert.equal(plan.engine.outbounds[1].default,'local');
  const pairs=selectors(plan,v4,v6,v4.primary.name,v6.primary.name);
  assert.equal(pairs.length,18);
  for(const [tag,target] of pairs)assert.equal(target,tag.includes('6')&&!tag.startsWith('lane:4')?'east':'west@lan');
  const down=choose(fix('missing','block'));
  for(const [tag,target] of selectors(plan,v4,down,v4.primary.name,down.primary.name)){
    if(tag==='best6'||tag.startsWith('lane:6:'))assert.equal(target,blocked);
  }
});
test('unavailable pinned targets recover, fall back or block without consulting cached alternatives',()=>{
  const different=choose(fix('missing')),local=choose(fix('missing','local')),deny=choose(fix('missing','block'));
  assert.deepEqual(dialPlan(different,'k',live),['east']);
  assert.deepEqual(dialPlan(local,'k',live),['local']);
  assert.deepEqual(dialPlan(deny,'k',live),[]);
  assert.equal(choose(fix('missing','local'),[all[0]],[pool[0]]).blocked,true);
  assert.equal(choose(fix('west'),[...all.slice(0,2),{name:'west',cost:250}]).primary.name,'west');
  assert.deepEqual(dialPlan(choose(fix('east')),'k',()=>false),[]);
  assert.deepEqual(dialPlan(deny,'k',live,null,true),[]);
  assert.deepEqual(dialPlan(deny,'k',live,'east@lan',false),[]);
});
test('only measured IPv6 candidates appear in the IPv6 picker',()=>{
  const measured=poolOf([{name:'east',at:9,ms:100,all:3,ok:3,v6:false},{name:'west@lan',at:9,v6:true,v6ms:80}],
    {self:'home',live,records:new Map(),policy:normalize(),v6:true,now:11});
  const items=options({pool:{options4:['east','local'],options6:measured.all.map(x=>x.name.split('@')[0])}});
  assert.deepEqual(items.find(x=>x.key==='ip6').menu.filter(x=>x.id.mode==='fixed').map(x=>x.id.target),['west']);
});
test('manual rules persist only verified names and networks',t=>{
  const dir=mkdtempSync(join(tmpdir(),'vr-direct-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const data=exceptions(dir,[],true);
  for(const invalid of ['0.0.0.0/0','2001:db8::1/64','10.0.0.9/24','http://test/','fe80::1%1','abc','1.2.3.4/33'])
    assert.throws(()=>address(invalid));
  assert.equal(address('2001:db8::/32'),'2001:db8::/32');
  assert.equal(address('1.2.3.4'),'1.2.3.4/32');
  for(const x of ['*.exe','C:\\Example.exe','/bin/agent.exe','bad\n.exe'])assert.throws(()=>application(x));
  data.edit({kind:'app',value:'Demo.exe'});data.edit({kind:'net',value:'2001:db8::/32'});
  assert.deepEqual(exceptions(dir,[],true).get(),{apps:['Demo.exe'],nets:['2001:db8::/32']});
});
test('per-process and per-host actions never add a peer or executable path',()=>{
  const sample=meter('home');
  const {detail,totals}=sample([{metadata:{type:'tun/system',processPath:'C:\\App\\Demo.exe',network:'tcp',destinationIP:'192.0.2.1',destinationPort:443},
    id:'1',upload:1,download:1024,chains:['local']}],1000);
  const status={self:'home',records:{home:{tun:true}},traffic:totals,detail,pool:normalize()};
  const u=uiState(),actions=[];
  const draw=()=>dashboard(status,u,119,29);
  const key=name=>handle(u,name.length===1?name:'',{name},status,m=>actions.push(m));
  draw();const row=u.hits.find(x=>x.index===0);
  const app=row.cells.find(c=>c.kind==='app');
  pointer(u,app.x,row.y,0,key,false,1000);draw();
  assert.ok(!u.prompt);assert.equal(u.index,0);
  pointer(u,app.x,row.y,0,key,false,1800);draw();
  assert.ok(!u.prompt);
  pointer(u,app.x,row.y,0,key,true,1900);draw();
  assert.ok(!u.prompt);assert.ok(u.expanded.has(u.selected.key));
  key('p');draw();key('d');draw();assert.ok(u.prompt);assert.equal(actions.length,0);
  assert.ok(!u.hits.some(h=>h.key==='y'));key('y');
  assert.equal(actions[0].id.value,'Demo.exe');
  key('3');draw();key('i');key('y');assert.equal(actions[1].id.value,'192.0.2.1');
  assert.doesNotMatch(JSON.stringify(totals),/Demo|192\.0/);
  u.selected.inbound=true;key('i');key('d');assert.equal(u.prompt,null);
});
test('chart floors, linked scale and retained peaks reflect the selected window',()=>{
  const data=[{at:100,up:20000000,down:1},{at:85000,up:120,down:1200000}];
  const s=graphScale(data,{});
  assert.equal(s.up.limit,1048576);assert.equal(s.up.peak,120);
  assert.ok(s.down.limit>=1200000);
  const long=graphScale(data,{linked:true,seconds:120});
  assert.equal(long.down.limit,long.up.limit);assert.ok(long.up.limit>=20000000);
  const u=uiState(),status={pool:normalize(),self:'a',records:{a:{tun:true}},traffic:{all:{up:12,down:0},history:data},
    detail:{groups:[{key:'one',app:'test',source:'a',exit:'a',count:1,up:12,down:0,tx:12,rx:0}]}};
  const lines=dashboard(status,u,119,28);
  assert.equal(lines.filter(l=>l.spans?.some(x=>x.bg==='#152840')).length,4);
  assert.match(lines.find(l=>l.text.includes('上限')).text,/上限 1MB\/s/);
  assert.ok(lines.some(l=>l.text.includes('100%')&&!l.spans.some(z=>z.bg==='#e0e8f4')));
  const steps=[];
  pointer(u,1,1,1,v=>steps.push(v));assert.deepEqual(steps,['down']);
  pointer(u,1,1,-2,v=>steps.push(v));assert.deepEqual(steps,['down','up','up']);
});

test('axis and share floors can independently follow measured data',()=>{
  const sample=[{at:1234,up:801,down:4500}];
  const scaled=graphScale(sample,{upFloor:0,downFloor:5});
  assert.equal(scaled.up.limit,900);
  assert.equal(scaled.down.limit,5*1024*1024);
  const u=uiState();
  const status={pool:normalize({barFloor:0}),self:'me',records:{me:{tun:true}},
    traffic:{all:{up:801,down:0},history:sample},
    detail:{groups:[{source:'in',app:'-',inbound:true,exit:'me',key:'in',count:1,tx:12,rx:0,up:801,down:0}]}};
  const rows=dashboard(status,u,119,28);
  const row=rows.find(x=>x.text.includes('INBOUND'));
  assert.match(row.text,/in +- +INBOUND/);
  assert.ok(row.spans.some(z=>z.bg==='#76b7b3'));
  assert.ok(rows.some(x=>x.text.includes('占比'))&&!rows.some(x=>x.text.includes('占比 自动')));
  assert.ok(row.spans.find(x=>x.text.includes('100%')).x<row.spans.find(x=>x.bg==='#76b7b3').x);
  assert.ok(rows.some(x=>x.text.includes('应用')&&!x.text.includes('应用 /')));
});
test('path reports observed exit, not the process exception intent',async()=>{
  const {flowPath}=await import('../src/ui/ui.mjs');
  assert.equal(flowPath({inbound:true,exit:'me'},'me'),'INBOUND');
  assert.equal(flowPath({exit:'me'},'me'),'DIRECT');
  assert.equal(flowPath({exit:'west@lan'},'me'),'RELAY');
  assert.equal(flowPath({exit:'-'},'me'),'-');
});
test('first screen shows the current worker phase and no stale legacy sections',async()=>{
  const {panelLayout}=await import('../src/ui/screen.mjs');
  for(const stage of ['device','network','peers','policy','engine','verify']){
    const {lines}=panelLayout({phase:'starting',stage,mode:'TUN'},120,30,50);
    const output=lines.map(l=>l.text).join(' ');
    assert.match(output,/[1-6] \/ 6/);
    assert.doesNotMatch(output,/MESH|PATHS|ROUTE CACHE|HTTPS|IPv4/);
  }
});

test('traffic source, application and exit headings toggle natural name order with blanks last',()=>{
  const rows=[['pc10','Tool10','west2'],['pc2','Tool2','west10'],['pc1','-','north']];
  const u=uiState();
  const s={self:'north',records:{north:{tun:true}},pool:normalize(),
    detail:{groups:rows.map(([source,app,exit],i)=>({source,app,exit,inbound:app==='-',key:String(i),
      up:3-i,down:0,tx:0,rx:0,count:1,tcp:1,udp:0}))}};
  const draw=()=>dashboard(s,u,119,28);
  function sort(column,expected,asc){
    draw();
    const h=u.hits.find(z=>z.sort===column);
    pointer(u,h.end-1,h.y,0,()=>assert.fail());
    const lines=draw();
    assert.equal(u.ascending,asc);
    assert.deepEqual(u.items.map(x=>String(rows.findIndex(r=>r[0]===x.source))),expected);
    assert.ok(lines[h.y].text.includes(asc?'^':'v'));
  }
  sort(5,['2','1','0'],true);sort(5,['0','1','2'],false);
  sort(6,['1','0','2'],true);sort(6,['0','1','2'],false);
  sort(7,['2','0','1'],true);sort(7,['1','0','2'],false);
  sort(2,['0','1','2'],false);sort(2,['2','1','0'],true);
});

test('both graph axes use integer preset steps, including automatic scales',()=>{
  const m=1024**2;
  for(const [measured,want] of [[0,1],[1,1],[1.01,5],[3.5,5],[5,5],[5.1,10],[10,10],[10.1,20],[24.99,30],[39,40],[99.7,100],[120,200]]){
    const s=graphScale([{at:5,up:measured*m,down:measured*m}],{downFloor:0});
    assert.equal(s.up.limit,want*m);
    if(measured)assert.equal(s.down.limit,want*m);
    assert.equal(s.up.peak,measured*m);
  }
});
