import {appVersion} from '../runtime/version.mjs';
export {appVersion};
import {dashboard,clip,uiState,cellSize} from './ui.mjs';
const stages=[
  ['device','读取本机配置'],
  ['network','检查物理网络和备用链路'],
  ['peers','核对设备身份和网络接口'],
  ['policy','加载出口策略和直连规则'],
  ['engine','校验并启动转发引擎'],
  ['verify','检查路由与本机状态接口']
];
// A single ink and a one-cell bevel. Keep the mark independent of startup state.
const mark=[
  '██╗   ██╗ ██████╗',
  '██║   ██║ ██╔══██╗',
  '╚██╗ ██╔╝ ██████╔╝',
  ' ╚████╔╝  ██╔══██╗',
  '  ╚═══╝   ╚═╝  ╚═╝'
];
function brand(body,width,left,mode){
  const x=left+Math.floor((width-46)/2);
  const caption=['','VirtualRouter','──────────────────────','虚拟路由    /    '+mode,''];
  for(const [i,text] of mark.entries()){
    const spans=[{x,text,fg:'#d9e3ef'}];
    if(caption[i])spans.push({x:x+24,text:caption[i],fg:i===1?'#edf4ff':i===2?'#53667e':'#acbcd0'});
    body.push({text:text+'   '+caption[i],spans});
  }
}
function lifecycle(lines,state,cols,room,phase,tag,description,now){
  if(room<1)return;
  const width=Math.max(1,Math.min(cols-3,phase==='starting'?50:78)),left=Math.max(0,Math.floor((cols-width)/2));
  const indent=' '.repeat(left),{snapshot,problem,attempt=0}=state;
  const start=phase==='starting',error=!!problem||phase==='stale';
  const idx=Math.max(0,stages.findIndex(([id])=>id===state.stage));
  const body=[];
  const row=(text='',col=90)=>body.push({text:indent+clip(text,width),col});
  if(start&&width>=48&&room>=10){
    brand(body,width,left,state.mode);
    row();
  }else if(start&&room>=6){
    row('VirtualRouter    /    虚拟路由',96);row();
  }
  if(start){
    const step=(idx+1)+' / '+stages.length;
    const label=stages[idx][1];
    row(width>=32?label+' '.repeat(Math.max(1,width-2*[...label].length-step.length))+step:step+'  '+label,97);
    if(room>=4){
      const filled=Math.round(width*(idx+1)/stages.length);
      body.push({text:'',spans:[
        {x:left,text:'─'.repeat(filled),fg:'#d9e3ef'},
        {x:left+filled,text:'─'.repeat(width-filled),fg:'#3a4d64'}]});
    }
  }else{
    if(room>=5)row(tag,error?93:96);
    row(problem?.reason||description,error?93:97);
    if(problem?.hint)row(problem.hint,97);
    if(phase==='retry')row('自动重试已启用    第 '+attempt+' 次');
    if(snapshot&&room>=8&&!['stopped','stopping'].includes(phase)){
      const s=snapshot.status,me=s?.records?.[s.self];
      row();
      row('上次快照 / 非实时    '+new Date(snapshot.time).toTimeString().slice(0,8));
      if(me)row(s.self+'    IPv4 > '+me.via+'    IPv6 > '+me.v6);
    }
  }
  const pad=Math.max(0,Math.floor((room-body.length)/2)-1);
  for(let j=0;j<pad;j++)lines.push({text:''});
  lines.push(...body.slice(0,room-pad));
}
export function layout(s,info,start,next,cols=100,rows=30,now=Date.now()){
  return dashboard(s,uiState(),Math.max(1,cols-1),Math.max(1,rows-1),false,now);
}
export const theme={background:'#0d1626',bar:'#192638',selected:'#2c425a',stripe:'#111e2e',title:'#c9d6e5',text:'#edf4ff',
  90:'#a2b4cf',92:'#79eac0',93:'#ffce85',96:'#a8c5df'};
const color=(slot,hex)=>'\x1b['+slot+';2;'+hex.slice(1).match(/../g).map(x=>parseInt(x,16)).join(';')+'m';
const clean=text=>String(text).replace(/[\x00-\x1f\x7f-\x9f]/g,' ');
// Compose final rows in memory. Blank only the unused tail, never erase the
// visible text as an intermediate step. Diff on actual rendered cells and color.
function renderRow(line,cols,head){
  const base=head?theme.bar:theme[line?.bg]||theme.background;
  const ink=head?theme.title:theme[line?.col]||theme.text;
  let cursor=0,lastBg='',lastFg='',result='';
  function put(value,bg,fg){
    if(!value)return;
    if(bg!==lastBg){result+=color(48,bg);lastBg=bg}
    if(fg&&fg!==lastFg){result+=color(38,fg);lastFg=fg}
    result+=value;
    for(const c of value)cursor+=cellSize(c);
  }
  for(const part of line?.spans||[{x:0,text:line?.text||''}]){
    if(part.x<cursor||part.x>=cols-1||!part.text)continue;
    put(' '.repeat(part.x-cursor),base);
    if(part.bold)result+='\x1b[1m';
    put(clip(clean(part.text),cols-1-cursor),part.bg||base,part.fg||ink);
    if(part.bold)result+='\x1b[22m';
  }
  put(' '.repeat(Math.max(0,cols-cursor)),base);
  return result;
}
export function frame(lines,cols,rows,title,cache={}){
  const bar=rows>3,prior=cache.cols===cols&&cache.rows===rows?cache.lines:null;
  let delta='';
  const next=[];
  for(let i=0;i<rows;i++){
    const head=bar&&i===0;
    const line=head?{text:'  VirtualRouter v'+appVersion+'   /   '+title}:lines[i-Number(bar)];
    const encoded=renderRow(line,cols,head);
    next.push(encoded);
    if(encoded!==prior?.[i])delta+='\x1b['+(i+1)+';1H'+encoded;
  }
  Object.assign(cache,{cols,rows,lines:next});
  return delta?'\x1b[?2026h\x1b[?7l'+delta+'\x1b[?7h\x1b[0m\x1b[H\x1b[?2026l':'';
}

