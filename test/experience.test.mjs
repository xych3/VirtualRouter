import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes} from 'node:crypto';
import {createServer,connect} from 'node:net';
import {once} from 'node:events';
import {RouteHistory,fields,endpoint} from '../src/routing/experience.mjs';
import {attachSwitch,publicTarget} from '../src/routing/switch.mjs';
import {dialPlan} from '../src/routing/pool.mjs';
import {normalize,change} from '../src/runtime/settings.mjs';
import {observations} from '../src/traffic/names.mjs';
import {meter} from '../src/traffic/traffic.mjs';
import {dashboard,uiState} from '../src/ui/ui.mjs';

const key='11.0.0.1:443',net='profile',paths=['local','east','west'],fixed={mode:'fixed'};
test('failed primary is isolated by network, address and port; successful alternative wins during cooldown',()=>{
  const h=new RouteHistory(),t=1000000;
  h.record(net,key,'local',null,t);
  h.record(net,key,'west',150,t+1);
  assert.equal(h.rank(net,key,paths,fixed,t+2)[0],'west');
  assert.equal(h.rank('other',key,paths,fixed,t+3)[0],'local');
  assert.equal(h.rank(net,'11.0.0.1:80',paths,fixed,t+3)[0],'local');
  assert.equal(h.rank(net,key,['local','east'],fixed,t+3)[0],'east');
  assert.equal(h.rank(net,key,['local'],fixed,t+3)[0],'local');
  assert.equal(h.rank(net,key,paths,fixed,t+180001)[0],'local');
  h.record(net,key,'local',null,t+180002);
  h.record(net,key,'local',null,t+180003);
  assert.equal(h.rows(net,t+180004)[0].ttl,900);
  h.record(net,key,'local',350,t+180005);
  assert.equal(h.rank(net,key,paths,fixed,t+180006)[0],'local');
  assert.equal(h.rows(net,t+180006)[0].ttl,0);
});
test('automatic selection weighs fresh endpoint latency, keeps global admission and ignores stale evidence',()=>{
  const h=new RouteHistory(),ctx={costs:new Map([['local',120],['east',135],['west',700]]),normal:paths.slice(0,2)};
  for(let i=0;i<5;i++){
    h.record(net,key,'local',1800,i);
    h.record(net,key,'east',130,i);
    h.record(net,key,'west',10,i);
  }
  assert.equal(h.rank(net,key,paths,ctx,10)[0],'east');
  assert.equal(h.rank(net,key,paths,fixed,10)[0],'local');
  assert.equal(h.rank(net,key,paths,{mode:'whole'},10)[0],'local');
  assert.equal(h.rank(net,key,paths,ctx,7*86400000)[0],'local');
  assert.equal(h.rows(net,15*86400000).length,0);
});
test('restart restores encrypted target memory; clear removes all scopes; damaged history is never loaded',t=>{
  const folder=mkdtempSync(join(tmpdir(),'vr-history-'));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const opts={folder,secret:randomBytes(32)},a=new RouteHistory(opts);
  a.record(net,key,'local',null);a.record(net,key,'west',110);
  a.record('other',key,'east',400);a.close();
  const file=join(folder,'route-history.bin'),bytes=readFileSync(file);
  assert.ok(!bytes.includes(key)&&!bytes.includes(net));
  const b=new RouteHistory(opts);
  assert.equal(b.rank(net,key,paths,fixed)[0],'west');
  assert.equal(b.rows(net,Date.now(),true)[0].endpoint,key);
  assert.doesNotMatch(JSON.stringify(b.rows(net)),/11\.0\.0|endpoint|address|profile|paths/);
  b.clear();b.close();
  const c=new RouteHistory(opts);assert.equal(c.records.size,0);c.close();
  bytes[bytes.length-1]^=1;writeFileSync(file,bytes);
  const d=new RouteHistory(opts);assert.ok(!d.file&&!d.records.size);d.close();
  assert.deepEqual(readFileSync(file),bytes);
});
test('route history and path cardinality remain bounded across a burst',()=>{
  const h=new RouteHistory();
  for(let i=1;i<1100;i++)h.record(net,'11.0.0.1:'+i,'east',1);
  for(let i=0;i<18;i++)h.record(net,key,'exit'+i,1);
  assert.equal(h.records.size,1024);assert.equal(h.rows(net,Date.now(),true,1)[0].paths.length,12);
});
test('fallback respects paused, unavailable, strict, local-only and unconfirmed IPv6 exits',()=>{
  const set={single:true,primary:{name:'local'},pool:[{name:'local',weight:1}],all:paths.map(name=>({name}))};
  const get=(fail,on=true)=>dialPlan(set,key,p=>p!=='east',null,false,{...fixed,fail},on);
  assert.deepEqual(get('auto'),['local','west']);
  for(const mode of ['local','block'])assert.deepEqual(get(mode),['local']);
  assert.deepEqual(get('auto',false),['local']);
  assert.deepEqual(dialPlan({...set,blocked:true},key,()=>true,null,false,{...fixed,fail:'auto'},true),[]);
  assert.deepEqual(dialPlan({...set,all:[]},'[2606::1]:443',()=>true,null,false,{...fixed,fail:'auto'},true),[]);
  const settings=change(normalize({origins:true,adaptive:false}),'displayDefaults');
  assert.equal(settings.origins,true);assert.equal(settings.adaptive,false);
});
test('IPv6 lookup, route details, telemetry and local TLS hints share one unambiguous key',()=>{
  const ip='2606::1',k=endpoint(ip,8443);
  assert.deepEqual(fields(k),{endpoint:'[2606::1]:8443',address:ip,port:8443});
  const conn={id:'a',chains:['web'],metadata:{destinationIP:ip,destinationPort:8443,type:'tun/system',network:'tcp',host:'service.example'}};
  const sample=meter('host',s=>s===k?'west':null)([conn],1000);
  assert.equal(sample.detail.raw[0].exit,'west');
  const lookup=observations()([conn],1000);
  assert.deepEqual(lookup(k),['service.example']);
  const h=new RouteHistory();h.record(net,k,'west',93);
  sample.detail.routes=h.rows(net,Date.now(),true).map(r=>({...r,names:lookup(r.endpoint)}));
  const u=uiState();u.page=3;
  const output=dashboard({self:'host',records:{host:{}},detail:sample.detail},u,140,26).map(x=>x.text).join(' ');
  for(const s of ['service.example','[2606::1]:8443','west','1/0','93'])assert.ok(output.includes(s),s);
});
test('loopback switch rejects private, mapped, management and special-use targets',()=>{
  for(const ip of ['10.0.0.5','100.88.0.1','169.254.1.1','127.0.0.1','::1','::ffff:7f00:1','fc00::1','fe80::1','2001:db8::1','2002::1'])
    assert.equal(publicTarget(ip,443),false);
  assert.equal(publicTarget('2606::1',0),false);
  assert.ok(publicTarget('2606::1',443)&&publicTarget('11.0.0.1',8443));
});

