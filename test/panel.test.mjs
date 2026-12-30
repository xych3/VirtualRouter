import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,cpSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import tls from 'node:tls';
import {control} from '../src/mesh/control.mjs';
import {once,EventEmitter} from 'node:events';
import {createServer} from 'node:net';
import {panelLayout,frame} from '../src/ui/screen.mjs';
import {diagnose} from '../src/ui/session.mjs';

test('startup uses one beveled mark, a quiet progress rule and a compact fallback',()=>{
  for(const w of [30,48,51,80,120,185]){
    const {lines,title}=panelLayout({phase:'starting',stage:'engine',mode:'TUN'},w,20,0);
    const logo=lines.flatMap(l=>l.spans||[]).filter(c=>/[█╚]/.test(c.text));
    assert.equal(logo.length,w>=51?5:0);
    assert.ok(logo.every(c=>!c.bg&&c.fg==='#d9e3ef'));
    assert.ok(lines.every(l=>!l.spans?.some(c=>c.bg)));
    const cache={};
    const first=frame(lines,w,20,title,cache);
    assert.match(first,/5 \/ 6/);
    assert.equal(frame(lines,w,20,title,cache),'');
    if(w>=51)assert.match(first,/╚██╗ ██╔╝ ██████╔╝/);
  }
});
test('fault states have actionable text without copying private diagnostics',()=>{
  const fault=diagnose('listen EADDRINUSE 127.0.0.1:12345 private');
  assert.match(fault.reason,/12345/);
  assert.doesNotMatch(JSON.stringify(fault),/private|127\.0/);
  assert.equal(fault.blocked,false);
  assert.equal(diagnose('Network unavailable').blocked,false);
  assert.equal(diagnose('Engine digest changed').blocked,true);
  assert.equal(diagnose('VirtualRouter already running').blocked,true);
  for(const phase of ['starting','restart','waiting','blocked','retry','stopping','stopped']){
    for(const [cols,rows] of [[38,8],[80,25],[120,36]]){
      const {lines,title}=panelLayout({phase,mode:'TUN',deadline:5000,attempt:1},cols,rows,0);
      assert.equal(lines.length,rows-1);
      assert.match(frame(lines,cols,rows,title),/VirtualRouter/);
      assert.ok(lines.at(-1).text.trim());
    }
  }
});
test('stale and disconnected views never present old counters as live',()=>{
  const snapshot={time:1000,status:{self:'a',records:{a:{via:'b',v6:'-'}},routes:[]}};
  for(const phase of ['live','waiting','retry']){
    const {lines}=panelLayout({snapshot,phase,mode:'TUN',confirm:true,deadline:20000},80,25,18000);
    const output=lines.map(x=>x.text).join('\n');
    assert.match(output,/非实时/);
    assert.match(output,/IPv4 > b/);
    assert.doesNotMatch(output,/ONLINE|SYNC OK/);
    assert.match(lines.at(-1).text,/Y .* Esc/);
  }
});

