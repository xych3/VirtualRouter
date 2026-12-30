import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mkdtempSync,rmSync} from 'node:fs';
import {exceptions,applyExceptions} from '../src/routing/bypass.mjs';
import {api,config} from '../src/routing/routes.mjs';
import {preparePolicy,blocked} from '../src/routing/pool.mjs';
import {normalize} from '../src/runtime/settings.mjs';

test('running sing-box reloads process and address exceptions without a new TUN',
  {skip:!process.env.VR_ENGINE||process.platform!=='win32',timeout:40000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'vr-loop-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  const http=createServer((req,res)=>res.end('loopback'));
  http.listen(0,'127.0.0.1');await once(http,'listening');
  t.after(()=>http.close());
  const plan=config({self:{ip:'127.0.0.1'},nic:'loopback',dns:'127.0.0.1'},[],false);
  const engine=plan.engine,port=plan.probes[0].port;
  engine.inbounds=[{type:'socks',tag:'system',listen:'127.0.0.1',listen_port:port}];
  engine.outbounds[0]={type:'direct',tag:'local'};
  delete engine.dns.servers[0].bind_interface;
  engine.route={default_domain_resolver:'system-dns',rules:[{inbound:['system'],port:53,action:'hijack-dns'}],final:'best'};
  const manual=exceptions(dir,['curl.exe'],false);
  applyExceptions(plan,manual.path);
  preparePolicy(plan,normalize({ip4:{mode:'fixed',fail:'block',target:'gone'}}));
  const child=spawn(process.env.VR_ENGINE,['run','-c','stdin'],{windowsHide:true,stdio:['pipe','ignore','inherit']});
  child.stdin.on('error',()=>{});
  t.after(async()=>{if(child.exitCode===null){const done=once(child,'exit');child.kill();await done}});
  child.stdin.end(JSON.stringify(engine));
  for(let n=0;n<50;n++){try{await api(plan,'/version');break}catch{await delay(100)}}
  assert.equal((await api(plan,'/proxies/best')).now,blocked);
  async function request(){
    try{
      const {stdout}=await promisify(execFile)('curl.exe',['-q','--silent','--max-time','1','--noproxy','','--socks5','127.0.0.1:'+port,
        'http://127.0.0.1:'+http.address().port+'/'],{windowsHide:true,timeout:2000});
      return stdout==='loopback';
    }catch{return false}
  }
  async function expect(value,step){
    for(let i=0;i<12;i++){await delay(260);if(await request()===value)return}
    assert.fail(step);
  }
  assert.equal(await request(),false);
  manual.edit({kind:'net',value:'127.0.0.1'});
  await expect(true,'new address must go direct');
  manual.edit({kind:'net',value:'127.0.0.1',remove:true});
  await expect(false,'deleting an address restores the selector');
  manual.edit({kind:'app',value:'curl.exe'});
  await expect(true,'new process must go direct');
  manual.edit({kind:'app',value:'curl.exe',remove:true});
  await expect(false,'deleting a process restores the selector');
  manual.remote(true);
  await expect(true,'enabling an existing remote app goes direct');
  manual.remote(false);
  await expect(false,'disabling an existing remote app restores the selector');
  await api(plan,'/proxies/best',{name:'local'});
  assert.ok(await request());
});

