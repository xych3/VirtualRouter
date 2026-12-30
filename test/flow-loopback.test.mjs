import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {randomBytes,randomInt} from 'node:crypto';
import {createSocket} from 'node:dgram';
import {setTimeout as delay} from 'node:timers/promises';
import {flowWatch} from '../src/traffic/flows.mjs';
import {api,closePeerFlow} from '../src/routing/routes.mjs';

// Opt in with the path to a trusted local binary. No production control port, TUN or peers.
test('loopback UDP relay resumes after cleanup of just the idle receiver',
  {skip:!process.env.VR_ENGINE,timeout:15000},async t=>{
  const host='127.0.0.1',base=randomInt(23000,33000);
  const plan={api:base+3,secret:randomBytes(32).toString('hex')};
  const ss={type:'shadowsocks',method:'2022-blake3-aes-128-gcm',password:randomBytes(16).toString('base64')};
  const cfg={log:{level:'warn'},
    inbounds:[
      {type:'direct',tag:'send',listen:host,listen_port:base,network:'udp',override_address:host,override_port:base+2},
      {...ss,listen:host,listen_port:base+1,tag:'in-peer',udp_timeout:'2m'}],
    outbounds:[{...ss,server:host,server_port:base+1,tag:'peer'},{type:'direct',tag:'local'}],
    route:{rules:[{inbound:['send'],action:'route',outbound:'peer'},
      {inbound:['in-peer'],action:'route',outbound:'local'}]},
    experimental:{clash_api:{external_controller:host+':'+plan.api,secret:plan.secret}}};
  const echo=createSocket('udp4'),client=createSocket('udp4');
  echo.bind(base+2,host);t.after(()=>echo.close());
  await once(echo,'listening');
  client.bind(0,host);t.after(()=>client.close());
  await once(client,'listening');
  echo.on('message',(b,from)=>echo.send(b,from.port,host));
  const p=spawn(process.env.VR_ENGINE,['run','-c','stdin'],{windowsHide:true,stdio:['pipe','ignore','ignore']});
  t.after(()=>p.kill());
  await once(p,'spawn');
  p.stdin.on('error',()=>{});p.stdin.end(JSON.stringify(cfg));
  for(let i=0;i<40;i++){
    try{await api(plan,'/version');break}catch{await delay(100)}
  }
  async function exchange(msg){
    const reply=once(client,'message',{signal:AbortSignal.timeout(2500)});
    client.send(msg,base,host);
    assert.equal((await reply)[0].toString(),msg);
  }
  await exchange('before');
  const list=async()=>(await api(plan,'/connections')).connections;
  const cs=await list(),pending=[];
  assert.equal(cs.length,2);
  const inspect=flowWatch(id=>{
    const promise=closePeerFlow(plan,id);pending.push(promise);return promise;
  });
  for(let ms=1;ms<=300001;ms+=2500)inspect(cs,ms);
  await Promise.all(pending);
  assert.equal(pending.length,1);
  await delay(500);
  assert.deepEqual((await list()).map(c=>c.metadata.type),['direct/send']);
  await exchange('after');
  assert.equal((await list()).length,2);
});
