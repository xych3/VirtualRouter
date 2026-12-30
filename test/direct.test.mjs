import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {connect,createServer} from 'node:net';
import {parseDirect,directPlan} from '../src/routing/direct.mjs';
import {config} from '../src/routing/routes.mjs';
import {attachSwitch,transferOrder} from '../src/routing/switch.mjs';

test('native routes include only connected physical networks and reachable targets',async()=>{
  const c={nic:'wifi',self:{ip:'100.75.0.1'}};
  const interfaces={wifi:[{family:'IPv4',address:'11.2.3.9',cidr:'11.2.3.9/22'}],
    other:[{family:'IPv4',address:'12.2.3.4',cidr:'12.2.3.4/16'}]};
  const policy=parseDirect({networks:['203.0.113.0/24'],servers:[{ip:'11.0.0.1',port:22},{ip:'12.0.0.1',port:22}]});
  c.direct=await directPlan(c,policy,interfaces,async s=>s.ip==='11.0.0.1');
  assert.deepEqual(c.direct.exclude,['203.0.113.0/24','11.2.0.0/22','11.0.0.1/32']);
  const tun=config(c,[],true).engine.inbounds.find(x=>x.type==='tun');
  for(const p of c.direct.exclude)assert.ok(tun.route_exclude_address.includes(p));
  const lan=await directPlan({...c,relayOnly:true},policy,interfaces,()=>assert.fail('unexpected dial'));
  assert.deepEqual(lan.exclude,[]);
  assert.deepEqual(transferOrder(['west@lan'],true),['west@lan']);
});
test('direct policy rejects unbounded or ambiguous prefixes and invalid ports',()=>{
  for(const config of [{networks:['0.0.0.0/0']},{networks:['11.0.0.9/24']},{ports:[0]},{port:22},
    {servers:[{ip:'127.0.0.1',port:22}]}])assert.throws(()=>parseDirect(config));
  assert.deepEqual(parseDirect().ports,[22,873]);
  assert.deepEqual(transferOrder(['west','local'],true),['local','west']);
  assert.deepEqual(transferOrder(['west','local'],false),['west','local']);
});

// Both SOCKS peers are loopback fixtures. No remote TCP connection is opened.
test('file transfer prefers local and retries only failed CONNECT, web keeps default', {timeout:6000},async t=>{
  const calls=[];
  async function fake(name){
    const server=createServer(socket=>{
      socket.on('error',()=>{});
      socket.once('data',()=>{
        socket.write(Buffer.from([5,2]));
        socket.once('data',()=>{
          socket.write(Buffer.from([1,0]));
          socket.once('data',req=>{
            const port=req.readUInt16BE(8);
            calls.push([name,port]);
            if(name==='local'&&port===873)return socket.end(Buffer.from([5,5,0,1]));
            socket.write(Buffer.from([5,0,0,1,0,0,0,0,0,0]));
            socket.pipe(socket);
          });
        });
      });
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>server.close());
    return {name,port:server.address().port,password:'fake'};
  }
  const plan={probes:[await fake('local'),await fake('west')],engine:{route:{rules:[]},outbounds:[]}};
  let learned=false;
  const memory={epoch:1,hits:0,path:'test-only.json',has:()=>learned,stats:()=>({}),
    response:()=>{learned=true},fail:()=>{learned=false}};
  const active=await attachSwitch(plan,[],()=>{},undefined,parseDirect(),true,memory);
  t.after(()=>active.close());
  active.rank(['west','local']);
  for(const [port,index] of [[22,0],[873,0],[443,0],[873,0],[2022,1],[8443,2]]){
    const {server_port,username,password}=plan.engine.outbounds[index];
    const sock=connect(server_port,'127.0.0.1');
    const reply=async bytes=>{
      const ready=once(sock,'data');
      sock.write(Buffer.from(bytes));
      return (await ready)[0];
    };
    try{
      await reply([5,1,2]);
      await reply([1,username.length,...Buffer.from(username),password.length,...Buffer.from(password)]);
      assert.equal((await reply([5,1,0,1,11,0,0,1,port>>8,port&255]))[1],0);
      assert.equal((await reply('payload')).toString(),'payload');
    }finally{sock.destroy()}
  }
  assert.deepEqual(calls,[['local',22],['local',873],['west',873],['west',443],['west',873],['local',2022],['local',8443]]);
  assert.equal(memory.hits,1);
  assert.equal(active.stats().hits,1);
});
