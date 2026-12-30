import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultPaths} from '../src/routing/routes.mjs';

const row=(name,ms,ok=14)=>({name,ms,ok,all:21});
const records=new Map([['b',{tun:true,time:100,via:'a@lan',v6:'b'}]]);
const paths=(rows,family='via',now=500)=>defaultPaths(rows,'a',records,family,now).map(x=>x.name);
test('a fresh reverse route excludes both transports for that address family',()=>{
  const rows=[row('b',100),row('b@lan',120),row('local',170),row('c',150)];
  assert.deepEqual(paths(rows),['c','local']);
  assert.deepEqual(paths(rows,'v6'),['b','b@lan','c','local']);
  assert.deepEqual(paths(rows,'via',16100),['b','b@lan','c','local']);
});
test('preserve the only functional exit and reject poor coverage alternatives',()=>{
  assert.deepEqual(paths([row('b',300),row('local',10,2)]),['b']);
  assert.deepEqual(paths([row('b@lan',300)]),['b@lan']);
  assert.deepEqual(paths([]),[]);
});
test('prefer a healthy local path when both devices pick each other',()=>{
  assert.deepEqual(paths([row('local',903,15),row('b',773,12)]),['local']);
  assert.deepEqual(paths([row('local',668,8),row('b',772,13),row('c',765,14)]),['c']);
});
