import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createSocket} from 'node:dgram';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {config,api} from '../src/routing/routes.mjs';

const ip='127.0.0.1';
test('large UDP over a loopback-only TCP transport; actual peer ACL still denies local destinations',
 {skip:!process.env.VR_ENGINE,timeout:14000},async t=>{
  const udp=async()=>{
    const s=createSocket('udp4');s.bind(0,ip);await once(s,'listening');t.after(()=>{try{s.close()}catch{}});return s;
  };
  const echo=await udp(),client=await udp();
  let requests=0;
  echo.on('message',(msg,src)=>{requests++;echo.send(msg,src.port,src.address)});
  const reserve=createServer();reserve.listen(0,ip);await once(reserve,'listening');
  const port=reserve.address().port;await new Promise(r=>reserve.close(r));
  const secret=randomBytes(16).toString('base64');
  const peer={name:'east',ip,port,tx:secret,rx:secret};
  const plan=config({nic:'fixture',dns:ip,publicDnsViaExit:true,tunnelUdpOverTcp:true,self:{ip}},[peer]);
  const {engine}=plan;
  const local=engine.outbounds.find(x=>x.tag==='local');
  const outbound=engine.outbounds.find(x=>x.tag==='east');
  assert.equal(outbound.udp_over_tcp.version,2);
  assert.deepEqual(engine.dns.rules.at(-1).query_type,['A','AAAA']);
  assert.ok(engine.dns.rules[0].domain_suffix.includes('.lan'));
  const server=engine.inbounds.find(x=>x.tag==='in-east');
  server.network='tcp';
  delete outbound.bind_interface;delete local.bind_interface;
  const free=await udp(),entry=free.address().port;
  await new Promise(r=>free.close(r));
  const forward={type:'direct',tag:'fixture',listen:ip,listen_port:entry,network:'udp',
    override_address:ip,override_port:echo.address().port};
  engine.inbounds=[server,forward];engine.outbounds=[outbound,local];
  delete engine.dns;
  const rules=engine.route.rules.filter(r=>r.inbound.includes(server.tag));
  const payload=randomBytes(1252);
  for(const deny of [false,true]){
    engine.route={rules:[{inbound:['fixture'],action:'route',outbound:'east'},...(deny?rules:[])],final:'local'};
    const p=spawn(process.env.VR_ENGINE,['run','-c','stdin'],{windowsHide:true,stdio:['pipe','ignore','pipe']});
    p.stdin.on('error',()=>{});p.stdin.end(JSON.stringify(engine));
    let err='';p.stderr.on('data',b=>{err+=b.toString().slice(-320)});
    try{
      let ready=false;
      for(let i=0;i<35&&p.exitCode===null;i++){
        try{await api(plan,'/version');ready=true;break}catch{await delay(60)}
      }
      assert.ok(ready,err.slice(-360));
      const before=requests;
      if(deny){client.send(payload,entry,ip);await delay(700);assert.equal(requests,before)}
      else{
        const reply=once(client,'message',{signal:AbortSignal.timeout(3000)});
        client.send(payload,entry,ip);assert.deepEqual((await reply)[0],payload);
      }
    }finally{
      if(p.exitCode===null){const done=once(p,'exit');p.kill();await done}
    }
  }
});
