import test from 'node:test';
import assert from 'node:assert/strict';
import {dashboard,uiState,pointer,handle,cellSize} from '../src/ui/ui.mjs';
import {frame} from '../src/ui/screen.mjs';
import {originRows} from '../src/traffic/origins.mjs';
import {recommend,configure} from '../src/routing/discovery.mjs';
import {normalize} from '../src/runtime/settings.mjs';
import {options} from '../src/ui/options.mjs';
function sample(){
  const g={key:'a',source:'east',app:'xray',exit:'east',count:1,tcp:1,udp:0,up:3000,down:2000,tx:300,rx:400};
  const s={self:'east',records:{east:{tun:true}},pool:{origins:true},
    traffic:{all:{up:9000,down:6000,count:3}},detail:{groups:[g,{...g,key:'b',exit:'west'},{...g,key:'c',app:'Browser',up:1000,down:1000}],
    raw:[{...g,id:'z',net:'tcp',endpoint:'test:443',age:2}]}};
  const u=uiState();
  u.origins=originRows({state:'ok',time:2000,rows:Array.from({length:50},(_,i)=>({
    proxy:'xray',client:'Editor',pid:55,server:99,port:8888,src:50000+i,tx:34,rx:121
  }))});
  const send=k=>handle(u,k.length===1?k:'',{name:k},s,()=>assert.fail());
  const draw=(w=132,h=22)=>dashboard(s,u,w,h);
  draw();return {u,send,draw,s};
}
test('inline proxy process and leaf paths stay clickable at the top after scrolling',()=>{
  const {u,send,draw,s}=sample();
  assert.equal(u.items.length,2);assert.equal(u.items[0].up,6000);
  assert.deepEqual(u.items[0].exits,['east','west']);
  send('return');draw();send('down');draw();assert.equal(u.selected.app,'Editor');
  send('return');draw();for(let i=0;i<30;i++)send('down');
  draw();const hits=u.hits.filter(h=>h.item);
  assert.equal(hits[0].item.app,'xray');assert.equal(hits[1].item.app,'Editor');
  assert.ok(hits.some(h=>h.item===u.selected));assert.equal(s.traffic.all.count,3);
  assert.equal(u.items.filter(r=>r.originApp).length,1);
  pointer(u,1,hits[1].y,0,send);draw();assert.equal(u.selected.app,'Editor');
  assert.equal(u.items.filter(r=>r.originFlow).length,0);
  send('left');draw();assert.equal(u.items.length,2);
  assert.ok(!u.hits.some(h=>h.key==='origin'));
  s.pool.origins=false;draw();assert.equal(u.items.length,2);
});
test('multiple PIDs share an application, never mixed with upstream sockets',()=>{
  const {s,u,send,draw}=sample();
  const old=u.origins.rows[0];
  u.origins.rows.push({...old,pid:89,app:'EDITOR',flows:[{...old.flows[0],pid:89,id:'distinct'}]});
  send('return');draw();
  assert.equal(u.items.length,3);assert.equal(u.items[1].count,51);
  assert.deepEqual(u.items[1].pids,[55,89]);assert.ok(u.items[1].originApp);
  assert.equal(u.items.find(r=>r.id==='z'),undefined);
  assert.ok(u.hits.find(h=>h.item?.proxyRoot).cells.some(c=>c.bold));
  s.pool.origins=false;
  assert.match(draw().map(l=>l.text).join(' '),/按 O 启用/);
  assert.equal(u.items.length,2);
});
test('proxy is blue, each path letter has its own ink and terminal columns do not move',()=>{
  const {s,u,send,draw}=sample();send('return');
  s.detail.groups.push({...s.detail.groups[2],exit:'west'});
  for(const w of [84,85,88,119,130,165]){
    const lines=draw(w,30);
    const [root,client]=u.hits.filter(h=>h.item);
    const cells=h=>h.cells.filter(c=>c.kind==='path');
    assert.ok(client.cells.every(c=>c.fg==='#72bdff'));
    assert.equal(root.cells.find(c=>c.sort===7).x,client.cells.find(c=>c.sort===7).x);
    if(w<85){assert.equal(cells(root).length,0);continue}
    const normal=u.hits.find(h=>h.item?.app==='Browser');
    const [r,comma,d]=cells(normal);
    assert.deepEqual([r.text,comma.text,d.text],['R',',','D']);
    assert.deepEqual([r.fg,comma.fg,d.fg],['#c7afff','#a2b4cf','#edf4ff']);
    assert.equal(d.x,r.x+2);
    assert.equal(cells(client)[0].text.trim(),'PROXY');
    assert.match(lines[normal.y].text,/R,D +east/);
    assert.match(lines[root.y].text,/PROXY +east/);
    const cache={};
    const ansi=frame(lines,w+1,31,'demo',cache);
    assert.ok(ansi.includes('\x1b[38;2;199;175;255mR\x1b[38;2;162;180;207m,\x1b[38;2;237;244;255mD'));
    assert.ok(ansi.includes('\x1b[38;2;114;189;255m'));
    assert.equal(frame(draw(w,30),w+1,31,'demo',cache),'');
  }
});
test('proxy identities stay blue as upstreams appear, move, overlap or disappear',()=>{
  const {s,u,send,draw}=sample();
  const raw=[0,1].map(i=>({...s.detail.raw[0],id:String(i),address:'192.0.2.'+(i+1),exit:i?'west':'east',srcPort:49000+i,port:443}));
  s.detail.raw=raw;
  u.origins.sockets=raw.map(r=>({server:99,remote:r.address,src:r.srcPort,port:r.port}));
  const flows=u.origins.rows[0].flows;
  for(let i=0;i<2;i++)flows[i].remote=raw[i].address;
  for(const flow of flows){flow.warming=false;flow.up=100}
  u.origins.rows.push({...u.origins.rows[0],app:'Viewer',key:'new',flows:[{...flows[2],app:'Viewer',up:2000}]});
  s.pool.barFloor=0;
  send('return');draw();
  const check=(exits)=>{
    draw(154,30);
    const cells=u.hits.find(h=>h.item?.app==='Editor').cells;
    assert.equal(cells.find(c=>c.kind==='path').text.trim(),'PROXY');
    assert.ok(cells.filter(c=>c.kind!=='exit').every(c=>c.fg==='#72bdff'));
    assert.deepEqual(cells.filter(c=>c.kind==='exit').map(c=>[c.text,c.fg]),exits);
  };
  const proxy=['xray','#72bdff'],arrow=['→','#72bdff'],direct=['east','#edf4ff'],relay=['west','#c7afff'];
  check([proxy,arrow,direct,['/','#a2b4cf'],relay]);
  u.origins.sockets.shift();check([proxy,arrow,relay]);
  u.origins.sockets=[];check([proxy]);
  assert.ok(u.hits.find(h=>h.item?.app==='Viewer').cells.some(c=>c.bg==='#76b7b3'));
});
test('favorites survive sort changes and stay within the parent',()=>{
  const {u,send,draw}=sample();
  send('end');send('f');draw();assert.equal(u.items[0].app,'Browser');
  send('s');draw();assert.equal(u.items[0].app,'Browser');
  send('f');draw();assert.equal(u.items[0].app,'xray');
  send('home');send('return');draw();send('down');send('return');draw();
  send('down');send('down');send('f');draw();assert.equal(u.items[2].srcPort,50001);
  assert.equal(u.items[1].app,'Editor');
});
test('rate, share and total columns align on parents and nested connections',()=>{
  const {u,send,draw}=sample();send('return');draw();send('down');send('return');
  for(const w of [67,88,103,119,120,150,180]){
    const lines=draw(w,30);
    const header=lines.find(l=>l.text.includes('上传/s')).text;
    if(w>=119)assert.match(header,/上传\/s.*下载\/s.*占比.*已上传.*已下载/);
    for(const row of u.hits.filter(h=>h.item)){
      let end=0;
      for(const cell of row.cells){
        assert.ok(cell.x>=end);end=cell.x+[...cell.text].reduce((n,c)=>n+cellSize(c),0);
        assert.ok(end<=w);
      }
    }
  }
});
const link=(name,cost,network,ms=50)=>({name,id:name+'-guid',cost,network,saved:network,times:Array(15).fill(ms)});
test('adapter selection favors independent networks and protects profiles and policy',()=>{
  const a=link('A',5,'main'),b=link('B',20,'main'),c=link('C',30,'spare',100);
  const plan=recommend([c,a,b]);
  assert.equal(plan.pair[1].id,c.id);
  const old={nic:'A',fallbackNics:['removed'],rescueProfile:'keep',peers:[1]};
  const result=configure(old,plan);
  assert.deepEqual(result.fallbackNics,['C']);assert.equal(result.backupProfile,'spare');
  assert.equal(result.rescueProfile,'keep');assert.deepEqual(old.fallbackNics,['removed']);
  assert.ok(!JSON.stringify(plan.summary).includes('guid'));
  assert.ok(!normalize().origins);
  assert.ok(options({linkPlan:{canApply:true,text:'A B'}}).find(r=>r.key==='applyLinks').confirm);
});
test('no change for equal metrics, single card, stale plans or failed control path',()=>{
  const a=link('A',5,'main'),b=link('B',10,'backup');
  for(const r of [[a],[a,{...b,cost:5}],[a,{...b,times:b.times.map((v,i)=>i%5?v:-1)}]])
    assert.throws(()=>configure({},recommend(r)));
  assert.throws(()=>configure({},{...recommend([a,b]),at:1}));
});