// All sockets below are loopback-only. The target exists only in SOCKS headers.
test('two failed CONNECTs, third exit success, retained affinity, IPv6 and no payload replay',{timeout:15000},async t=>{
  const calls=[],payloads=[];
  async function fake(name){
    const server=createServer(socket=>{
      socket.on('error',()=>{});
      socket.once('data',()=>{
        socket.write(Buffer.from([5,2]));
        socket.once('data',()=>{
          socket.write(Buffer.from([1,0]));
          socket.once('data',req=>{
            const port=req.readUInt16BE(req.length-2);calls.push([name,port,req[3]]);
            if(name!=='west'&&port===8443)return socket.end(Buffer.from([5,5,0,1]));
            socket.write(Buffer.from([5,0,0,1,0,0,0,0,0,0]));
            socket.once('data',chunk=>{
              payloads.push([name,chunk.toString()]);
              if(port===443)socket.destroy();
              else if(port===8444)setTimeout(()=>socket.end('response'),5400);
              else socket.end('response');
            });
          });
        });
      });
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
    return {name,port:server.address().port,password:'fixture'};
  }
  const plan={probes:await Promise.all(paths.map(fake)),engine:{route:{rules:[{outbound:'best6'}]},outbounds:[]}};
  const history=new RouteHistory();
  const failures=[];
  const active=await attachSwitch(plan,[],msg=>failures.push(msg),undefined,undefined,true,undefined,{history,allTcp:true,scope:net,context:()=>fixed});
  t.after(()=>active.close());
  active.pool(()=>paths,()=>({adaptive:true}));
  const {rules}=plan.engine.route;
  assert.equal(rules[0].ip_version,6);
  assert.ok(rules.filter(x=>x.outbound==='web').every(r=>r.inbound.join()==='system'&&r.network==='tcp'));
  async function attempt(port,six=false){
    const {server_port,username,password}=plan.engine.outbounds[0];
    const s=connect(server_port,'127.0.0.1');
    const reply=async bytes=>{const p=once(s,'data');s.write(Buffer.from(bytes));return (await p)[0]};
    try{
      await reply([5,1,2]);
      await reply([1,username.length,...Buffer.from(username),password.length,...Buffer.from(password)]);
      const body=six?[4,38,6,...Array(13).fill(0),1]:[1,11,0,0,1];
      assert.equal((await reply([5,1,0,...body,port>>8,port&255]))[1],0);
      if(port===443){const done=once(s,'close');s.write('once');await done}
      else assert.equal(String(await reply('test')),'response');
    }finally{s.destroy()}
  }
  await attempt(8443);await attempt(8443);await attempt(8443,true);
  assert.deepEqual(calls.map(x=>x[0]),['local','east','west','west','local','east','west']);
  assert.equal(active.privateRows()[0].endpoint,'[2606::1]:8443');
  assert.equal(active.stats().hits,1);
  await attempt(443);
  assert.equal(payloads.length,4);assert.deepEqual(payloads.at(-1),['local','once']);
  assert.equal(calls.length,8);
  active.reset();assert.equal(active.privateRows().length,3);
  active.clear();assert.equal(active.privateRows().length,0);
  await attempt(8444);
  assert.ok(failures.some(x=>x.startsWith('TCP 8444 ')));
  const late=active.privateRows()[0];
  assert.deepEqual([late.ok,late.fail,late.ttl],[1,0,0]);
  assert.ok(late.ms>=5000);
  assert.equal(payloads.length,5,'slow replies must not trigger replay');
});