import {createServer as tcpServer} from 'node:net';
import {processPorts,attachPorts} from '../src/routing/bypass.mjs';
import {readFileSync} from 'node:fs';
test('fixed ports reject loops and keep process rules ahead of web and user direct',t=>{
  const dir=mkdtempSync(join(tmpdir(),'vr-bind-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const rule={exe:'Example+.exe',kind:'http',port:8080};
  const b=processPorts(dir);
  for(const exe of ['xray.exe','tailscale.exe','sing-box.exe','a/b.exe'])
    assert.throws(()=>b.edit({...rule,exe}));
  for(const port of [0,65536,'8080',-1])assert.throws(()=>b.edit({...rule,port}));
  assert.throws(()=>b.edit(rule,['EXAMPLE+.EXE']));
  b.observe({system:{kind:'http',port:8080},ports:[{app:'Example+',port:8080,pid:100}]});
  assert.throws(()=>b.edit(rule),/loop/);
  b.observe({ports:[]});b.edit(rule);
  const c=processPorts(dir),p={engine:{outbounds:[],route:{rules:[{action:'hijack-dns'},{outbound:'user-direct'}]}}};
  attachPorts(p,c.rules,c.gate);
  const list=p.engine.route.rules;
  assert.equal(list[1].action,'reject');assert.equal(list[2].network,'udp');assert.equal(list[2].action,'reject');
  assert.equal(list[3].outbound,'process-proxy-http-8080');
  assert.ok(list.slice(1,4).every(r=>r.inbound.join()==='system'));
  assert.equal(p.engine.outbounds[0].server,'127.0.0.1');
  assert.equal(JSON.parse(readFileSync(c.gate)).rules.length,1);
  c.observe({ports:[{app:'Gateway',port:8080,pid:123}]});
  assert.ok(c.get().rules[0].available);
  c.observe({ports:[{app:'Example+',port:8080,pid:123}]});
  assert.ok(c.get().rules[0].loop);
  c.edit({exe:rule.exe,remove:true});assert.equal(processPorts(dir).rules.length,0);
});

for(const kind of ['http','socks5'])test('real '+kind+' process routing, offline blocks instead of reaching a direct target',
  {skip:!process.env.VR_ENGINE||process.platform!=='win32',timeout:30000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'vr-port-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  let bypass=0,proxied=0;
  const target=createServer((req,res)=>{bypass++;res.end('leak')});
  const proxy=tcpServer(s=>{
    s.on('error',()=>{});
    const answer=()=>s.once('data',()=>{proxied++;s.end('HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 5\r\n\r\nproxy')});
    s.once('data',buf=>{
      if(kind==='http'){
        if(!buf.toString().startsWith('CONNECT '))return s.destroy();
        s.write('HTTP/1.1 200 Connection established\r\n\r\n');answer();
      }else{
        if(buf[0]!==5)return s.destroy();
        s.write(Buffer.from([5,0]));
        s.once('data',b=>{
          if(b[1]!==1)return s.destroy();
          s.write(Buffer.from([5,0,0,1,127,0,0,1,0,0]));answer();
        });
      }
    });
  });
  for(const server of [target,proxy]){
    server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  }
  const plan=config({self:{ip:'127.0.0.1'},nic:'loopback',dns:'127.0.0.1'},[],false);
  const engine=plan.engine,port=plan.probes[0].port;
  engine.inbounds=[{type:'socks',tag:'system',listen:'127.0.0.1',listen_port:port}];
  engine.outbounds[0]={type:'direct',tag:'local'};delete engine.dns.servers[0].bind_interface;
  engine.route={default_domain_resolver:'system-dns',rules:[{inbound:['system'],port:53,action:'hijack-dns'}],final:'local'};
  const dest=proxy.address().port;
  processPorts(dir).edit({exe:'CURL.exe',kind,port:dest});
  const b=processPorts(dir);
  attachPorts(plan,b.rules,b.gate);
  const child=spawn(process.env.VR_ENGINE,['run','-c','stdin'],{windowsHide:true,stdio:['pipe','ignore','inherit']});
  child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(engine));
  t.after(async()=>{if(child.exitCode===null){const done=once(child,'exit');child.kill();await done}});
  for(let n=0;n<50;n++){try{await api(plan,'/version');break}catch{await delay(100)}}
  const run=async()=>{
    try{return (await promisify(execFile)('curl.exe',['-q','-s','--max-time','2','--noproxy','','--socks5','127.0.0.1:'+port,
        'http://127.0.0.1:'+target.address().port+'/'],{windowsHide:true,timeout:3000})).stdout}
    catch{return 'blocked'}
  };
  assert.ok(await api(plan,'/version'));
  assert.equal(await run(),'blocked');
  b.observe({ports:[{app:'fixture',port:dest,pid:1234}]});
  let result;
  for(let i=0;i<5;i++){await delay(400);result=await run();if(result!=='blocked')break}
  assert.equal(result,'proxy');assert.equal(proxied,1);
  proxy.close();await delay(100);
  assert.equal(await run(),'blocked');assert.equal(bypass,0);
});
