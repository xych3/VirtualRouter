import test from 'node:test';
import assert from 'node:assert/strict';
import {bestPhysical,changed,usable,wiredRequired} from '../src/routing/uplink.mjs';
const v4=address=>[{family:'IPv4',address}];
const n={main:v4('192.0.2.1'),backup:v4('192.0.2.2'),other:v4('192.0.2.3')};
const rows=[{name:'main',cost:50},{name:'backup',cost:25},{name:'other',cost:1}];
test('only configured physical links participate',()=>{
  assert.equal(bestPhysical(['main','backup'],rows,n),'backup');
  assert.equal(bestPhysical(['main'],rows,n),'main');
  assert.equal(bestPhysical(['main'],rows,{main:v4('169.254.1.1')}),undefined);
  assert.equal(usable('main',{}),false);
  assert.equal(bestPhysical(['main','backup'],rows,{backup:n.backup}),'backup');
});
test('require two matching route changes and cancel transient changes',()=>{
  const first=changed(null,'backup','main');
  assert.equal(first.restart,false);
  assert.equal(changed(first.pending,'backup','main').restart,true);
  assert.equal(changed(first.pending,'main','main').pending,null);
  assert.equal(changed(first.pending,undefined,'main').restart,false);
});
test('a missing physical route uses wire until a physical default returns',()=>{
  assert.equal(wiredRequired(true,undefined,undefined,42),true);
  assert.equal(wiredRequired(false,undefined,undefined,42),false);
  assert.equal(wiredRequired(true,'backup',undefined,42),false);
});
test('only fresh health for this session can request cable rescue',()=>{
  const now=Date.now(),state={owner:42,wired:true,at:new Date(now).toISOString()};
  assert.equal(wiredRequired(true,'main',state,42,now),true);
  assert.equal(wiredRequired(true,'main',state,43,now),false);
  assert.equal(wiredRequired(true,'main',state,42,now+120001),false);
  assert.equal(wiredRequired(false,'main',state,42,now),false);
  assert.equal(wiredRequired(true,'main',{...state,wired:false},42,now),false);
});
