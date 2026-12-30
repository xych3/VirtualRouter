import {readFileSync,writeFileSync,rmSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {home} from '../mesh/identity.mjs';

// The foreground session outlives individual router workers.
const file=join(home,'panel.pid');
const request=pid=>join(home,'panel.stop-'+pid);
export function owner(){
  try{
    const pid=Number(readFileSync(file,'utf8'));
    if(!Number.isSafeInteger(pid)||pid<=0)return;
    try{process.kill(pid,0)}catch(e){if(e.code==='ESRCH')return}
    return pid;
  }catch(e){if(e.code!=='ENOENT')throw e}
}
export function claim(){
  if(existsSync(file)){
    if(owner())throw Error('VirtualRouter already running');
    rmSync(file,{force:true});
  }
  rmSync(request(process.pid),{force:true});
  writeFileSync(file,String(process.pid),{flag:'wx'});
}
export function requestStop(){
  const pid=owner();
  if(pid)writeFileSync(request(pid),'stop');
}
export function requested(){return existsSync(request(process.pid))}
export function release(){
  if(owner()===process.pid)rmSync(file,{force:true});
  rmSync(request(process.pid),{force:true});
}
