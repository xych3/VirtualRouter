import {originWatcher} from '../traffic/origins.mjs';
import {nameCache} from '../traffic/names.mjs';
import {inputEvents} from './input.mjs';
import {handle,uiState,pointer} from './ui.mjs';
import {present,restore,syncSize,releaseSize} from './screen.mjs';
import {setTimeout as pause} from 'node:timers/promises';

export function diagnose(detail){
  const text=String(detail);
  const port=text.match(/(?:\]:|:|\bport[ =]+)(\d{2,5})\b/i)?.[1];
  const rules=[
    [/Invalid direct policy/i,'直连规则配置无效','检查本机 direct.json 的网段、地址与端口后按 R',true],
    [/EADDRINUSE|address already in use|only one usage|10048|端口占用/i,'监听端口'+(port?' '+port:'')+' 已被占用','检查重复实例或端口冲突，释放后自动恢复'],
    [/already running|EEXIST/i,'已有运行实例','请切回原窗口，或停止原实例后按 R',true],
    [/elevated/i,'需要管理员权限','请使用已配对账户以管理员身份重新启动',true],
    [/identity mismatch|digest changed|changed peer/i,'身份或引擎校验失败','核对配对信息和引擎文件后按 R',true],
    [/existing exit/i,'已有 Tailscale 出口','请检查当前出口配置后按 R',true],
    [/ENOENT|invalid sites|validation failed|JSON|unexpected token/i,'配置或依赖缺失或无效','检查设备配对、站点列表与引擎文件后按 R',true],
    [/EACCES|EPERM|forbidden by its access permissions|10013/i,'访问被拒绝','检查权限与系统保留端口'],
    [/existing tun|tunnel routes|TUN route/i,'虚拟网卡或路由冲突','检查原实例和其他 TUN，等待路由释放'],
    [/API|ECONNREFUSED/i,'引擎控制接口未就绪','检查本地控制端口和引擎状态'],
    [/DNS/i,'物理网卡 DNS 不可用','等待网络恢复'],
    [/Tailscale|Transport changed/i,'Tailscale 暂不可用或链路变化','正在等待可用的对端通道'],
    [/network|physical|cable|ENET|EHOST|EADDRNOTAVAIL|timeout/i,'网络不可用或链路变化','检查物理网卡、默认路由和对端连接'],
    [/previous instance/i,'原实例尚未退出','请检查原窗口和虚拟网卡后按 R',true],
    [/engine/i,'转发引擎已中断','检查引擎、监听端口和网卡权限']
  ];
  const [,reason,hint,blocked=false]=rules.find(([pattern])=>pattern.test(text))||
    [null,'路由进程意外中断','正在等待重新启动'];
  return {reason,hint,blocked};
}

export function session(mode,onStop=()=>{},dispatch=()=>{}){
  const state={ui:uiState(),phase:'starting',start:Date.now(),mode};
  const input=process.stdin;
  const dns=nameCache(),origins=originWatcher(redraw);
  state.ui.lookup=dns.lookup;
  let raw=false,done=false,manual=false,closeInput;
  function redraw(){
    origins.update(state.ui,!done&&state.phase==='live'&&mode==='TUN'&&state.ui.page===0&&!state.ui.history&&state.snapshot?.status.pool?.origins&&
      [...state.ui.expanded].some(k=>k.startsWith('["proxy",'))&&!state.confirm&&Date.now()-state.snapshot.time<16000);
    if(!done&&state.phase==='live'&&([2,3].includes(state.ui.page)||state.ui.page===0&&!state.ui.history&&(state.ui.expanded.size||state.ui.query))&&!state.ui.frozen)
      dns.refresh(state.snapshot?.status.detail);
    if(!done)present(state);
  }
  function show(phase,values={}){
    if(stopping()&&phase!=='stopped')return;
    if(phase!=='live'){state.ui.prompt=null;state.ui.menu=null;state.ui.editor=null;state.ui.frozen=null}
    Object.assign(state,{phase,problem:null},values);
    if(!process.stdout.isTTY)console.log(mode,phase,state.problem?.reason||'');
    redraw();
  }
  const stopping=()=>state.phase==='stopping'||done;
  function stop(){
    if(stopping())return;
    show('stopping',{confirm:false,warning:null});
    onStop();
  }
  function key(ch,event){
    if(stopping())return;
    const k=event?.name==='escape'?'\x1b':String(ch||'').toLowerCase();
    if(state.confirm){
      if(k==='y')return stop();
      if(k==='n'||k==='\x1b')state.confirm=false;
    }else if(k==='\x03'){state.ui.prompt=null;state.confirm=true}
    else if(state.phase==='live'&&Date.now()-state.snapshot.time<16000)
      handle(state.ui,ch,event,state.snapshot.status,dispatch,mode==='TUN');
    else if(k==='r'&&['blocked','retry'].includes(state.phase))manual=true;
    redraw();
  }
  function interrupt(){if(raw)key('\x03');else stop()}
  const signals=['SIGTERM','SIGHUP','SIGBREAK'];
  signals.forEach(sig=>process.on(sig,stop));
  process.on('SIGINT',interrupt);
  redraw();
  if(input.isTTY&&process.stdout.isTTY&&input.setRawMode){
    raw=true;
    const mouse=(x,y,wheel,double)=>{
      if(stopping()||state.confirm||state.phase!=='live'||Date.now()-state.snapshot.time>=16000)return;
      pointer(state.ui,x,y-Number(process.stdout.rows>3),wheel,k=>{
        handle(state.ui,k.length===1?k:'',{name:k},state.snapshot.status,dispatch,mode==='TUN');
      },double);
      redraw();
    };
    closeInput=inputEvents(key,mouse,(cols,rows)=>{if(!cols)releaseSize();syncSize(cols,rows);redraw()},kind=>{
      if(kind!=='mouse')releaseSize();
      state.input=kind;
      dispatch({action:'input',id:kind});redraw();
    });
  }
  const timer=setInterval(redraw,1000);
  return {
    stopping,show,stop,input:()=>state.input,
    stage(stage){if(state.phase==='starting'){state.stage=stage;redraw()}},
    preferences(prefs,exceptions){
      const s=state.snapshot?.status;
      if(s){Object.assign(s.pool,prefs);s.exceptions=exceptions;redraw()}
    },
    notify(notice){Object.assign(state.ui,{notice,noticeUntil:Date.now()+3500});redraw()},
    warn(warning){state.warning=warning;redraw()},
    live(data,start){
      show('live',{snapshot:{...data,time:Date.parse(data.status.at)||Date.now()},start});
    },
    async retry(detail,index){
      const problem=diagnose(detail);
      const delay=[3,5,10,20,30][Math.min(index,4)];
      const deadline=problem.blocked?Infinity:Date.now()+delay*1000;
      manual=false;
      show(problem.blocked?'blocked':'retry',{deadline,attempt:index+1,problem});
      while(!stopping()&&(state.confirm||(!manual&&Date.now()<deadline)))await pause(100);
    },
    async finish(){
      stop();
      clearInterval(timer);
      show('stopped');
      if(process.stdout.isTTY)await pause(1000);
      done=true;
      origins.clear(state.ui);dns.close();await closeInput?.();
      process.off('SIGINT',interrupt);
      signals.forEach(sig=>process.off(sig,stop));
      restore();
    }
  };
}
