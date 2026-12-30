import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readdirSync,statSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {monitor,recorder} from '../src/runtime/diagnostics.mjs';

test('bounded rotation, no fourth generation and no fatal write errors',t=>{
  const dir=mkdtempSync(join(tmpdir(),'vr-log-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const write=recorder(dir,320);
  for(let i=0;i<40;i++)assert.ok(write('probe',{i}));
  assert.equal(readdirSync(dir).length,3);
  for(const file of readdirSync(dir))assert.ok(statSync(join(dir,file)).size<=320);
  assert.equal(write('large',{data:'x'.repeat(600)}),false);
  assert.equal(recorder(join(dir,'absent'))('oops'),false);
});
test('only summarized events, no device names, URLs, IPs or tokens',()=>{
  const events=[];
  const observe=monitor((name,fields)=>events.push({name,fields}),{self:{name:'private'},nic:'private',peers:[{name:'other'}]});
  const s={self:'private',controller:'other',mesh:{links:['other@lan'],reason:'private'},records:{private:{sample:1,via:'other',v6:'-'}},routes:[{name:'other',tests:[{label:'private',host:'192.0.2.8'}]}],token:'private'};
  observe(s,10);observe(s,12);observe(s,300020);
  s.records.private.sample++;observe(s,300022);
  assert.deepEqual(events.map(x=>x.name),['route','heartbeat','probe']);
  assert.doesNotMatch(JSON.stringify(events),/private|other|192\.0\.2/);
});
