import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {paint,notice,restore} from './screen.mjs';
import {setTimeout as pause} from 'node:timers/promises';
let stopping=false,child;
function quit(){
  stopping=true;
  if(child?.connected)child.send('stop',()=>{});
}
for(const sig of ['SIGINT','SIGTERM','SIGHUP','SIGBREAK'])process.on(sig,quit);
const tun=process.argv.includes('--tun');
let retries=0;
notice('VirtualRouter  /  正在检查 Tailscale 与路由 ...');
while(!stopping){
  const start=Date.now();
  child=spawn(process.execPath,[fileURLToPath(new URL('./router.mjs',import.meta.url)),...(tun?['--tun']:[])],{
    detached:true,windowsHide:true,stdio:['ignore','ignore','pipe','ipc']});
  let issue='';
  child.stderr.on('data',b=>{issue=b.toString().slice(0,160)});
  child.on('message',msg=>{
    if(process.stdout.isTTY)paint(msg.status,msg.info,start,msg.next);
  });
  const code=await new Promise(resolve=>{child.on('exit',resolve);child.on('error',()=>resolve(1))});
  restore(); if(stopping||code===0)break;
  console.log('\n'+issue);
  if(/already running|existing exit|elevated|digest changed|identity mismatch/i.test(issue)){process.exitCode=1;break}
  if(Date.now()-start>90000)retries=0;
  const delay=[3,5,10,20,30][Math.min(retries++,4)];
  console.log('Retry / 重试 '+delay+'s   Ctrl+C 退出');
  for(let n=0;n<delay*4&&!stopping;n++)await pause(250);
}
console.log('\nVirtualRouter stopped.');
