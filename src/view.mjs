import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {home,read,tail,directory} from './identity.mjs';
import {notice,paint,restore} from './screen.mjs';
const start=Date.now();
let devices,refresh=0;
function update(){
  try{
    const s=JSON.parse(readFileSync(join(home,'summary.json'),'utf8'));
    if(!(Date.now()-Date.parse(s.at)<16000))return notice('等待实时数据  /  请确认路由或监控实例已启动');
    if(Date.now()>refresh){
      refresh=Date.now()+60000;
      try{devices=directory(read(),tail())}catch{devices=undefined}
    }
    s.devices=devices;
    paint(s,'关闭本窗口不影响转发',start,null,true);
  }catch{notice('等待运行快照  /  Ctrl+C 退出')}
}
if(process.argv.includes('--check')){
  const s=JSON.parse(readFileSync(join(home,'summary.json'),'utf8'));
  const {layout,frame}=await import('./screen.mjs');
  s.devices=directory(read(),tail());
  for(const [c,r] of [[80,25],[120,35]])frame(layout(s,'OK',start,null,c,r),c,r,'LIVE');
  console.log('Snapshot rendering OK');
}else{
  const timer=setInterval(update,2500);
  for(const sig of ['SIGINT','SIGBREAK','SIGHUP','SIGTERM'])process.on(sig,()=>{clearInterval(timer);restore()});
  update();
}