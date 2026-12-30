import {test} from 'node:test';
import assert from 'node:assert/strict';
import {handle,pointer,uiState,cellSize} from '../src/ui/ui.mjs';
import {panelLayout,frame} from '../src/ui/screen.mjs';
import {decode} from '../src/ui/input.mjs';
const now=Date.now();
const sample=()=>{
  const ui=uiState();
  const groups=Array.from({length:40},(_,i)=>({key:String(i),app:'程序'+i,source:'host',exit:'exit',tcp:1,udp:0,count:1,up:80-i,down:0,rx:0,tx:10}));
  const status={records:{host:{tun:true}},self:'host',pool:{mode:'auto',v4:['local']},detail:{raw:[],groups},
    traffic:{history:[{at:now-2500,up:50,down:200},{at:now,up:100,down:500}],all:{up:2100,down:2048,count:40}}};
  return {phase:'live',mode:'TUN',ui,warning:'网络提示',snapshot:{status,time:now}};
};
test('native key and mouse messages deliver only typed and viewport-local events',()=>{
  let events=[];
  const parse=s=>decode(s,(k,e)=>events.push(e.name),(...a)=>events.push(a),(...a)=>events.push(a.length?['resize',...a]:'resize'));
  ['K 13 13 0','K 38 0 0','M 3 4 1','B 5 6 0','M -1 2 0','M bad line','R','R 140 42'].forEach(parse);
  assert.deepEqual(events,['return','up',[3,4,1],[5,6,0,true],'resize',['resize',140,42]]);
});
test('native hover-free navigation, sort, scrolling, drill-down and confirmed setting changes',()=>{
  const state=sample(),u=state.ui,actions=[];
  const draw=()=>panelLayout(state,120,30,now);
  const send=k=>handle(u,k.length===1?k:'',{name:k},state.snapshot.status,a=>actions.push(a));
  function click(test){
    draw();
    const hit=u.hits.find(test);
    assert.ok(hit);
    pointer(u,hit.x,hit.y,0,send);
  }
  click(x=>x.sort===1);assert.equal(u.sort,1);
  pointer(u,4,12,1,send);assert.equal(u.index,1);
  draw();const row=u.hits.find(x=>x.index===2);
  pointer(u,10,row.y,0,send);assert.equal(u.page,0);assert.equal(u.index,2);assert.equal(u.expanded.size,0);
  click(x=>x.index===2);assert.equal(u.page,0);assert.ok(u.expanded.has(u.selected.key));
  click(x=>x.index===2);assert.equal(u.expanded.size,0);
  click(x=>x.key==='escape');assert.equal(u.page,0);
  click(x=>x.key==='5');click(x=>x.index===0);assert.equal(actions.length,0);
  click(x=>x.index===1);assert.ok(!u.prompt);click(x=>x.key==='escape');assert.equal(actions.length,0);
  click(x=>x.index===0);click(x=>x.index===1);assert.ok(!u.prompt);send('return');draw();
  assert.ok(u.prompt);assert.ok(!u.hits.some(h=>h.key==='y'));send('y');assert.equal(actions[0].action,'policy');
  assert.equal(actions[0].id.mode,'whole');
});
test('cell spans are non-overlapping, bounded, no dotted fillers and no stray hit areas',()=>{
  const state=sample();
  for(const w of [42,64,80,89,96,118,120,121,170])for(const h of [15,25,30,45]){
    for(let page=0;page<6;page++){
      state.ui.page=page%5;state.ui.history=page===5;
      const {lines,title}=panelLayout(state,w,h,now);
      for(const row of lines){
        let end=0;
        for(const span of row.spans||[]){
          assert.ok(span.x>=end,'overlapping columns '+[w,h,page,span.x,end]);
          end=span.x+[...span.text].reduce((n,c)=>n+cellSize(c),0);
          assert.ok(end<w,'overflow '+[w,h,page,end]);
        }
      }
      assert.doesNotMatch(frame(lines,w,h,title),/[·▁▂▃▄▅▆▇█]/);
      assert.ok(state.ui.hits.every(z=>z.end<w&&z.y<h-1));
      const last=state.ui.hits.find(z=>z.key==='space');
      if(last)assert.equal(last.y,lines.length-1);
    }
  }
});

test('double-click opens a group, path colors match traffic, keyboard changes routing',()=>{
  const state=sample(),u=state.ui,actions=[],s=state.snapshot.status;
  s.detail.groups=s.detail.groups.slice(0,3);
  Object.assign(s.detail.groups[0],{exit:'host',exe:'App.exe'});
  Object.assign(s.detail.groups[2],{source:'peer',inbound:true,exit:'host'});
  const send=k=>handle(u,k.length===1?k:'',{name:k},s,e=>actions.push(e));
  const draw=()=>panelLayout(state,130,30,now);
  draw();
  for(const [i,fg] of ['#edf4ff','#c7afff','#79eac0'].entries()){
    const hit=u.hits.find(x=>x.index===i);
    assert.ok(hit.cells.every(c=>c.fg===fg));
  }
  const row=u.hits.find(x=>x.index===0);
  pointer(u,21,row.y,0,send,false,100);draw();
  pointer(u,21,row.y,0,send,true,150);draw();
  assert.ok(u.expanded.has(u.selected.key));assert.ok(!u.prompt);
  send('p');draw();send('4');draw();assert.equal(u.menu.key,'ip4');
  send('down');send('return');draw();assert.ok(u.prompt);assert.equal(actions.length,0);
  send('y');assert.equal(actions[0].id.mode,'whole');
});
