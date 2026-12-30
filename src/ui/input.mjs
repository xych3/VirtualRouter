import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createInterface,emitKeypressEvents} from 'node:readline';
import {isatty} from 'node:tty';
import {join} from 'node:path';
const special={8:'backspace',9:'tab',13:'return',27:'escape',32:'space',33:'pageup',34:'pagedown',
  35:'end',36:'home',37:'left',38:'up',39:'right',40:'down',112:'f1',114:'f3'};
export function decode(line,key,mouse,resize){
  const [kind,...fields]=line.split(' '),[a,b,c]=fields.map(Number);
  if(kind==='R')return Number.isSafeInteger(a)&&Number.isSafeInteger(b)&&a>1&&b>1?resize(a,b):resize();
  if(![a,b,c].every(Number.isSafeInteger))return;
  if(kind==='B'&&a>=0&&b>=0&&c===0)return mouse(a,b,0,true);
  if(kind==='M'&&a>=0&&b>=0&&Math.abs(c)<=274)return mouse(a,b,c);
  if(kind!=='K'||(!b&&!special[a]))return;
  const ch=b?String.fromCharCode(b):'';
  key(ch,{name:special[a]||ch.toLowerCase(),ctrl:!!(c&12),shift:!!(c&16)});
}
export function inputEvents(key,mouse,resize,mode,{
  input=process.stdin,launch=spawn,windows=process.platform==='win32'&&isatty(0)&&isatty(1),
  retryMs=2500,readyMs=30000
}={}){
  const script=fileURLToPath(new URL('../platform/console-input.ps1',import.meta.url));
  let bridge,raw=false,closing=false,lines,timeout,retryTimer,attempts=0;
  function keyboard(){
    if(raw||closing)return;
    try{
      emitKeypressEvents(input);
      input.setRawMode(true);input.on('keypress',key);input.resume();raw=true;
      mode('keyboard');
    }catch{mode('none')}
  }
  function stopKeyboard(){
    if(!raw)return;
    input.off('keypress',key);
    try{input.setRawMode(false);input.pause()}catch{}
    raw=false;
  }
  function startBridge(){
    if(closing)return;
    attempts++;
    const ps=join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
    const child=launch(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,'-Owner',String(process.pid)],
      {windowsHide:true,stdio:['pipe','pipe','ignore']});
    bridge=child;
    child.stdin.on('error',()=>{});
    let ready=false,handedOff=false,readyAt=0;
    timeout=setTimeout(()=>{if(bridge===child&&!ready)child.kill()},readyMs);
    const reader=createInterface({input:child.stdout});
    lines=reader;
    reader.on('line',line=>{
      if(closing||bridge!==child)return;
      // Keep input usable during compilation. Hand off to the native
      // reader before it takes its snapshot of the console's original mode.
      if(line==='PREPARED'&&!handedOff){
        handedOff=true;stopKeyboard();child.stdin.write('1');return;
      }
      if(line==='READY'&&handedOff&&!ready){
        ready=true;readyAt=Date.now();clearTimeout(timeout);mode('mouse');return;
      }
      if(ready)decode(line,key,mouse,resize);
    });
    const lost=()=>{
      if(bridge!==child)return;
      clearTimeout(timeout);
      reader.close();
      bridge=null;
      if(closing)return;
      keyboard();
      if(ready&&Date.now()-readyAt>=60000)attempts=0;
      if(attempts<3){
        retryTimer=setTimeout(()=>{retryTimer=null;startBridge()},Math.max(1,attempts)*retryMs);
      }
    };
    child.once('error',lost);child.once('close',lost);
  }
  keyboard();
  if(windows)startBridge();
  return async()=>{
    closing=true;
    clearTimeout(timeout);clearTimeout(retryTimer);
    stopKeyboard();
    const child=bridge;
    if(child&&child.exitCode===null&&child.signalCode===null){
      await new Promise(done=>{
        const timer=setTimeout(()=>{child.kill();done()},1600);
        child.once('close',()=>{clearTimeout(timer);done()});
        child.stdin.end();
      });
    }
    lines?.close();
  };
}
