import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createServer,connect} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {control,reviewAt,options} from '../src/mesh/control.mjs';
import {hour} from '../src/mesh/election.mjs';
import {dialPlan} from '../src/routing/pool.mjs';
import {attachSwitch} from '../src/routing/switch.mjs';
import {config} from '../src/routing/routes.mjs';

test('strict block cannot be bypassed by transfer preference even before first measurement',()=>{
 const policy={mode:'fixed',target:'east',fail:'block'},set={pool:[],all:[{name:'local'}]};
 for(const prefer of [true,false]){
   assert.deepEqual(dialPlan(set,'a',()=>true,null,prefer,policy,true),[]);
   assert.deepEqual(dialPlan({...set,blocked:true},'a',()=>true,null,prefer,policy,true),[]);
   assert.deepEqual(dialPlan({...set,single:true,primary:{name:'east'}},'a',()=>true,null,prefer,policy,true),['east']);
 }
});
test('review deadlines are relative and bounded across clocks',()=>{
 for(const delta of [-96000,0,75000])assert.equal(reviewAt(34000,delta)-delta,34000);
 for(const invalid of [-1,1.2,hour+1,null,Infinity])assert.equal(reviewAt(invalid),undefined);
});
test('authenticated control reuses ephemeral sessions for fresh heartbeats on loopback',{timeout:14000},async t=>{
 const server=createServer();server.listen(0,'127.0.0.1');await once(server,'listening');
 const port=server.address().port;await new Promise(r=>server.close(r));
 const key=randomBytes(32);
 const a={ip:'127.0.0.1',name:'east',control:key},b={ip:'127.0.0.2',name:'west',control:key};
 const start=async (self,peer,records)=>{
   const ctl=await control({self,peers:[peer],controller:'east'},[peer],records,()=>({prefer:'east',bonus:1}),port);
   t.after(()=>ctl.close());return ctl;
 };
 const r=new Map(),l=new Map(),A=await start(a,b,r),B=await start(b,a,l);
 assert.match(options.ciphers,/^ECDHE-PSK-/);
 const send=(n)=>{A.publish({sample:n,rows:[]});B.publish({sample:n,rows:[]})};
 const wait=async n=>{for(let i=0;i<80;i++){
 if(A.sessions().length&&B.sessions().length&&r.get('west')?.sample===n&&l.get('east')?.sample===n)return;
 await delay(50)}assert.fail('control did not converge')};
 send(1);await wait(1);const initial=A.sessions();await delay(100);
 send(2);await wait(2);assert.deepEqual(A.sessions(),initial);
});

