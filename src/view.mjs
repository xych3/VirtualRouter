import {execFile} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {home,read,tail,directory} from './mesh/identity.mjs';
import {session} from './ui/session.mjs';
let panel;
const start=Date.now();
let devices,refresh=0,lookup;
function update(){
  try{
    const s=JSON.parse(readFileSync(join(home,'summary.json'),'utf8'));
    if(!(Date.now()-Date.parse(s.at)<16000))return panel.show('waiting');
    if(Date.now()>refresh){
      refresh=Date.now()+60000;
      const exe=join(process.env.ProgramFiles,'Tailscale/tailscale.exe');
      lookup=execFile(exe,['status','--json'],{windowsHide:true,timeout:9000,maxBuffer:8388608},(err,stdout)=>{
        lookup=null;
        try{devices=err?undefined:directory(read(),JSON.parse(stdout))}catch{devices=undefined}
      });
    }
    s.devices=devices;
    panel.live({status:s,info:'关闭本窗口不影响转发',next:null},start);
  }catch{panel.show('waiting')}
}
if(process.argv.includes('--check')){
  const s=JSON.parse(readFileSync(join(home,'summary.json'),'utf8'));
  const {layout,frame}=await import('./ui/screen.mjs');
  s.devices=directory(read(),tail());
  for(const [c,r] of [[80,25],[120,35]])frame(layout(s,'OK',start,null,c,r),c,r,'LIVE');
  console.log('Snapshot rendering OK');
}else{
  let timer;
  panel=session('LIVE',()=>{
    clearInterval(timer);
    lookup?.kill();
    void panel.finish();
  });
  timer=setInterval(update,2500);
  update();
}