// Run the real supervisor with a disposable worker. No TUN, system routes or device config.
async function fixture(t,worker,env={}){
  const dir=mkdtempSync(join(tmpdir(),'vr-panel-'));
  cpSync(new URL('../src/',import.meta.url),dir,{recursive:true,filter:f=>!String(f).endsWith('.ps1')});
  writeFileSync(join(dir,'router.mjs'),worker);
  const script=[
    'Object.assign(process.stdout,{isTTY:true,columns:90,rows:26})',
    'Object.assign(process.stdin,{isTTY:true,setRawMode:()=>{}})',
    "await import('./console.mjs')"
  ].join(';');
  const child=spawn(process.execPath,['--input-type=module','-e',script],{
    cwd:dir,env:{...process.env,VIRTUALROUTER_HOME:dir,...env},windowsHide:true
  });
  const exit=once(child,'close');
  t.after(async()=>{
    if(child.exitCode===null)child.kill();
    await exit;
    rmSync(dir,{recursive:true,force:true,maxRetries:3});
  });
  let text='',errors='';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',chunk=>{text+=chunk});
  child.stderr.on('data',b=>{errors+=b});
  let cursor=0;
  async function expect(label){
    const until=Date.now()+7500;
    while(!text.includes(label,cursor)){
      if(child.exitCode!==null||Date.now()>until)assert.fail('Missing '+label+' '+errors);
      await new Promise(resolve=>setTimeout(resolve,30));
    }
    cursor=text.indexOf(label,cursor)+label.length;
  }
  async function checkExit(){
    await expect('STOPPED');
    assert.equal((await exit)[0],0);
    assert.equal(errors,'');
    assert.equal(text.split('\x1b[?1049h').length,2);
    assert.equal(text.split('\x1b[?1049l').length,2);
    assert.ok(text.endsWith('\x1b[?1049l\x1b[?25h'));
    assert.equal(existsSync(join(dir,'panel.pid')),false);
  }
  return {dir,expect,checkExit,key:k=>child.stdin.write(k)};
}

test('port collision, recovery, cancel, confirm and shutdown share one screen',async t=>{
  const server=createServer();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{if(server.listening)server.close()});
  const port=server.address().port;
  const app=await fixture(t,[
    "import {createServer} from 'node:net'",
    "const s=createServer()",
    "s.on('error',e=>{console.error(e.message);process.exit(1)})",
    "process.on('disconnect',()=>process.exit())",
    "process.on('message',m=>{if(m==='stop')process.exit()})",
    "s.listen(Number(process.env.PORT),'127.0.0.1',()=>process.send({status:{self:'a',controller:'a',at:new Date().toISOString(),records:{a:{time:Date.now(),tun:false,up:0,down:0,tx:0,rx:0,hits:0,switches:0,reroutes:0}},routes:[]}}))"
  ].join(';'),{PORT:String(port)});
  await app.expect('STARTING');
  await app.expect('监听端口 '+port);
  app.key('\x03');
  await app.expect('CONFIRM');
  app.key('\r');
  await app.expect('Y 确认退出');
  app.key('n');
  await app.expect('RETRY');
  server.close();
  await once(server,'close');
  app.key('r');
  await app.expect('MEASURE');
  app.key('q');
  await app.expect('Ctrl+C 退出');
  app.key('Q');
  // Idle keystrokes do not repaint the unchanged footer. Exercise a fresh
  // navigation event to prove both q and Q left the same session interactive.
  app.key('?');
  await app.expect('HELP');
  app.key('?');
  await app.expect('Ctrl+C 退出');
  app.key('\x03');
  await app.expect('CONFIRM');
  app.key('y');
  await app.expect('STOPPING');
  await app.checkExit();
});

test('automatic retry and external stop also work between workers',async t=>{
  const app=await fixture(t,"console.error('Network unavailable');process.exitCode=1");
  await app.expect('第 1 次');
  await app.expect('第 2 次');
  const stop=spawn(process.execPath,['--input-type=module','-e',
    "import {requestStop} from './runtime/panel-owner.mjs';requestStop()"],{
    cwd:app.dir,env:{...process.env,VIRTUALROUTER_HOME:app.dir},windowsHide:true
  });
  assert.equal((await once(stop,'exit'))[0],0);
  await app.checkExit();
});

test('a failed second listener releases the first transport for retry',async t=>{
  let count=0,closed=0;
  t.mock.method(tls,'createServer',()=>{
    const server=new EventEmitter();
    server.listen=()=>queueMicrotask(()=>++count===1?server.emit('listening'):server.emit('error',Error('EADDRINUSE')));
    server.close=()=>closed++;
    return server;
  });
  await assert.rejects(control({self:{name:'a',ip:'127.0.0.1'}},
    [{name:'b'},{name:'b',bind:'127.0.0.2'}],new Map(),()=>({})),/EADDRINUSE/);
  assert.equal(closed,2);
});