const phases={
  starting:['STARTING','正在检查网络与路由'],restart:['RESTART','等待原实例释放路由和端口'],
  retry:['RETRY','连接中断'],blocked:['CHECK','需要处理'],waiting:['WAIT','等待实时快照'],
  stale:['STALE','状态更新超时，正在等待引擎响应'],stopping:['STOPPING','正在停止并释放资源'],
  stopped:['STOPPED','会话已结束'],live:['LIVE','运行中']
};
export function panelLayout(state,cols,rows,now=Date.now()){
  const {snapshot,mode,confirm,warning}=state;
  if(state.ui)state.ui.hits=[];
  let phase=state.phase;
  const s=snapshot?.status;
  if(phase==='live'&&now-snapshot.time>=16000)phase='stale';
  const [tag,description]=phases[phase];
  const h=Math.max(1,rows-Number(rows>3));
  const quitting=phase==='stopping'||phase==='stopped';
  const retry=phase==='retry'||phase==='blocked';
  const title=mode+'   /   '+(confirm?'CONFIRM   确认退出':tag);
  const keys=confirm?'Y 确认退出   N / Esc 取消':quitting?(phase==='stopped'?'会话已结束':'正在清理，请稍候'):
    (retry?'R 立即重试   ':'')+'Ctrl+C 退出';
  const footer={text:'  '+keys,col:confirm?93:96};
  const lines=[];
  const add=(text,col=37)=>lines.push({text:'  '+text,col});
  const note=mode==='LIVE'?'只关闭监控窗口，转发继续运行':'将停止本次路由与共享';
  const action=confirm?note+'，确认退出？':warning;
  const room=h-1-Number(!!action);
  if(phase==='live'){
    const ui=state.ui??=uiState();
    const live=dashboard(s,ui,cols-1,Math.max(1,room+1),mode==='TUN',now);
    const foot=live.pop();
    if(!confirm)Object.assign(footer,foot);
    lines.push(...live);
  }else lifecycle(lines,state,cols,room,phase,tag,description,now);
  lines.length=Math.min(lines.length,Math.max(0,room));
  while(lines.length<room)lines.push({text:''});
  if(confirm&&state.ui)state.ui.hits=[];
  if(action&&h>1)add(action,93);
  if(state.ui&&action)for(const hit of state.ui.hits)if(hit.y===room)hit.y++;
  lines.push(footer);
  const heading=phase==='live'&&!confirm?s.self+'   /   '+(mode==='LIVE'?'只读监控':mode==='TUN'?'TUN':'MEASURE')+'     '+new Date(now).toTimeString().slice(0,8)+(state.ui?.frozen?'   已冻结':'')+(action?'   !':''):title;
  return {lines,title:heading};
}
export function present(panel){display({panel})}

let active=false,latest,cache={};
function paintChanges(lines,cols,rows,title){
  const delta=frame(lines,cols,rows,title,cache);
  if(delta)out.write(delta);
}
const out=process.stdout;
let bridged;
export function releaseSize(){bridged=undefined}
export function syncSize(cols,rows){
  if(Number.isSafeInteger(cols)&&Number.isSafeInteger(rows)&&cols>1&&rows>1){
    bridged=[cols,rows];
  }
  if(bridged){
    [out.columns,out.rows]=bridged;
    return bridged;
  }
  if(out._handle?.getWindowSize){
    const win=[0,0];
    try{
      if(!out._handle.getWindowSize(win)&&win[0]>1&&win[1]>1){
        out.columns=win[0];out.rows=win[1];
      }
    }catch{} // The console can be temporarily detached during handover.
  }
  return [Math.max(2,out.columns||80),out.rows||25];
}
function draw(){
  if(!latest)return;
  const {args,message,title}=latest,[cols,rows]=syncSize();
  if(latest.panel){
    let view;
    try{view=panelLayout(latest.panel,cols,rows)}
    catch{view=panelLayout({...latest.panel,phase:'waiting',snapshot:null,problem:{reason:'快照格式异常，等待刷新'}},cols,rows)}
    paintChanges(view.lines,cols,rows,view.title);
    return;
  }
  const lines=args?layout(...args,cols,rows):[{text:'  '+message,col:96}];
  paintChanges(lines,cols,rows,title);
}
export function restore(){
  latest=null;cache={};releaseSize();
  if(!active)return;
  active=false;
  out.off('resize',draw);
  out.write('\x1b[0m\x1b[?7h\x1b[?1049l\x1b[?25h');
}
function display(state){
  if(!out.isTTY)return;
  if(!active){
    active=true;
    out.write('\x1b[?1049h\x1b[?25l');
    out.on('resize',draw);
  }
  latest=state;
  draw();
}
process.once('exit',restore);
export function notice(message){
  if(!out.isTTY)return console.log(message);
  display({message,title:'STARTUP'});
}
export function paint(s,info,start,next,viewer=false){
  display({args:[s,info,start,next],title:viewer?'LIVE  /  只读监控':s.records[s.self].tun?'TUN  /  自动路由':'MONITOR  /  评分与共享'});
}