test('proxy stays above busier apps, a single egress hint disappears on ambiguity or truncation',()=>{
  const {s,u,send,draw}=sample();s.detail.groups[2].up=600000;
  const extra=s.detail.groups.splice(1,1)[0];
  const initial=draw(146,32);
  assert.equal(u.items[0].app,'xray');
  assert.match(initial.at(-1).text,/P 路径设置/);
  send('return');
  const label=()=>{draw(146,32);return u.hits.find(h=>h.item?.app==='Editor').cells.filter(c=>c.kind==='exit').map(c=>c.text).join('')};
  assert.equal(label(),'xray→east*');
  u.origins.capped=true;assert.equal(label(),'xray');
  u.origins.capped=false;s.detail.groups.push(extra);assert.equal(label(),'xray');
});
test('share bars split upload/download and keep the same denominator on proxy children',()=>{
  const {u,s,send,draw}=sample();s.pool.barFloor=0;
  s.traffic.all={up:8000,down:8000,count:3};
  for(const flow of u.origins.rows[0].flows){flow.warming=false;flow.up=40;flow.down=120}
  send('return');draw(150,31);
  const cells=u.hits.find(h=>h.item?.app==='Editor').cells;
  assert.ok(cells.some(c=>c.text.trim()==='50%'));
  const bars=cells.filter(c=>['sent','received'].includes(c.kind));
  assert.deepEqual(bars.map(c=>[c.bg,c.text.length]),[['#76b7b3',2],['#3b6b93',6]]);
  assert.equal(bars[1].fg,'#0a1321');
  assert.equal(bars[1].text,'▏     ');
  assert.equal(bars[1].x,bars[0].x+2);
});

test('one-eighth separator preserves width even at two cells and never splits one direction',()=>{
  const {s,u,draw}=sample();s.pool.barFloor=0;s.traffic.all={up:800,down:800};
  const row=s.detail.groups[2];
  for(const [up,down,n,parts] of [[0,0,0,[]],[50,50,1,['sent']],[100,100,2,['sent','received']],
    [150,150,3,['sent','received']],[0,800,8,['received']],[800,0,8,['sent']],[800,800,16,['sent','received']]]){
    Object.assign(row,{up,down});
    const lines=draw(150,31);
    const cells=u.hits.find(h=>h.item?.app==='Browser').cells;
    const spans=cells.filter(c=>['sent','received','separator'].includes(c.kind));
    assert.deepEqual(spans.map(c=>c.kind),parts);
    assert.equal(spans.map(c=>c.text).join('').includes('▏'),parts.length===2);
    assert.equal(spans.reduce((k,c)=>k+c.text.length,0),n);
    const labels=lines.find(l=>l.text.includes('峰值')).spans;
    assert.ok(labels.some(c=>c.fg==='#a3d3cc')&&labels.some(c=>c.fg==='#b0ceeb'));
  }
});
