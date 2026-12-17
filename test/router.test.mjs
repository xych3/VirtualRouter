import test from 'node:test';
import assert from 'node:assert/strict';
import {score,choose,config} from '../src/routes.mjs';
import {Decisions,attachSwitch} from '../src/switch.mjs';
import {layout} from '../src/screen.mjs';
import {readFileSync} from 'node:fs';

test('availability and priority do not reward failure',()=>{
 const good=score('a',[{ok:true,ms:300,weight:4},{ok:false,weight:1}]);
 const fast=score('b',[{ok:false,weight:4},{ok:true,ms:5,weight:1}]);
 assert.ok(good.score>fast.score);
 const empty=[{name:'a',score:99,ok:0}];
 assert.equal(choose(empty,{}).name,'local');
 const list=[good,fast];
 let state=choose(list,{name:'b',since:1},10,100000);
 assert.equal(state.name,'b');
 assert.equal(choose(list,state,10,190000).name,'a');
 assert.equal(choose(list,{name:'missing'}).name,'a');
});
test('per endpoint route learning, confirmation, failure and expiry',()=>{
 const d=new Decisions(),k='192.0.2.1:443',a=['north','west','local'];
 assert.equal(d.choose(k,a,0),'north');
 d.fail(k,'north',10);
 assert.equal(d.choose(k,a,11),'west');
 d.success(k,'west',20);
 assert.equal(d.choose(k,['local','north','west'],50),'west');
 assert.equal(d.choose('192.0.2.1:80',a,60),'north');
 assert.equal(d.hits,1);
 assert.equal(d.rows(100).length,1);
 assert.ok(!JSON.stringify(d.rows(100)).includes('192.0.2.'));
 assert.equal(d.choose(k,a,600021),'north');
 d.fail(k,'north',700000);
 d.fail(k,'west',700100);
 assert.equal(d.choose(k,a,700200),'local');
 assert.equal(d.choose(k,a,900000),'north');
});
test('no second relay hop, only explicit source, local authenticated probes',async t=>{
 const c={self:{ip:'100.75.0.1'},nic:'test-nic',dns:'192.0.2.1',ipv6:true};
 const peers=[{name:'west',port:22001,ip:'100.75.0.2',rx:'one',tx:'two'}];
 const p=config(c,peers,true),g=p.engine;
 const r=g.route.rules.filter(x=>x.inbound?.includes('in-west'));
 assert.equal(r[0].action,'reject');assert.equal(r[1].outbound,'local');
 assert.deepEqual(r[1].source_ip_cidr,['100.75.0.2/32']);
 assert.equal(r.at(-1).action,'reject');
 assert.equal(g.outbounds[0].bind_interface,c.nic);
 assert.equal(g.outbounds[1].bind_interface,'Tailscale');
 const sw=await attachSwitch(p,[],()=>{});t.after(()=>sw.close());
 assert.ok(g.route.rules.some(x=>x.outbound==='web'&&x.network==='tcp'&&x.ip_version===4));
 for(const i of g.inbounds.filter(x=>x.type==='socks')){
   assert.equal(i.listen,'127.0.0.1');assert.ok(i.users[0].password.length>=32);
 }
 assert.ok(g.inbounds.find(x=>x.type==='tun').route_exclude_address.includes('100.64.0.0/10'));
 assert.ok(!config(c,peers,false).engine.inbounds.some(x=>x.type==='tun'));
});
test('console fits narrow and wide layouts',()=>{
 const s={self:'test',policy:{prefer:'test',bonus:12},routes:[],records:{test:{time:10,up:0,down:0,tx:0,rx:0,reroutes:0,hits:0,switches:0}}};
 for(const cols of [42,72,120]){
   const lines=layout(s,'OK',1,2,cols,30,12);
   assert.ok(lines.every(x=>Array.from(x.text).reduce((n,ch)=>n+(ch.charCodeAt(0)>255?2:1),0)<cols));
 }
});
test('public site profile is HTTPS and unique',()=>{
 const sites=JSON.parse(readFileSync(new URL('../sites.json',import.meta.url),'utf8'));
 assert.equal(sites.length,new Set(sites.map(x=>x[0])).size);
 assert.ok(sites.every(x=>new URL(x[1]).protocol==='https:'&&x[2]>0));
});
