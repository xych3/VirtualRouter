import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {originRows,originWatcher} from '../src/traffic/origins.mjs';
import {removePeer,enrollment,usableAlias} from '../src/mesh/identity.mjs';
import {Usage,persistSummary} from '../src/traffic/usage.mjs';
import {dashboard,handle,pointer,uiState} from '../src/ui/ui.mjs';
import {meter} from '../src/traffic/traffic.mjs';
const day=86400000,now=day*20350+3600000;
function directory(t){
  const home=mkdtempSync(join(tmpdir(),'vr-usage-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  return home;
}
const local={source:'local',app:'Browser',exit:'west',up:5,down:10};
const remote={source:'west',app:'-',exit:'local',up:15,down:5,inbound:true};
test('history survives restart, honors rolling windows, drops old files and skips long gaps',t=>{
  const home=directory(t),u=new Usage(home,now-day*33);
  for(const days of [33,15,2,0])u.sample(now-day*days,2000,[local,remote]);
  u.sample(now+1000,10001,[local]);
  u.flush();
  assert.equal(readdirSync(u.dir).length,3);
  const a=new Usage(home,now+1100).snapshots(now+1100);
  for(const [period,n] of [[1,1],[7,2],[30,3]]){
    const r=a[period];
    assert.equal(r.covered,n*2000);assert.equal(r.peer.tx,n*30);assert.equal(r.local.rx,n*20);
    assert.equal(r.all.tx,n*40);assert.equal(r.all.rx,n*30);
    assert.equal(r.bins.reduce((v,b)=>v+b.tx,0),r.all.tx);
  }
});
test('only observed deltas on outer connections reach disk, never host names, paths or IPs',t=>{
  const sample=meter('local'),u=new Usage(directory(t),now);
  const rows=['tun/system','socks/probe-x','shadowsocks/in-east'].map((type,id)=>({id,
    metadata:{type,processPath:'C:/secret/demo.exe',host:'test.invalid',network:'tcp',destinationIP:'192.0.2.1',destinationPort:443},
    download:12345,upload:222,chains:['local']}));
  sample(rows,now);
  for(const x of rows){x.download+=333;x.upload+=2}
  const {groups,interval}=sample(rows,now+2500);
  u.sample(now+2500,interval,groups);
  assert.deepEqual(u.snapshots(now+2500)[1].all,{tx:4,rx:666});
  const path=u.file(u.today);const data=readFileSync(path,'utf8');
  assert.doesNotMatch(data,/secret|invalid|192\.0\.2|probe|12345/);
  writeFileSync(path,'{');
  assert.ok(new Usage(join(u.dir,'..'),now).snapshots(now).warning);
});
test('history bounds bucket cardinality, navigates time and application views with mouse and keys',t=>{
  const u=new Usage(directory(t),now);
  u.sample(now,1000,Array.from({length:400},(_,i)=>({...local,app:'app'+i})));
  const usage=u.snapshots(now);
  assert.equal(usage[1].all.tx,2000);assert.ok(usage[1].groups.length<=34);
  const ui=uiState(),s={self:'local',records:{local:{tun:true}},detail:{usage}};
  const send=k=>handle(ui,k.length===1?k:'',{name:k},s,()=>assert.fail());
  const draw=()=>dashboard(s,ui,120,29).map(x=>x.text).join('\n');
  assert.doesNotMatch(draw(),/6 历史/);send('6');assert.equal(ui.page,0);assert.equal(ui.history,false);
  const tab=ui.hits.find(h=>h.key==='history');pointer(ui,tab.x,tab.y,0,send);
  assert.equal(ui.page,0);assert.equal(ui.history,true);assert.match(draw(),/24h/);
  const h=ui.hits.find(x=>x.key==='period7');
  pointer(ui,h.x,h.y,0,send);draw();assert.equal(ui.days,7);
  send('t');draw();assert.equal(ui.count,7);
  send('right');draw();assert.equal(ui.count,30);
  send('left');send('left');draw();assert.equal(ui.count,24);
  send('h');draw();assert.equal(ui.history,false);assert.equal(ui.page,0);
});
test('history folds by source and app; period controls and direct commands stay independent',t=>{
  const u=new Usage(directory(t),now);
  u.sample(now,1000,[local,{...local,exit:'local',up:13},remote]);
  const ui=uiState(),s={self:'local',records:{local:{tun:true}},detail:{usage:u.snapshots(now)}};
  const send=k=>handle(ui,k.length===1?k:'',{name:k},s,()=>assert.fail());
  const draw=()=>dashboard(s,ui,120,26);
  send('h');draw();
  assert.equal(ui.count,2);assert.equal(ui.items[0].tx,18);assert.equal(ui.items[0].rx,20);
  assert.equal(ui.items[0].expandable,true);
  const a=ui.hits.find(h=>h.index===0);
  pointer(ui,1,a.y,0,send);draw();
  assert.equal(ui.count,4);
  assert.equal(ui.items.filter(r=>r.child).reduce((n,r)=>n+r.tx+r.rx,0),38);
  assert.equal(ui.items.filter(r=>!r.child).reduce((n,r)=>n+r.tx+r.rx,0),s.detail.usage[1].all.tx+s.detail.usage[1].all.rx);
  send('down');send('return');draw();assert.equal(ui.index,0);assert.equal(ui.count,2);
  pointer(ui,8,a.y,0,send,true);draw();assert.equal(ui.count,4);
  for(const key of ['p','d','i','e','a','x'])send(key);
  assert.ok(!ui.prompt&&!ui.routeKeys);
  send('right');draw();assert.equal(ui.days,7);
  send('t');draw();assert.equal(ui.count,7);
  send('h');draw();assert.equal(ui.expanded.size,0);
});
test('long histories fold the tail without dropping bytes or mixing inbound with local',t=>{
  const u=new Usage(directory(t),now);
  for(let n=0;n<12;n++)u.sample(now+n*300000,1000,
    Array.from({length:30},(_,i)=>({...local,app:'name'+n+'-'+i,inbound:i%2===0})));
  const stat=u.snapshots(now+3600000)[1];
  assert.ok(stat.groups.length<=256);
  for(const flag of [false,true])for(const key of ['tx','rx']){
    assert.equal(stat.groups.filter(r=>r.inbound===flag).reduce((v,r)=>v+r[key],0),stat[flag?'peer':'local'][key]);
  }
});
test('an unreadable day is preserved across another sample and the next day can flush',t=>{
  const folder=directory(t),first=new Usage(folder,now);
  writeFileSync(first.file(first.today),'{');
  const u=new Usage(folder,now);
  u.sample(now,1000,[local]);u.flush();
  assert.match(u.snapshots(now).warning,/内存/);
  assert.equal(readFileSync(u.file(u.today),'utf8'),'{');
  u.sample(now+day,1000,[local]);u.flush();
  assert.equal(new Usage(folder,now+day).snapshots(now+day)[1].all.tx,5);
});
test('summary persistence isolates I/O failure and leaves private UI data out',t=>{
  const dir=directory(t),file=join(dir,'status.json');
  const summary={at:now,detail:{token:'private'},exceptions:{},devices:[],remoteApps:[]};
  assert.equal(persistSummary(join(dir,'missing','summary.json'),summary),false);
  assert.equal(persistSummary(file,summary),true);
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),{at:now});
  assert.equal(summary.detail.token,'private');
});
test('client TCP deltas are isolated by PID, family and endpoint, never extrapolated from exit totals',()=>{
  const entry={client:'Editor',proxy:'Xray',port:8080,src:50001,pid:2020,server:55,tx:32,rx:512};
  const first=originRows({state:'ok',time:now,rows:[entry]});
  const data=originRows({state:'ok',time:now+2000,rows:[{...entry,tx:64,rx:4608},{...entry,pid:4040},{...entry,port:0}]},first);
  assert.equal(data.rows.length,2);
  assert.equal(data.rows[0].up,16);assert.equal(data.rows[0].down,2048);
  assert.equal(data.rows[1].up,0);assert.ok(data.rows[1].warming);
  const denied=originRows({state:'ok',time:now+4000,rows:[{...entry,tx:null,rx:null}]},data);
  assert.ok(denied.rows[0].unknown);
  assert.ok(originRows({state:'ok',time:now+4000,rows:[{...entry,six:true}]},first).rows[0].warming);
});
test('origin lookups stop on exit and late results cannot repopulate the UI',()=>{
  const ui=uiState(),callbacks=[];let killed=0;
  const w=originWatcher(()=>{},f=>{callbacks.push(f);return {kill(){killed++}}});
  w.update(ui,false,now);assert.equal(callbacks.length,0);
  w.update(ui,true,now);w.update(ui,true,now+50);
  assert.equal(callbacks.length,1);
  w.clear(ui);callbacks[0]({state:'ok',rows:[]});
  assert.equal(killed,1);assert.ok(!ui.origins);
  ui.frozen={};w.update(ui,true,now+30000);assert.equal(callbacks.length,1);
  ui.frozen=null;w.update(ui,true,now+30000);callbacks[1]({state:'off',rows:[]});
  assert.equal(ui.origins.state,'off');w.update(ui,true,now+31000);assert.equal(callbacks.length,2);
});
test('removing a paired wired controller also retires its transport and membership',()=>{
  const me={name:'east',id:'a'},peer={name:'west',id:'b'};
  const c={self:me,peers:[peer],wired:{peer:'west'},controller:'west'};
  const updated=removePeer(c,'west');
  assert.equal(updated.controller,'east');assert.ok(!updated.wired);assert.deepEqual(updated.peers,[]);
  assert.notEqual(enrollment(c),enrollment(updated));
  assert.equal(enrollment(c),enrollment({...c,controller:'east'}));
  assert.throws(()=>removePeer(c,'nobody'));
  for(const name of ['web','direct-learned','direct-transfer','local','best','system'])assert.equal(usableAlias(name),false);
  assert.equal(usableAlias('north'),true);
});
test('history supports sorting in both application and time views via header clicks and s key',()=>{
  const groups=[
    {source:'pc10',app:'Tool10',exit:'west2',tx:100,rx:500},
    {source:'pc2',app:'Tool2',exit:'west10',tx:400,rx:50},
    {source:'pc1',app:'-',exit:'north',tx:50,rx:300,inbound:true},
    {source:'pc2',app:'Tool2',exit:'alpha',tx:10,rx:20}
  ];
  const bins=[{tx:10,rx:20},{tx:300,rx:50},{tx:50,rx:400}];
  const stats={all:{tx:560,rx:870},local:{tx:510,rx:570},peer:{tx:50,rx:300},covered:3600000,groups,bins};
  const s={self:'north',records:{north:{tun:true}},detail:{usage:{1:stats,7:stats,30:stats}}};
  const ui=uiState();
  const send=k=>handle(ui,k.length===1?k:'',{name:k},s,()=>assert.fail());
  const draw=()=>dashboard(s,ui,132,28);
  const clickSort=col=>{
    const lines=draw();
    const h=ui.hits.find(z=>z.sort===col);
    assert.ok(h,'missing sort column '+col);
    pointer(ui,h.x,h.y,0,send);
    return {lines:draw(),y:h.y};
  };
  send('h');
  let lines=draw();
  assert.match(lines.map(l=>l.text).join('\n'),/排序  合计 降序/);
  assert.deepEqual(ui.items.map(r=>r.source),['pc10','pc2','pc1']);
  // Click Upload (12): descending then ascending
  let res=clickSort(12);
  assert.deepEqual(ui.items.map(r=>r.source),['pc2','pc10','pc1']);
  assert.ok(res.lines[res.y].text.includes('上传 v'));
  res=clickSort(12);
  assert.deepEqual(ui.items.map(r=>r.source),['pc1','pc10','pc2']);
  assert.ok(res.lines[res.y].text.includes('上传 ^'));
  // Click Download (13): descending
  res=clickSort(13);
  assert.deepEqual(ui.items.map(r=>r.source),['pc10','pc1','pc2']);
  // Click App (15): natural ascending with '-' last
  res=clickSort(15);
  assert.deepEqual(ui.items.map(r=>r.app),['Tool2','Tool10','-']);
  // Click Exit (16): expand pc2/Tool2 and confirm children also follow sort
  res=clickSort(16);
  assert.deepEqual(ui.items.map(r=>r.source),['pc2','pc1','pc10']);
  ui.historyOpen.add(ui.items[0].key);
  draw();
  assert.deepEqual(ui.items.filter(r=>r.child).map(r=>r.exit),['alpha','west10']);
  // Keyboard 's' cycles app history columns and stays independent of live sort
  send('s');draw();assert.equal(ui.historySort,11);
  // Switch to Time (trend) view: default 距今 ascending (0h, 1h, 2h)
  send('t');lines=draw();
  assert.match(lines.map(l=>l.text).join('\n'),/排序  距今 升序/);
  assert.deepEqual(ui.items.map(r=>r.key),['0h','1h','2h']);
  // Sort trend by Upload (12) descending: bin index 1 (delta 1h, tx 300) first
  res=clickSort(12);
  assert.deepEqual(ui.items.map(r=>r.key),['1h','0h','2h']);
  assert.ok(res.lines[res.y].text.includes('上传 v'));
  // Keyboard 's' cycles back to 距今 (17) ascending
  send('s');draw();
  assert.equal(ui.trendSort,17);assert.equal(ui.trendAsc,true);
  assert.deepEqual(ui.items.map(r=>r.key),['0h','1h','2h']);
  // Returning to live preserves live sort separately from history sort
  send('h');draw();assert.equal(ui.sort,0);assert.equal(ui.historySort,11);
});