import {tmpdir} from 'node:os';
import {mkdtempSync,writeFileSync,rmSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {localBoundary,score} from '../src/routing/routes.mjs';
import {processPorts} from '../src/routing/bypass.mjs';
import {RouteHistory} from '../src/routing/experience.mjs';
import {dial} from '../src/routing/switch.mjs';
import {fromGuard,resolverChoice} from '../src/routing/uplink.mjs';
import {validateLinks} from '../src/mesh/identity.mjs';
import {requestFor,testV6,roundLookup} from '../src/routing/probes.mjs';

function scratch(t){
 const dir=mkdtempSync(join(tmpdir(),'vr-unit-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}));
 return dir;
}
test('PowerShell gets adapter names only as literal data; invalid profile shapes rejected',()=>{
 for(const bad of [{nic:'*'},{nic:'Ethernet',fallbackNics:'Wi-Fi'},{nic:'x',rescueProfile:'abc\nxyz'}])
   assert.throws(()=>validateLinks(bad));
 assert.equal(validateLinks({nic:'Office’s WLAN'}).nic,'Office’s WLAN');
 const src=readFileSync(new URL('../src/router.mjs',import.meta.url),'utf8');
 assert.ok(src.includes('VR_NIC:adapter')&&src.includes('-eq $env:VR_NIC'));
 assert.doesNotMatch(src,/Get-NetAdapter[^\n]*\$\{(?:c\.)?nic\}/);
});
test('DHCP rollover replaces on-link prefixes; rule set protects probe and enrolled inbounds',t=>{
 const dir=scratch(t),c={nic:'main',self:{ip:'100.64.0.1'},dns:'9.9.9.9'};
 const file=localBoundary(dir,c);t.after(()=>file.close());
 const probe=ip=>{file.refresh({main:[{family:'IPv4',address:ip,cidr:ip+'/24'}]});
   return {net:JSON.parse(readFileSync(file.path)).rules[0].ip_cidr,host:JSON.parse(readFileSync(file.hostPath)).rules[0].ip_cidr}};
 assert.ok(probe('11.1.1.12').net.includes('11.1.1.12/24'));
 assert.deepEqual(probe('11.2.2.22').net,['11.2.2.22/24','11.2.2.22/32']);
 assert.deepEqual(probe('11.2.2.22').host,['11.2.2.22/32']);
 const plan=config({...c,localBoundary:file.path,localHostBoundary:file.hostPath},[{name:'east',ip:'100.64.0.2',port:23456}],true);
 for(const [tag,expectedSet] of [['in-east','local-networks'],['probe-local','local-hosts'],['probe-east','local-networks']]){
   const rules=plan.engine.route.rules.filter(r=>r.inbound?.includes(tag));
   assert.deepEqual(rules[0].rule_set,[expectedSet]);
   assert.equal(rules[0].action,'reject');
   assert.ok(rules.find(r=>r.action==='route')?.ip_cidr.includes('2000::/3'));
   assert.equal(rules.at(-1).action,'reject');
 }
});
test('default learning leaves general TCP to native lanes',async t=>{
 const plan=config({nic:'main',self:{ip:'100.64.0.1'},dns:'9.9.9.9'},[],true);
 const active=await attachSwitch(plan,[],()=>{},undefined,{ports:[22],servers:[]},true,undefined,{history:new RouteHistory()});
 t.after(()=>active.close());
 const web=plan.engine.route.rules.filter(r=>r.outbound==='web');
 assert.equal(web.length,2);
 for(const rule of web)assert.deepEqual(rule.port,[80,443,22]);
});
test('normal FIN preserves the return channel; silent SSH and custom ports count as failures',{timeout:9500},async t=>{
 const failures=[],sockets=[];
 const server=createServer({allowHalfOpen:true},s=>{
   sockets.push(s);s.on('error',()=>{});
   s.once('data',()=>{s.write(Buffer.from([5,2]));
     s.once('data',()=>{s.write(Buffer.from([1,0]));
       s.once('data',buf=>{
         const port=buf.readUInt16BE(buf.length-2);
         s.write(Buffer.from([5,0,0,1,0,0,0,0,0,0]));
         if(port===22)return s.end();
         if(port===8443)s.once('end',()=>s.end('complete'));
         s.resume();
       });
     });
   });
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{for(const s of sockets)s.destroy();server.close()});
 const plan={engine:{route:{rules:[]},outbounds:[]},probes:[{name:'local',port:server.address().port,password:'fixture'}]};
 const active=await attachSwitch(plan,[22,8443,8888].map(port=>({ip:'11.0.0.1',port})),msg=>failures.push(msg));
 t.after(()=>active.close());
 const user=plan.engine.outbounds[0];
 async function open(port){
   const s=connect(user.server_port,'127.0.0.1');sockets.push(s);
   const request=requestFor('11.0.0.1');request.writeUInt16BE(port,8);
   await dial(s,user,request);return s;
 }
 const a=await open(8443);const reply=once(a,'data');a.end('request');
 assert.equal(String((await reply)[0]),'complete');
 const ssh=await open(22);ssh.resume();
 const quiet=await open(8888);quiet.write('request');
 for(let i=0;i<64&&failures.length<2;i++)await delay(100);
 assert.equal(failures.length,2);
 assert.match(failures.join(' '),/TCP 22 /);assert.match(failures.join(' '),/TCP 8888 /);
});
test('same-owner listeners are accepted; ambiguous or recursive ownership stays blocked',t=>{
 const dir=scratch(t);
 writeFileSync(join(dir,'process-ports.json'),JSON.stringify([{exe:'client.exe',kind:'http',port:3128}]));
 const ports=processPorts(dir,true);t.after(()=>ports.close());
 const socket={app:'proxy',pid:700,port:3128};
 function check(b,ok){
   ports.observe({ports:[socket,b]},444);
   assert.equal(ports.get().rules[0].available,ok);
 }
 check({...socket},true);check({...socket,pid:701},false);
 ports.observe({ports:[socket]},700);
 assert.equal(ports.get().rules[0].available,false);
});
test('stale or foreign guard state is ignored; DHCP DNS changes use only advertised resolvers',()=>{
 const h={owner:41,selected:'backup',at:new Date(1000).toISOString()};
 assert.equal(fromGuard(h,['backup'],41,2000),'backup');
 assert.equal(fromGuard(h,['backup'],41,47000),undefined);
 assert.equal(fromGuard(h,['backup'],42,2000),undefined);
 assert.equal(fromGuard(h,['main'],41,2000),undefined);
 const servers=['192.0.2.1','192.0.2.2'];
 assert.equal(resolverChoice({servers,good:[servers[1]]},servers[0]),servers[1]);
 assert.equal(resolverChoice({servers,good:['192.0.2.4']},servers[1]),servers[1]);
 assert.equal(resolverChoice({servers,good:[]},'192.0.2.3'),servers[0]);
});
test('per-round DNS is shared; SOCKS uses numeric destinations and IPv6 has a second target',async()=>{
 let calls=0;
 const lookup=roundLookup(async()=>{calls++;return {address:'11.0.0.3'}});
 await Promise.all([lookup('fixture.example'),lookup('fixture.example')]);assert.equal(calls,1);
 assert.equal(requestFor('11.0.0.3')[3],1);assert.equal(requestFor('2606:4700:4700::1111').length,22);
 for(const arg of ['192.168.1.1','localhost','::1'])assert.throws(()=>requestFor(arg));
 const seen=[];
 const r=await testV6({},async(site,peer,dns,ip)=>{seen.push(ip);return {ok:seen.length>1}});
 assert.ok(r.ok&&new Set(seen).size===2);
 const scores=score('local',[{ok:true,ms:100,code:200},{ok:false,code:403},{ok:false,code:0}]);
 assert.equal(scores.denied,1);assert.equal(scores.ok,1);assert.equal(scores.all,2);
});

import {dnsQuery,dnsAnswer} from '../src/routing/probes.mjs';
test('candidate DNS accepts only matching questions, A records, public IPs and complete messages',()=>{
 const q=dnsQuery('service.example');
 const reply=Buffer.concat([q,Buffer.from([192,12,0,1,0,1,0,0,0,15,0,4,11,0,0,1])]);
 reply.writeUInt16BE(0x8180,2);reply.writeUInt16BE(1,6);
 assert.equal(dnsAnswer(q,reply),'11.0.0.1');
 assert.equal(dnsAnswer(q,reply.subarray(0,-2)),null);
 const wrong=Buffer.from(q);wrong[0]^=1;assert.equal(dnsAnswer(wrong,reply),null);
 reply[reply.length-4]=127;assert.equal(dnsAnswer(q,reply),null);
});

import {spawn} from 'node:child_process';
import {api} from '../src/routing/routes.mjs';
test('the engine reloads a changed connected subnet without restarting',
 {skip:!process.env.VR_ENGINE,timeout:22000},async t=>{
  const ip='127.0.0.1',c={nic:'fixture',dns:ip,self:{ip}};
  const file=localBoundary(scratch(t),c);
  t.after(()=>file.close());
  function address(host){
    file.refresh({fixture:[{family:'IPv4',address:host,cidr:host+'/24'}]});
  }
  address('192.0.2.35');c.localBoundary=file.path;
  const plan=config(c,[]),engine=plan.engine;
  const service=createServer(s=>{s.on('error',()=>{});s.end('ok')});
  service.listen(0,ip);await once(service,'listening');t.after(()=>service.close());
  // Use two OS-assigned ports outside the other parallel engine fixtures.
  const sockets=[createServer(),createServer()];
  for(const sock of sockets){
    sock.listen(0,ip);
    await once(sock,'listening');
    t.after(()=>{if(sock.listening)sock.close()});
  }
  const port=sockets[0].address().port;
  plan.api=sockets[1].address().port;
  engine.experimental.clash_api.external_controller=ip+':'+plan.api;
  // Only test rule-set reload here. A real probe also denies loopback unconditionally.
  engine.inbounds=[{type:'direct',tag:'probe-local',network:'tcp',listen:ip,listen_port:port,
    override_address:ip,override_port:service.address().port}];
  engine.route={rule_set:engine.route.rule_set,rules:[engine.route.rules[0]],final:'local'};
  engine.outbounds=[{type:'direct',tag:'local'}];delete engine.dns;
  await Promise.all(sockets.map(sock=>new Promise(resolve=>sock.close(resolve))));
  const p=spawn(process.env.VR_ENGINE,['run','-c','stdin'],{windowsHide:true,stdio:['pipe','ignore','ignore']});
  p.stdin.on('error',()=>{});p.stdin.end(JSON.stringify(engine));
  t.after(async()=>{
    if(p.exitCode===null&&p.signalCode===null){const done=once(p,'exit');p.kill();await done}
  });
  const until=Date.now()+6000;
  while(true){
    assert.equal(p.exitCode,null,'engine exited during startup');
    try{await api(plan,'/version');break}catch(err){
      if(Date.now()>=until)throw new Error('test engine API not ready',{cause:err});
      await delay(80);
    }
  }
  async function reaches(){
    const s=connect(port,ip);
    try{
      // Refused listeners, hung sockets and unexpected payloads are test errors.
      await once(s,'connect',{signal:AbortSignal.timeout(1500)});
      return await new Promise((resolve,reject)=>{
        s.setTimeout(1500,()=>reject(new Error('no response from test engine')));
        s.once('error',err=>err.code==='ECONNRESET'?resolve(false):reject(err));
        let reply='';
        s.on('data',chunk=>{
          reply+=chunk;
          if(reply==='ok')resolve(true);
          else if(!'ok'.startsWith(reply))reject(new Error('unexpected test payload'));
        });
        s.once('end',()=>reply?reject(new Error('incomplete test payload')):resolve(false));
        s.write('x');
      });
    }finally{s.destroy()}
  }
  assert.ok(await reaches(),'loopback baseline unavailable');
  for(const [host,expected] of [['127.0.0.42',false],['192.0.2.42',true]]){
    address(host);
    let ok=false;
    for(let i=0;i<10;i++){
      await delay(120);
      if(await reaches()===expected){ok=true;break}
    }
    assert.ok(ok,'unexpected live rule after subnet refresh');
    assert.equal(await reaches(),expected,'rule must remain effective');
    assert.ok(await api(plan,'/version'),'same test engine must still be running');
  }
});
