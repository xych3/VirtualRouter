import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Learning} from '../src/routing/learning.mjs';
import {parseDirect,directPlan} from '../src/routing/direct.mjs';

const folder=t=>{
  const dir=mkdtempSync(join(tmpdir(),'vr-history-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
};
const ip='11.1.2.3';
const rules=learner=>JSON.parse(readFileSync(learner.path,'utf8')).rules;

test('learn an exact destination after two separate fast replies, revoke on failure',t=>{
  const a=new Learning(folder(t),'a'),start=Date.now()-10000,epoch=a.epoch;
  for(const host of ['192.168.0.3','127.0.0.1','100.64.0.2','bad'])a.response(host,1,epoch,start);
  a.response(ip,200,epoch,start);
  assert.equal(a.rows.size,0);
  a.response(ip,20,epoch,start);
  a.response(ip,20,epoch,start+1);
  assert.equal(a.stats().pending,1);
  assert.deepEqual(rules(a),[]);
  a.response(ip,30,epoch,start+3000);
  assert.deepEqual(rules(a),[{ip_cidr:[ip+'/32']}]);
  assert.ok(!a.has('11.1.2.4'));
  a.fail(ip,epoch);
  assert.deepEqual(rules(a),[]);
  assert.ok(!a.has(ip));
});

test('network-scoped restart persistence, expiry and stale callbacks',t=>{
  const d=folder(t),a=new Learning(d,'a'),start=Date.now()-8000;
  a.response(ip,5,a.epoch,start);
  a.response(ip,8,a.epoch,start+3000);
  const b=new Learning(d,'a');
  assert.ok(b.has(ip));
  const old=b.epoch;
  b.reset('b');
  b.response(ip,5,old,start);
  assert.equal(b.rows.size,0);
  assert.deepEqual(rules(b),[]);
  a.stats(Date.now()+86400000);
  assert.deepEqual(rules(a),[]);
});
test('candidate cannot promote from old evidence and learning can be disabled',async t=>{
  const a=new Learning(folder(t),'a');
  a.response(ip,2,a.epoch,0);
  a.response(ip,2,a.epoch,1800001);
  assert.equal(a.stats(1800001).hosts,0);
  assert.equal(parseDirect().learn,true);
  assert.equal(parseDirect({learn:false}).learn,false);
  assert.ok(!(await directPlan({relayOnly:true},parseDirect())).learn);
});
