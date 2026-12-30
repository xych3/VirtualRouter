import {defaults,modeText} from '../runtime/settings.mjs';
import {options,chooseOption,back} from './options.mjs';
import {tree,roots,pinned,viewport,keyOf,proxyApp} from './tree.mjs';
// Terminal view model. No network or filesystem access in the renderer.
export const cellSize=c=>/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}]/u.test(c)?2:/\p{Mark}/u.test(c)?0:1;
export function clip(s,w){
  let line='';
  for(const c of String(s)){w-=cellSize(c);if(w<0)break;line+=c}
  return line;
}
const width=s=>[...s].reduce((n,c)=>n+cellSize(c),0);
function field(s,n,right=false){
  let t=clip(s,n);
  if(t!==String(s)&&n>2)t=clip(t,n-1)+'~';
  const pad=' '.repeat(Math.max(0,n-width(t)));
  return right?pad+t:t+pad;
}
const num=(v,n)=>field(v,n,true);
export function bytes(n=0){
  let i=0;
  while(n>=1024&&i<4){i++;n/=1024}
  return n.toFixed(i&&n<100?1:0)+['B','K','M','G','T'][i];
}
const rate=n=>bytes(n)+'/s';
// Use explicit units for axis labels, compact units for individual rows.
const axis=n=>n>=MiB?n/MiB+'MB/s':n>=1024?n/1024+'KB/s':n+'B/s';
// All geometry uses console cells. The history and share bars are painted as
// solid background spans, independent of the font's ambiguous-width glyphs.
function mix(a,b,f){
  return '#'+[1,3,5].map(k=>{
    const channel=x=>parseInt(x.slice(k,k+2),16);
    return Math.round(channel(a)*(1-f)+channel(b)*f).toString(16).padStart(2,'0');
  }).join('');
}
const MiB=1024*1024;
// Exact, easy-to-read steps. Preserve an explicitly configured floor.
export function scaleLimit(peak,floor=0){
  if(peak<=floor*MiB)return Math.max(1,floor*MiB);
  const unit=peak>1000*1024?MiB:peak>1000?1024:1;
  const n=peak/unit;
  const step=n<=1?1:n<=10?5:n<=100?10:n<=1000?100:1000;
  return Math.max(1,Math.ceil(n/step)*step*unit);
}
export function graphScale(history,config){
  const p={...defaults,...config};
  const cutoff=(history.at(-1)?.at||0)-p.seconds*1000;
  history=history.filter(x=>x.at>=cutoff);
  const scale=key=>{
    const peak=Math.max(0,...history.map(t=>t[key]));
    return {peak,limit:scaleLimit(peak,p[key+'Floor'])};
  };
  const up=scale('up'),down=scale('down');
  if(p.linked)up.limit=down.limit=Math.max(up.limit,down.limit);
  return {history,up,down};
}
function area(data,key,height,y,x,w,peak,seconds){
  const spans=[];
  const end=data.at(-1)?.at??0;
  let j=0;
  const fg=transferInk[key];
  for(let i=0;i<w;i++){
    const at=end-seconds*1000*(1-i/Math.max(1,w-1));
    while(j<data.length-1&&data[j+1].at<=at)j++;
    const a=data[j],b=data[j+1]||a;
    let v=0;
    if(a&&at>=a.at&&b.at-a.at<=10000){
      const t=(at-a.at)/Math.max(1,b.at-a.at);
      v=(a[key]*(1-t)+b[key]*t)/peak;
    }
    const fill=Math.round(Math.min(1,Math.max(0,v*height-(height-y-1)))*12)/12;
    const bg=mix('#152840',fg,fill*(1-.44*y/height));
    if(spans.at(-1)?.bg===bg)spans.at(-1).text+=' ';
    else spans.push({x:x+i,text:' ',bg});
  }
  return spans;
}
function columns(cells,w){
  const spans=[];
  let x=3;
  for(const [size,value,right,sort,kind] of cells){
    if(size<=0)continue;
    const text=field(value,Math.min(size,Math.max(0,w-x)),right);
    if(x<w)spans.push({x,text,sort,kind});
    x+=size;
  }
  return spans;
}
export function pointer(u,x,y,wheel,send,double=false,now=Date.now()){
  if(wheel){
    u.click=null;
    if(!u.prompt&&!u.routeKeys&&!u.search&&!u.help&&!u.editor)
      for(let i=0;i<Math.min(100,Math.abs(wheel)*(u.step||1));i++)send(wheel<0?'up':'down');
    return;
  }
  const h=u.hits?.find(b=>y===b.y&&x>=b.x&&x<b.end);
  if(!h)return;
  // Pointer navigation never submits a route or edits a direct exception.
  if(u.routeKeys&&h.key!=='escape')return;
  if(h.key){
    u.click=null;
    if(['d','i','p','a','e','x','y'].includes(h.key))return;
    if(h.key==='return'&&u.page===4&&(u.editor||u.selected?.confirm))return;
    return send(h.key);
  }
  if(h.sort!=null){u.click=null;sortColumn(u,h.sort);return}
  if(h.index==null)return;
  const id=u.ids[h.index],last=u.click;
  u.index=h.index;u.selected=h.item;u.pin=id;u.click=null;
  if(u.page===4){
    if(h.item.menu||(h.item.action==='option'&&!h.item.confirm))return send('return');
    return;
  }
  if(u.history&&!h.item.expandable&&!h.item.parentKey)return;
  if(u.page===0&&(h.item.branch||h.item.expandable)&&x<3){
    if(!double)send('return');
    return;
  }
  const pair=last&&last.id===id&&y===last.y&&Math.abs(x-last.x)<=1&&now-last.at<=450;
  if(double||pair)return send('return');
  u.click={id,x,y,at:now};
}
const sorts=['速率','下载','上传','流量','连接','来源','应用','出口','路径','应用','域名','合计','上传','下载','来源','应用','出口','距今'];
const liveSorts=[0,1,2,3,4,5,6,7,8];
const connectionSorts=[0,1,2,3,5,6,7,8,9,10];
const historyAppSorts=[11,13,12,14,15,16];
const historyTrendSorts=[17,11,13,12];
const collator=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});
const missingText=x=>!x||x==='-'||x==='未知进程';
function sortColumn(u,column){
  if(u.history&&u.trend){
    u.trendAsc=u.trendSort===column?!u.trendAsc:column===17;
    u.trendSort=column;
  }else if(u.history){
    u.historyAsc=u.historySort===column?!u.historyAsc:column>=14;
    u.historySort=column;u.historySorted=true;
  }else{
    u.ascending=u.sort===column?!u.ascending:column>=5;
    u.sort=column;
  }
  u.pin=null;u.index=0;u.offset=0;
}
function compareTraffic(u,raw,self){
  const score=sortBy[u.sort];
  const direction=u.ascending?1:-1;
  const byText=r=>u.sort===9?r.app:u.sort===10?r.domain:u.sort===5?r.source:u.sort===6?(raw?r.endpoint:r.inbound?'-':r.app):
    u.sort===7?r.exit:flowPath(r,self);
  return (a,b)=>{
    if(score)return direction*(score(a)-score(b))||b.rx+b.tx-a.rx-a.tx;
    const x=byText(a),y=byText(b);
    return Number(missingText(x))-Number(missingText(y))||direction*collator.compare(x||'',y||'')||
      collator.compare(a.source,b.source)||collator.compare(a.app,b.app)||
      collator.compare(a.exit,b.exit)||collator.compare(a.endpoint||'',b.endpoint||'');
  };
}
function compareHistory(u){
  const sort=u.historySort??11,direction=(u.historyAsc??false)?1:-1;
  const numScore={11:r=>r.tx+r.rx,12:r=>r.tx,13:r=>r.rx}[sort];
  const byText=r=>sort===14?r.source:sort===15?(r.inbound?'-':r.app):r.exit;
  return (a,b)=>{
    if(numScore)return direction*(numScore(a)-numScore(b))||b.tx+b.rx-a.tx-a.rx||
      collator.compare(a.source,b.source)||collator.compare(a.app,b.app)||collator.compare(a.exit||'',b.exit||'');
    const x=byText(a),y=byText(b);
    return Number(missingText(x))-Number(missingText(y))||direction*collator.compare(x||'',y||'')||
      b.tx+b.rx-a.tx-a.rx||collator.compare(a.source,b.source)||collator.compare(a.app,b.app)||collator.compare(a.exit||'',b.exit||'');
  };
}
function compareTrend(u){
  const sort=u.trendSort??17,direction=(u.trendAsc??true)?1:-1;
  const numScore={11:r=>r.tx+r.rx,12:r=>r.tx,13:r=>r.rx,17:r=>r.delta}[sort]||(r=>r.delta);
  return (a,b)=>direction*(numScore(a)-numScore(b))||a.delta-b.delta;
}
const sortBy=[r=>r.up+r.down,r=>r.down,r=>r.up,r=>r.tx+r.rx,r=>r.count||0];
const tabs=['流量','出口','连接','路由表','设置'];
const pathColors={PROXY:'#72bdff',INBOUND:'#79eac0',RELAY:'#c7afff',DIRECT:'#edf4ff','-':'#a2b4cf'};
const transferInk={up:'#76b7b3',down:'#83abcd'};
// Keep the plot colors fixed. Only the download band has lower lightness.
const shareInk={up:transferInk.up,down:'#3b6b93'};
// Paint a one-eighth cell rule over the left edge of the first download
// cell. No extra column and no change to either direction's allocation.
function rateSegments(x,blocks,up,down){
  if(!blocks)return [];
  const tx=Math.round(blocks*up/(up+down)),rx=blocks-tx;
  const result=[];
  if(tx)result.push({x,text:' '.repeat(tx),bg:shareInk.up,kind:'sent'});
  if(rx)result.push({x:x+tx,text:(tx?'▏':' ')+' '.repeat(rx-1),bg:shareInk.down,
    fg:tx?'#0a1321':undefined,kind:'received'});
  return result;
}
export function uiState(){return {page:0,history:false,historyOpen:new Set(),pins:new Set(),index:0,days:1,trend:false,expanded:new Set(),sort:0,ascending:false,historySort:11,historyAsc:false,trendSort:17,trendAsc:true,query:'',offset:0}}
function reset(u,page){
  if(u.page===0||u.page===2){
    (u.sorting??={})[u.page]={sort:u.sort,ascending:u.ascending};
  }
  if(page===0||page===2)Object.assign(u,u.sorting?.[page]||{sort:0,ascending:false});
  Object.assign(u,{page,history:false,routeKeys:null,click:null,inspect:false,menu:null,parent:null,editor:null,index:0,offset:0,pin:null,group:null,search:false,query:'',help:false,selected:null});
}
const ask=(u,action,label,id)=>{u.prompt={action,label,id}};
function portPrompt(u,exe,target){
  const label=target.remove?'取消固定代理':target.kind.toUpperCase()+' :'+target.port+' / 失效阻断';
  ask(u,'port','重载转发  '+label+'  '+exe,{exe,...target});
}
const proxyExe=item=>!item?.inbound&&(item?.exe||((item?.originApp||item?.originFlow)&&item.app!=='-'?item.app+'.exe':''));
export function handle(u,ch,key,status,dispatch,writable=true){
  const k=key?.name||ch?.toLowerCase();
  if(u.prompt){
    if(k==='y'){dispatch(u.prompt);u.prompt=null}
    if(['escape','n'].includes(k))u.prompt=null;
    return;
  }
  if(u.routeKeys){
    const target=u.routeKeys;
    u.routeKeys=null;
    if(!writable||u.frozen)return;
    const exe=proxyExe(target);
    if(exe){
      if(k==='a'){
        if(target.system)portPrompt(u,exe,target.system);
        else {u.notice='未识别到已启用的本机系统代理';u.noticeUntil=Date.now()+3500}
        return;
      }
      if(k==='h'||k==='s'){
        const protocol=k==='h'?'http':'socks5';
        u.editor={kind:'port',protocol,exe,title:protocol.toUpperCase()+' 127.0.0.1 端口',text:''};return;
      }
      if(k==='x'&&target.bound){portPrompt(u,exe,{remove:true});return}
    }
    if(target.portOnly)return;
    if(k==='4'||k==='6'){
      const item=options(status).find(x=>x.key==='ip'+k);
      reset(u,4);
      u.index=options(status).findIndex(x=>x.key===item.key);
      return chooseOption(u,item,dispatch);
    }
    if(k==='d'||k==='i'){
      u.selected=target;
      return handle(u,k,{name:k},status,dispatch,writable);
    }
    return;
  }
  if(u.editor){
    const ed=u.editor;
    if(k==='escape')u.editor=null;
    else if(k==='backspace')ed.text=[...ed.text].slice(0,-1).join('');
    else if(k==='return'||k==='enter'){
      const value=ed.text.trim();
      if(value&&writable&&!u.frozen){
        if(ed.kind==='portApp'){
          const exe=/\.exe$/i.test(value)?value:value+'.exe';
          u.routeKeys={exe,portOnly:true,system:status.detail?.ports?.system,
            bound:status.detail?.ports?.rules?.some(r=>r.exe.toLowerCase()===exe.toLowerCase())};
        }else if(ed.kind==='port'){
          if(!/^[1-9]\d{0,4}$/.test(value)||Number(value)>65535){
            ed.title='有效端口 1–65535';return;
          }
          portPrompt(u,ed.exe,{kind:ed.protocol,port:Number(value)});
        }else ask(u,'exception','添加直连 '+value,{kind:ed.kind,value});
        u.editor=null;
      }
    }else if(ch&&!key?.ctrl&&!key?.meta&&!/[\x00-\x1f\x7f]/.test(ch))ed.text=(ed.text+ch).slice(0,100);
    return;
  }
  if(u.search){
    if(k==='escape'){u.query=u.before;u.search=false}
    else if(k==='return'||k==='enter')u.search=false;
    else if(k==='backspace')u.query=[...u.query].slice(0,-1).join('');
    else if(ch&&!key?.ctrl&&!key?.meta&&!/[\x00-\x1f\x7f]/.test(ch))u.query=(u.query+ch).slice(0,80);
    u.index=0;u.pin=null;
    return;
  }
  if(ch==='?'||k==='f1'){u.help=!u.help;return}
  if(u.help){if(k==='escape')u.help=false;return}
  if(k==='escape'){
    if(u.inspect){u.inspect=false;return}
    if(u.query){u.query='';u.index=0;u.pin=null}
    else if(u.menu)back(u);
    else if(u.frozen)u.frozen=null;
    else reset(u,0);
    return;
  }
  if(u.page===4&&k==='left'&&u.menu){back(u);return}
  if(k==='space'||ch===' '){u.frozen=u.frozen?null:status;return}
  if(k==='tab'||/^[1-5]$/.test(ch)){reset(u,k==='tab'?(u.page+(key?.shift?4:1))%5:+ch-1);return}
  if(u.page===0&&['h','history','realtime'].includes(k)){
    const history=k==='h'?!u.history:k==='history';
    if(u.history!==history){
      const pos={pin:u.pin,index:u.index,offset:u.offset,query:u.query};
      if(!u.history)u.livePosition=pos;
      reset(u,0);
      if(!history&&u.livePosition)Object.assign(u,u.livePosition);
      Object.assign(u,{history});
    }
    return;
  }
  if(ch==='/'||k==='f3'){u.search=true;u.before=u.query;return}
  if(u.history&&(k==='left'||k==='right'||k==='t'||k.startsWith('period'))){
    const dates=[1,7,30];
    if(k==='t')u.trend=!u.trend;
    else if(k.startsWith('period'))u.days=Number(k.slice(6));
    else u.days=dates[(dates.indexOf(u.days)+(k==='left'?2:1))%3];
    u.index=0;u.offset=0;u.pin=null;return;
  }
  if(u.history&&k==='s'){
    const order=u.trend?historyTrendSorts:historyAppSorts;
    const cur=u.trend?(u.trendSort??17):(u.historySort??11);
    sortColumn(u,order[(order.indexOf(cur)+1)%order.length]);return;
  }
  if(!u.history&&k==='s'&&(u.page===0||u.page===2)){
    const order=u.page===0?liveSorts:connectionSorts;
    sortColumn(u,order[(order.indexOf(u.sort)+1)%order.length]);return;
  }
  const step={up:-1,down:1,pageup:-u.height,pagedown:u.height,home:-1e7,end:1e7}[k];
  if(typeof step==='number'){
    u.index=Math.max(0,Math.min(u.index+step,u.count-1));
    u.pin=u.ids?.[u.index];u.selected=u.items?.[u.index];return;
  }
  const item=u.selected;
  if(item?.gap&&!u.history&&['left','return'].includes(k)){
    u.expanded.delete(item.parentKey);u.pin=item.parentKey;return;
  }
  if(k==='f'&&item&&[0,2].includes(u.page)&&!(u.history&&u.trend)){
    const id=keyOf(item);
    if(id==null)return;
    if(!u.pins.delete(id)){
      if(u.pins.size>=512)u.pins.delete(u.pins.values().next().value);
      u.pins.add(id);
    }
    u.pin=id;u.offset=0;return;
  }
  if(u.history){
    if(!u.trend&&k==='return'&&(item?.expandable||item?.parentKey)){
      const key=item.parentKey||item.key;
      if(u.historyOpen.has(key))u.historyOpen.delete(key);
      else u.historyOpen.add(key);
      u.pin=key;
    }
    return;
  }
  if(k==='o'&&u.page===0&&item?.proxyRoot&&writable&&!u.frozen&&!status.pool?.origins){
    ask(u,'option','展开时读取本机代理进程与 TCP 计量',{key:'origins',value:true});return;
  }
  if(k==='p'&&[0,2,3].includes(u.page)&&writable&&!u.frozen&&!status.pool?.relayOnly){
    const exe=proxyExe(item);
    u.routeKeys={...item,system:status.detail?.ports?.system,
      bound:!!exe&&status.detail?.ports?.rules?.some(r=>r.exe.toLowerCase()===exe.toLowerCase())};return;
  }
  if(u.page===0&&item&&['left','right','return'].includes(k)&&(item.branch||k==='left')){
    const key=k==='left'&&!item.open?item.parentKey||item.key:item.key;
    if(k==='left'||k==='return'&&u.expanded.has(key))u.expanded.delete(key);
    else u.expanded.add(key);
    u.inspect=false;u.pin=key;return;
  }
  if((k==='return'||k==='right'&&u.page===4)&&item){
    if(u.page===2||u.page===3||item.child){u.inspect=!u.inspect;return}
    if(u.page===1){reset(u,0);u.query=item.alias;return}
    if(u.page===4&&writable&&!u.frozen)return chooseOption(u,item,dispatch);
  }
  if(!writable||u.frozen)return;
  const p=status.pool||{};
  if(k==='r')dispatch({action:'probe'});
  if(k==='x')ask(u,'clear','清除本机全部网络的 TCP 路径历史与回退缓存');
  if(p.relayOnly)return;
  if(k==='d'&&(u.page===0||u.page===2)&&!item?.inbound&&item?.exe){
    const remove=status.exceptions?.apps?.includes(item.exe);
    ask(u,'exception',(remove?'取消进程直连 ':'进程直连 ')+item.exe,{kind:'app',value:item.exe,remove});
  }
  if(k==='i'&&(u.page===2||u.page===3||item?.child)&&!item?.inbound&&item?.address){
    const ip=item.address;
    const remove=status.exceptions?.nets?.includes(ip+(ip.includes(':')?'/128':'/32'));
    ask(u,'exception',(remove?'取消地址直连 ':'地址直连 ')+ip,{kind:'net',value:ip,remove});
  }
  if(k==='a')ask(u,'reset','恢复自动选路并启用所有已暂停的出口');
  if(k==='e'&&u.page===1&&item?.alias&&item.alias!==status.self)
    ask(u,'pause','暂停使用出口 '+item.alias,item.alias);
}
function exitList(s){
  const routes=s.routes||[],p=s.pool||{};
  const alias=name=>name==='local'?s.self:name.split('@')[0];
  const ids=new Set([s.self,...routes.map(x=>alias(x.name))]);
  return [...ids].map(id=>{
    const candidates=routes.filter(r=>alias(r.name)===id);
    const best=(names,v6)=>candidates.find(x=>names?.includes(x.name))||candidates.find(x=>v6?x.v6:x.ms);
    const four=best(p.v4),six=best(p.v6,true);
    const path=x=>!x?'-':x.name==='local'?'本机':x.name.endsWith('@lan')?'LAN':'TS';
    const via=(r,names)=>r?path(r)+(names?.includes(r.name)?' *':''):'-';
    const host=s.devices?.find(x=>x.name===id)?.host||'-';
    const r=s.records[id]||{};
    const age=r.time?Math.max(0,new Date(s.at).getTime()-r.time):Infinity;
    const native=id===s.self?four:age<16000?r.rows?.find(x=>x.name===id):null;
    const own=native?.ms>0?native.ms+'ms':'-';
    const gap=id!==s.self&&native?.ms>0&&four?.ms>=1800&&four.ms>=native.ms*2;
    return {id,host,alias:id,own,gap,v4:via(four,p.v4),v6:via(six,p.v6),ms:four?.ms?four.ms+'ms':'-',
      ok:four?four.ok+'/'+four.all:'-',same:p.same?.includes(id),leader:s.controller===id,
      count:r.connections,up:r.up,down:r.down,age:Number.isFinite(age)?Math.round(age/1000)+'s':'-'};
  });
}
// Path is observational. A local policy can be changed while older sessions
// are still open, so an exception list cannot tell us which exit they used.
// A path cell can have several independent labels. Keep ANSI out of the
// view model so sorting, pointer coordinates and plain text use the same widths.
const pathInk=new Map(Object.entries(pathColors).flatMap(([word,fg])=>[[word,fg],[word[0],fg]]));
function pathSpans(text,x){
  const spans=[];
  for(const token of text.split(/(\b(?:DIRECT|RELAY|PROXY|INBOUND|[DRPI])\b|-)/)){
    if(!token)continue;
    spans.push({x,text:token,fg:pathInk.get(token)||(token===','?'#a2b4cf':undefined)});
    x+=width(token);
  }
  return spans;
}
export function flowPath(row,self){
  if(row.other)return row.gap&&row.app!=='Unassigned'?'~':'-';
  if(row.inbound)return 'INBOUND';
  if(row.forced||row.originApp||row.originFlow||row.proxyRoot||proxyApp(row.app))return 'PROXY';
  if(row.exits?.length){
    const paths=[];
    const exits=row.exits;
    if(exits.some(x=>x&&x!=='-'&&x!==self))paths.push('RELAY');
    if(exits.includes(self))paths.push('DIRECT');
    if(exits.includes('-'))paths.push('-');
    return paths.length>1?paths.map(x=>x[0]).join(','):paths[0]||'-';
  }
  if(row.expandable)return '-';
  if(!row.exit||row.exit==='-')return '-';
  return row.exit===self?'DIRECT':'RELAY';
}
// The proxy is the first hop. Only the egress spans change as matching
// information arrives. Never infer a common exit for a multiplexed socket.
function paintExit(cells,r,self){
  const i=cells.findIndex(c=>c.kind==='exit');
  if(i<0||r.inbound||r.other||r.forced&&!r.originFlow)return;
  const cell=cells[i],spans=[];
  let x=cell.x,left=width(cell.text)-1;
  function put(value,fg,max=left){
    if(left<=0)return;
    const text=field(value,Math.min(max,width(value),left)).trimEnd();
    spans.push({...cell,x,text,fg});
    x+=width(text);left-=width(text);
  }
  const proxy=r.originApp||r.originFlow?r.proxy:'';
  const names=r.originApp?[...new Set(r.flows.filter(f=>f.resolved).map(f=>f.exit))].sort():r.originFlow&&!r.resolved?[]:r.exits||[r.exit];
  if(r.hint&&!names.length)names.push(r.hint);
  if(proxy){
    put(proxy,pathColors.PROXY,names.length?Math.max(3,left-1-width(names[0])-Number(!!(r.hint||r.inferred))):left);
    if(names.length)put('→',pathColors.PROXY);
  }
  for(const [index,name] of names.entries()){
    if(!name||left<1)break;
    if(index){
      if(left<3){put('+','#a2b4cf');break}
      put('/','#a2b4cf');
    }
    put(name,pathColors[name===self?'DIRECT':name==='-'?'-':'RELAY']);
    if(r.hint||r.inferred)put('*','#a2b4cf');
  }
  if(spans.length)cells.splice(i,1,...spans);
}
const displayName=s=>s==='未知进程'?'Unknown':['未列出','其他'].includes(s)?'Other':s;
function decorate(r,u){
  const observed=r.host;
  const hints=observed||r.inbound?[]:r.names?.length?r.names:u.lookup?.(r.address)||[];
  const domain=observed||(!hints.length?'-':'~'+hints[0]+(hints.length>1?' +'+(hints.length-1):''));
  const domains=observed?'握手 '+observed:hints.length?(r.names?.length?'同目标历史 ':'DNS 候选 ')+hints.join(', '):'域名未知';
  return {...r,domain,domains};
}
// Parent rows add existing per-exit counters only once. Child rows are a
// breakdown, never another contribution to the header or time series.
export function historyRows(groups,u,rest){
  const families=new Map(),rows=[];
  for(const r of groups){
    const key=JSON.stringify([r.source,r.app,!!r.inbound]);
    const g=families.get(key)||{source:r.source,app:r.app,inbound:r.inbound,key,tx:0,rx:0,parts:[]};
    g.tx+=r.tx;g.rx+=r.rx;g.parts.push(r);families.set(key,g);
  }
  for(const g of families.values())g.exit=g.parts.length>1?g.parts.map(r=>r.exit).sort(collator.compare).join('/'):g.parts[0].exit;
  const q=u.query.trim().toLowerCase();
  if(rest&&rest.tx+rest.rx>0)families.set(rest.key,rest);
  const cmp=compareHistory(u);
  const defaultOrder=!u.historySorted&&(u.historySort??11)===11&&!(u.historyAsc??false);
  // In the initial application overview the NIC reconciliation remains
  // a footer. Explicit sorts include it, and favorites always win.
  const parentCmp=defaultOrder?(a,b)=>Number(!!a.other)-Number(!!b.other)||
    Number(proxyApp(b.app))-Number(proxyApp(a.app))||cmp(a,b):cmp;
  for(const g of pinned([...families.values()],u,parentCmp)){
    const {parts,...row}=g;
    if(g.other){
      const full='nic other'.includes(q);
      const visible=parts.filter(r=>full||r.app.toLowerCase().includes(q));
      if(!visible.length)continue;
      const open=u.historyOpen.has(g.key)||!full;
      rows.push({...row,expandable:true,open});
      if(open)rows.push(...pinned(visible,u,defaultOrder?null:cmp));
      continue;
    }
    const expandable=parts.length>1;
    const matched=[g.source,g.app].join(' ').toLowerCase().includes(q);
    const visible=matched?parts:parts.filter(r=>r.exit.toLowerCase().includes(q));
    if(!visible.length)continue;
    const open=expandable&&(u.historyOpen.has(g.key)||!matched);
    rows.push({...row,expandable,open});
    if(open)for(const r of pinned(visible.map(r=>({...r,key:JSON.stringify([g.key,r.exit])})),u,cmp))rows.push({...r,child:true,key:JSON.stringify([g.key,r.exit]),parentKey:g.key});
  }
  return rows;
}
// A link-layer gap is not a connection. Do not assign it to an application.
function difference(nic,app,up,down,groups=[]){
  const live=up==='up';
  const base={source:'NIC',app:'Other',key:'nic:other',other:true,exit:'-',count:0,tx:0,rx:0,up:0,down:0};
  const parts=['Tailscale','TUN','Unassigned'].map(name=>({
    ...base,source:'',app:name,key:base.key+':'+name,child:true,parentKey:base.key,gap:true,
    seen:groups.find(g=>g.app===name)
  }));
  for(const [rate,key] of [[up,'tx'],[down,'rx']]){
    let left=Math.max(0,(nic?.[rate]||0)-(app?.[rate]||0));
    base[rate]=left;
    for(const part of parts){
      // A time window's net gap can be smaller than the sum of tick gaps.
      // Keep subrows bounded by the parent's per-direction amount.
      part[rate]=part.app==='Unassigned'?left:Math.min(left,part.seen?.[rate]||0);
      left-=part[rate];
      if(live){
        part[key]=part.seen?.[key]||0;
        base[key]+=part[key];
      }
    }
  }
  const format=x=>live?rate(x):bytes(x);
  const pair=v=>format(v?.[up]||0)+' / '+format(v?.[down]||0);
  base.note='网卡 '+pair(nic)+'   已归属 '+pair(app)+'   差额 '+pair(base)+'   Enter 分解';
  parts[0].note=(live?'Tailscale '+pair(nic?.mesh)+'    ':'')+'估算隧道余量，扣除已归属的直连 TCP 和对端转发，含 UDP 与封装';
  parts[1].note=(live?'TUN '+pair(nic?.tun)+'    ':'')+'估算虚拟网卡与活跃连接的差额，含采样间结束的连接及协议开销';
  parts[2].note='剩余差额，可能含其他 UDP、短连接、重传或采样时差。没有可靠的进程归属'+(live?'':'，含旧版无分解数据的时段');
  return {...base,parts};
}
function dataRows(s,u,w){
  const raw=u.page===2,cache=u.page===3,history=u.history;
  let items,title,format,detail;
  if(raw){
    items=(s.detail?.raw||[]).map(r=>decorate(r,u));
    if(s.pool?.idle===false)items=items.filter(r=>r.up+r.down>0);
    pinned(items,u,compareTraffic(u,true,s.self));
    const src=w>=90?11:0,via=w>=76?10:0,ip=w>=139?34:w>=64?23:18;
    const size=w>=69?9:0,protocol=w>=74?6:0,app=w>=108?14:0;
    const domain=Math.max(6,w-3-src-via-ip-size*2-protocol-app);
    const line=(a,b,c,d,e,f,g,h)=>columns([[src,a,false,5,'source'],[app,b,false,9,'app'],
      [domain,c,false,10,'domain'],[ip,d,false,6,'ip'],[via,e,false,7,'exit'],[protocol,f],[size,g,true,2],[size,h,true,1]],w);
    title=line('来源','应用','域名','目标 IP:端口','出口','协议','上传/s','下载/s');
    format=r=>line(r.source,displayName(r.app),r.domain,r.endpoint,r.exit,r.net.toUpperCase(),r.warming?'-':bytes(r.up),r.warming?'-':bytes(r.down));
    detail=r=>r.endpoint+'  '+r.domains+'    '+r.app+'  '+r.net.toUpperCase()+'  '+r.age+'s'+(r.native?(r.overlay?'   Tailscale  PID ':'   DIRECT  PID ')+r.pid:r.forced?'   PROXY :'+r.egressPort:'');
  }else if(cache){
    items=(s.detail?.routes||s.web?.table||[]).map(r=>decorate({...r,endpoint:r.endpoint||'#'+r.id+':'+r.port},u));
    const bad=w>=85?14:0,via=w>=52?14:0,ip=w>=146?43:23,ttl=w>=75?9:0;
    const count=w>=100?12:0,ms=w>=111?9:0;
    const domain=Math.max(6,w-3-ip-bad-via-ttl-count-ms);
    const line=(a,b,c,d,e,f,g)=>columns([[domain,a],[ip,b,false,null,'ip'],[via,c],[bad,d],[count,e,true],[ms,f,true],[ttl,g,true]],w);
    title=line('域名线索','目标 IP:端口','最近成功','冷却出口','成功/失败','首响 ms','冷却');
    format=r=>line(r.domain,r.endpoint,r.via,r.bad.join(', ')||'-',r.ok==null?'-':r.ok+'/'+r.fail,r.ms||'-',r.ttl?r.ttl+'s':'-');
    detail=r=>r.endpoint+'   '+r.domains+'   #'+r.id+'   '+(r.paths?.map(x=>x.name+' '+x.ok+'/'+x.fail+' '+(x.ms||'-')+'ms').join('   ')||r.bad.join(', ')+' -> '+r.via);
  }else if(history){
    const stats=s.detail?.usage?.[u.days];
    const trend=u.trend;
    const physical=s.detail?.physical?.[u.days];
    const series=physical?.covered?physical:stats;
    const rest=difference(physical?.covered?physical.all:null,stats?.all,'tx','rx',s.detail?.breakdown?.[u.days]?.groups);
    items=trend?(series?.bins||[]).map((bin,i,a)=>{
      const delta=a.length-1-i;
      const name=delta+(u.days===1?'h':'d');
      return {...bin,delta,key:name,source:name,app:'',exit:''};
    }).sort(compareTrend(u)):historyRows(stats?.groups||[],u,rest);
    const n=w>=66?11:8,src=trend?9:w>=60?13:0,exit=!trend&&w>=84?14:0,share=w>=75?9:0;
    const app=Math.max(6,w-3-src-exit-n*3-share);
    const line=(a,b,c,d,e,f,g)=>columns([
      [src,a,false,trend?17:14],[app,b,false,trend?11:15],[exit,c,false,trend?null:16],
      [n,d,true,12],[n,e,true,13],[n,f,true,11,'total'],[share,g,true,11]
    ],w);
    title=line(trend?'距今':'来源',trend?(series===physical&&physical?'网卡流量':'路由流量'):'应用',trend?'':'出口','上传','下载','合计','占比');
    const activeSort=trend?(u.trendSort??17):(u.historySort??11);
    const activeAsc=trend?(u.trendAsc??true):(u.historyAsc??false);
    for(const cell of title){
      if(cell.sort!==activeSort||(activeSort===11&&cell.kind!=='total'))continue;
      const cellWidth=width(cell.text);
      cell.text=field(cell.text.trim()+(activeAsc?' ^':' v'),cellWidth,[11,12,13].includes(cell.sort));
      cell.fg='#d1e4f4';
    }
    const max=Math.max(1,...items.map(x=>x.tx+x.rx));
    format=r=>{
      const total=r.tx+r.rx;
      const totalBytes=trend?series.all:stats?.all||{tx:0,rx:0};
      const pct=100*total/Math.max(1,totalBytes.tx+totalBytes.rx+(trend?0:rest.tx+rest.rx));
      const spans=line(r.child?'':displayName(r.source),r.gap?(r.app==='Unassigned'?'  ':'  ~')+r.app:r.child?'  / '+r.exit:displayName(r.app),r.child?'':r.exit,bytes(r.tx),bytes(r.rx),bytes(total),pct.toFixed(1)+'%');
      if(!trend&&!r.child&&proxyApp(r.app))spans[src?1:0].bold=true;
      if(trend){
        const bar=spans[1];
        if(!bar)return spans;
        bar.text=' '.repeat(Math.round((app-1)*total/max));bar.bg='#2783a6';
      }
      return spans;
    };
    detail=r=>r.other?r.note:(trend?'距今 '+r.key:r.source+' / '+r.app+' -> '+r.exit)+'     上传 '+bytes(r.tx)+'   下载 '+bytes(r.rx)+'   合计 '+bytes(r.tx+r.rx);
  }
  const q=u.query.trim().toLowerCase();
  if(q&&(!history||u.trend))items=items.filter(r=>[r.source,r.app,r.proxy,r.port,r.exit,r.net,r.endpoint,r.domains,r.bad,r.via,r.id].join(' ').toLowerCase().includes(q));
  return {items,title,format,detail};
}
function trafficTabs(s,u,w,add,hit){
  const spans=[];
  let x=1;
  for(const [label,key,active] of [['  实时  ','realtime',!u.history],[' H 历史 ','history',u.history]]){
    if(x+width(label)>w)break;
    hit(x,x+width(label),key);
    spans.push({x,text:label,bg:active?'#334c66':'#142236',fg:active?'#ffffff':'#a6bad1'});
    x+=width(label)+1;
  }
  const physical=s.detail?.physical?.[1];
  const day=physical?.covered?physical:s.detail?.usage?.[1];
  if(day&&w>=58&&!u.history){
    const sum=day.all;
    const txt=(day===physical?'网卡 ':'路由 ')+'24h    上传 '+bytes(sum.tx)+'    下载 '+bytes(sum.rx);
    if(x+width(txt)+2<w)spans.push({x:w-width(txt)-1,text:txt,fg:'#a6bfdb'});
  }
  add('',96,undefined,spans);
}
function historyHeader(s,u,w,add,hit){
  const usage=s.detail?.usage;
  const stat=usage?.[u.days];
  const spans=[];
  let pos=1;
  for(const d of [1,7,30]){
    hit(pos,pos+8,'period'+d);
    spans.push({x:pos,text:d===1?'  24h   ':d===7?'   7d   ':'  30d   ',bg:d===u.days?'#344e69':'#192638'});pos+=9;
  }
  if(w>=41){hit(pos,pos+11,'t');spans.push({x:pos,text:u.trend?' T 按应用 ':' T 按时间 ',bg:'#263b51'})}
  add('',96,undefined,spans);
  const fmt=x=>'上传 '+bytes(x.tx)+'   下载 '+bytes(x.rx);
  const nic=s.detail?.physical?.[u.days];
  if(nic?.covered)add('网卡合计 '+bytes(nic.all.tx+nic.all.rx)+'    '+fmt(nic.all)+'    已采样 '+(nic.covered/3600000).toFixed(2)+' h',92);
  if(!stat)return;
  add('应用合计 '+bytes(stat.all.tx+stat.all.rx)+'    '+fmt(stat.all)+'    已采样 '+(stat.covered/3600000).toFixed(2)+' h',92);
  add('本机 '+fmt(stat.local)+'    转入 '+fmt(stat.peer),97);
  add(usage.warning||'含网卡直连 TCP / Other 为网卡未归属差额 / 旧记录不补算',usage.warning?93:90);
}
function rowsFor(s,u,w,writable){
  if(u.history||[2,3].includes(u.page))return dataRows(s,u,w);
  const p={...defaults,...s.pool},t=s.traffic?.all;
  const long=w>=100,wide=w>=120;
  const traffic=u.page===0;
  let items=[],title='',format,detail;
  if(traffic){
    const pathWidth=w>=85?9:0;
    items=[...s.detail?.groups||[]];
    u.meterOn=!!p.origins;
    u.portRules=s.detail?.ports?.rules;
    const owners=new Set((u.portRules||[]).map(r=>r.app?.toLowerCase()).filter(Boolean));
    const isProxy=r=>!r.inbound&&(proxyApp(r.app)||owners.has(r.app.toLowerCase()));
    if(!p.idle)items=items.filter(x=>x.up+x.down>0||isProxy(x));
    const rest=difference(s.traffic?.nic?.ready&&s.detail?s.traffic.nic:null,t,'up','down',s.traffic?.gaps);
    const compare=compareTraffic(u,false,s.self);
    u.truncated=!!(s.traffic?.native?.capped||s.traffic?.groupCount>s.detail?.groups?.length||s.detail?.raw?.length>=2048);
    items=pinned(roots(items,isProxy),u,(a,b)=>Number(b.proxyRoot)-Number(a.proxyRoot)||compare(a,b));
    if(rest.up+rest.down>0||u.expanded.has(rest.key)&&s.traffic?.nic?.ready)items.push(rest);
    items=tree(items,s.detail?.raw||[],u,p.idle,decorate,compare,flowPath);
    const share=w>=88?Math.min(29,Math.floor(w*.16)):0; // Keep both rates visible when space is tight.
    const sizes=w>=72?9:7,src=w>=111?14:w>=66?10:0,exit=w>=145?24:w>=130?19:w>=111?14:10;
    const count=w>=55?6:0,volume=w>=77&&!(w>=88&&w<97)?9:0,rx=w>=106?10:0;
    const label=Math.max(4,w-3-src-exit-count-2*sizes-volume-rx-share-pathWidth);
    const layout=(owner,app,via,n,up,down,total,download,bar,path='')=>columns([
      [src,owner,false,5],[label,field(app,Math.max(1,label-1)),false,6,'app'],[pathWidth,path,false,8,'path'],[exit,via,false,7,'exit'],[count,n,true,4],
      [sizes,up,true,2],[sizes,down,true,1],[share,bar,false,0,'share'],[volume,total,true,3],[rx,download,true,3]
    ],w);
    const sum=Math.max(0,(t?.up||0)+(t?.down||0)+rest.up+rest.down);
    const limit=p.barFloor?scaleLimit(sum,p.barFloor):Math.max(1,sum);
    const header=layout('来源','应用','出口','连接','上传/s','下载/s',rx?'已上传':'总量','已下载','  占比'+(p.barFloor?' '+axis(limit):''),'路径');
    for(const cell of header){
      if(cell.sort!==u.sort)continue;
      const n=width(cell.text);
      const value=(cell.sort===0?'  ':'')+cell.text.trim()+(u.ascending?' ^':' v');
      cell.text=field(value,n,[1,2,3,4].includes(cell.sort));
      cell.fg='#d1e4f4';
    }
    title=header;
    format=r=>{
      const blank=r.warming||r.count&&r.missing===r.count;
      const up=blank?'-':bytes(r.up),down=blank?'-':bytes(r.down);
      const hideTotal=r.other&&!s.traffic?.gaps||r.unknown||r.count&&r.missing===r.count;
      const tx=hideTotal?'-':bytes(rx?r.tx:r.tx+r.rx),dn=hideTotal?'-':bytes(r.rx);
      let line;
      if(r.child&&!r.branch&&!r.gap){
        const room=w-3-2*sizes-volume-rx-share;
        const net=room>=39?7:0,ip=Math.min(23,room-net-7);
        const domain=room-net-ip;
        const label=r.originFlow?'  :'+r.srcPort+' -> ':'  '+r.domain;
        const split=r.originFlow&&domain>width(label)+3;
        const leg=split?width(label):domain;
        line=columns([[net,'  '+r.net.toUpperCase()],[leg,label,false,null,'domain'],[domain-leg,'',false,null,'exit'],
          [ip,r.endpoint,false,null,'ip'],[sizes,up,true],[sizes,down,true],
          [share,'',false,null,'share'],[volume,tx,true],[rx,dn,true]],w);
      }else{
        line=layout(r.branch&&r.child?' '+r.source:r.source,r.inbound?'-':(r.child?'  ':'')+displayName(r.app),r.exit,r.other?'-':r.count,
          up,down,tx,dn,'',flowPath(r,s.self));
      }
      if(r.proxyRoot){const cell=line.find(c=>c.kind==='app');if(cell)cell.bold=true}
      if(share){
        const index=line.findIndex(c=>c.kind==='share');
        const left=line[index].x,size=share-8,x=left+7;
        const denominator=sum;
        const fraction=denominator?(r.up+r.down)/denominator:0;
        const value=r.up+r.down;
        const blocks=r.warming?0:Math.min(size,Math.round(size*value/limit));
        const bars=[{x:left,text:num(r.warming?'-':Math.round(fraction*100)+'%',6)},
          ...rateSegments(x,blocks,r.up,r.down)];
        if(size>blocks)bars.push({x:x+blocks,text:' '.repeat(size-blocks),bg:'#21364e'});
        line.splice(index,1,...bars);
      }
      return line;
    };
    detail=r=>r.other?r.note:r.originApp||r.originFlow?r.app+(r.pids?.length||r.pid?'  PID '+(r.pids?.join(',')||r.pid):'')+'   '+(r.originFlow?':'+r.srcPort+' -> '+r.endpoint:r.count+' 条本机 TCP')+
      (r.unknown?'   计数器不可用':r.hint?'   '+r.proxy+' → '+r.hint+'*   代理仅观察到一个出口，未逐连接确认':r.warming?'   采样中':r.confirmed>0&&!r.resolved?'   '+r.confirmed+'/'+r.count+' 已确定出口':r.resolved?'   '+r.proxy+' → '+r.exit+(r.inferred?'   单一出口推断':'   TCP 套接字匹配'):'   '+r.proxy+'   暂无法确认出口'):
      r.proxyRoot&&r.open?proxyHint(u.origins,r,u.meterOn):r.child&&!r.branch?r.endpoint+'    '+r.domains+'   '+r.net.toUpperCase()+'   '+r.age+'s'+(r.native?(r.overlay?'   Tailscale  PID ':'   DIRECT   PID ')+r.pid:''):
      flowPath(r,s.self)+'   '+r.source+' / '+(r.inbound?'-':r.app)+'   ->   '+r.exit+'     TCP '+r.tcp+'   UDP '+r.udp+'     '+bytes(r.tx)+' UP  '+bytes(r.rx)+' DN'+(r.native?'    网卡直连 '+r.native:'')+(r.overlay?'    Tailscale '+r.overlay:'')+(r.missing?'    未计量 '+r.missing:'');
  }else if(u.page===1){
    items=exitList(s);
    const rates=w>=106;
    const line=(a,b,c,d,e,f,g,h,i,j,k)=>w<65?field(a,Math.min(12,Math.max(6,w-33)))+field(c,7)+field(d,7)+num(e,8)+num(f,8):
      field(a,13)+(w>=90?field(b,w-72-(rates?18:0)):'')+field(c,9)+field(d,9)+num(e,8)+num(f,8)+num(g,8)+
      (rates?num(h,9)+num(i,9):'')+(w>=72?num(j,7):'')+num(k,7);
    title=line('出口','计算机','IPv4','IPv6','全程','自测','HTTPS','上传/s','下载/s','连接','心跳');
    format=r=>line(r.alias,r.host,r.v4,r.v6,r.ms,r.own,r.ok,bytes(r.up),bytes(r.down),r.count??'-',r.age);
    detail=r=>(r.gap?'全程明显偏慢，检查接入和隧道   ':'')+r.host+'   '+(r.leader?'协调端   ':'')+(r.same?'同网关   ':'')+
      '全程 '+r.ms+' / 出口自测 '+r.own+'   TS 组网   LAN 有线';
  }else{
    const current=options(s);
    if(u.menu){
      const menu=current.find(x=>x.key===u.menu.key);
      if(menu)u.menu=menu;
    }
    items=u.menu?.menu||current;
    const left=Math.max(12,Math.min(u.menu?45:27,Math.floor((w-3)*.43)));
    const mid=Math.min(28,Math.max(10,w-left-4));
    const formatSetting=(a,b,c)=>columns([[left,a],[mid,b],[w-left-mid-3,c]],w);
    title=formatSetting(u.menu?'可选值':'项目',u.menu?'状态':'当前设置','说明');
    format=r=>u.menu?formatSetting(r.value,r.current?'已选择':'',r.hint):formatSetting(r.title,r.value,r.hint);
    detail=r=>!writable?'只读窗口':u.menu?r.value+'   '+r.hint:r.hint;
  }
  const q=u.query.trim().toLowerCase();
  if(q&&u.page!==0)items=items.filter(r=>[String(Array.isArray(title)?format(r).map(x=>x.text).join(' '):format(r)),detail(r),r.app,r.exit,r.source].join(' ').toLowerCase().includes(q));
  return {items,format,title,detail};
}

function proxyHint(data,r,enabled){
  if(!enabled)return '代理来源计量已关闭，按 O 启用。上游连接可在 3 连接中查看';
  if(!data)return '正在启动本机代理计量';
  if(data.state!=='ok')return ({off:'系统代理未开启',unsupported:'仅支持手动回环代理'})[data.state]||'入口计量暂不可用';
  if(!r.clients)return '未匹配到该代理的本机 TCP 客户端，检查系统代理设置或空闲过滤';
  return r.app+' → '+r.exit+'    已匹配 '+(r.clients-r.unresolved)+' 个应用    占比按整机上下行计算'+
    (r.unresolved?'    PROXY '+r.unresolved+' 个应用待确认':'')+(data.capped?'    已达采样上限':'');
}
const help=[
  '鼠标     单击选择，双击行或点 > 展开，点击表头排序，滚轮浏览',
  '导航     1 流量    2 出口    3 连接    4 路由表    5 设置    Tab 切页',
  '流量     H 历史    F 固定 / 取消固定    历史中左右切换周期    T 应用 / 时间',
  '历史     Enter 展开应用的出口分布    S 或点击列头排序    设置可启用代理统计',
  '路径     双击查看明细    P 路径设置    4 / 6 选择地址族    Y 确认',
  '代理     P 后按 A 固定系统端口    H HTTP    S SOCKS5    X 撤销    仅受管新连接',
  '排序     点击列名切换升序 / 降序，来源、应用和出口使用名称排序',
  '定位     UP DN 选择    PgUp / PgDn 翻页    Home / End 首尾',
  '查询     / 实时过滤    Enter 保留过滤    Esc 清除或返回',
  '查看     Enter 展开所选组    S 排序    空格冻结画面，转发继续',
  '出口     E 暂停出口    A 恢复分流    R 重新检测    5 路由设置',
  '直连     D 设置本机进程直连    I 设置连接目标直连    设置页管理规则',
  '路由     X 清除 TCP 路径历史与回退表    Y 确认操作    Esc 取消',
  '路径     DIRECT 本机直出    RELAY 对端出口    INBOUND 对端转入    PROXY 经本机代理',
  '多路径   R 转发    D 直连    * 代理单出口推断    青色上传，蓝色下载',
  '网卡     含直连。Other 是网卡未归属的差额，代理子项不重复计入合计。',
  '速率     按存活连接采样。瞬时短连接可能漏计，- 表示出口不确定。',
  '退出     Ctrl+C 后按 Y    ? 关闭帮助'
];
export function dashboard(status,u,w,h,writable=true,now=Date.now()){
  const s=u.frozen||status,lines=[];
  const add=(text,col=37,bg,spans)=>lines.push({text:clip(' '+text,w),col,bg,spans});
  const me=s.records[s.self],p={...defaults,...s.pool},t=s.traffic;
  u.step=p.wheel;u.self=s.self;
  const card=t?.nic?.ready?t.nic:null;
  const all=t?.all||me,peer=t?.peer,out=t?.out;
  const label=key=>{
    const selected=(p[key]||[]).map(x=>x==='local'?s.self:x).join(' ')||'-';
    const policy=key==='v4'?p.ip4:p.ip6;
    const reason=(key==='v4'?p.reason4:p.reason6)||'';
    if(policy?.mode==='fixed')return modeText(policy,s.self)+(reason?' / '+reason+(reason==='阻断'?'':' '+selected):'');
    return policy?.mode==='whole'?'整机 '+selected:selected;
  };
  const mode=!me.tun?'MEASURE':p.relayOnly?'有线应急':({auto:'按目标分流',whole:'整机自动',mixed:'独立选路',fixed:'固定出口'})[p.mode]||'按目标分流';
  u.hits=[];
  const hit=(x,end,key,y=lines.length)=>{if(end<=w)u.hits.push({x,end,key,y})};
  const tabSpans=[];
  let left=1;
  tabs.forEach((tab,i)=>{
    const text=(w<49?'':' ')+(i+1)+(w<49?'':' ')+tab+' ';
    if(left+width(text)>w)return;
    hit(left,left+width(text),String(i+1));
    tabSpans.push({x:left,text,bg:u.page===i?'#344e69':'#192638',fg:u.page===i?'#ffffff':'#a5c1df'});
    left+=width(text)+1;
  });
  if(w-left>9){
    const status=(s.summaryError?'摘要写入失败  /  ':'')+mode+'  /  '+(s.uplink||'')+(u.frozen?'   已冻结':'');
    tabSpans.push({x:left+1,text:clip(status,w-left-1)});
  }
  add('',96,'bar',tabSpans);
  if(u.page===0&&h>=11)trafficTabs(s,u,w,add,hit);
  if(u.history&&!u.help)historyHeader(s,u,w,add,hit);
  if(h>=10&&!u.editor&&!u.history){
    const half=Math.floor((w-5)/2),parts=[];
    const desired=p.height||(h>=26?4:h>=17?3:2);
    const height=Math.max(1,Math.min(desired,h-(h>=23&&w>=77?11:h>=14?10:8)-Number(u.page===0&&h>=11)));
    const {history,up,down}=graphScale(card?.history||t?.history||[],p);
    const scales=[up,down];
    for(const [i,key] of ['up','down'].entries()){
      const {limit,peak}=scales[i];
      const current=(card?'网卡':'路由')+(i?'下载 ':'上传 ')+rate((card||all)[key]);
      const bound=peak||p[key+'Floor']||p.linked&&limit>1?axis(limit):'自动';
      const upper='上限 '+bound;
      const long=p.seconds+'s 峰值 '+rate(peak)+'   '+upper;
      const tail=[long,upper,bound].find(s=>width(s)+width(current)+1<=half)||'';
      const x=1+i*(half+3),fg=i?'#b0ceeb':'#a3d3cc';
      parts.push({x,text:clip(current,half),fg});
      if(tail)parts.push({x:x+half-width(tail),text:tail,fg:'#b4c9df'});
    }
    add('',97,undefined,parts);
    for(let i=0;i<height;i++)add('',97,undefined,[
      ...area(history,'up',height,i,1,half,up.limit,p.seconds),
      ...area(history,'down',height,i,half+4,half,down.limit,p.seconds)]);
  }
  if(!u.history&&h>=8)add('活跃 '+(all.count??me.connections??0)+'   TCP '+(all.tcp||0)+'   UDP '+(all.udp||0)+
    (t?.native?'   网卡直连 '+(t.native.ready?t.native.count:'-'):'')+'   转入 '+(peer?.count||0)+'   转出 '+(out?.count||0)+(w>=83?'    回退 '+(me.reroutes||0)+'   命中 '+(me.hits||0):'')+
    (w>=111?(card?'    网卡累计 '+bytes(card.tx+card.rx):'    活跃累计 '+bytes((all.tx||0)+(all.rx||0))):''),97);
  const halves=(a,b)=>{
    const split=Math.floor(w/2);
    return [{x:1,text:field(a,split-2)},{x:split+1,text:clip(b,w-split-1)}];
  };
  if(!u.history&&h>=13)add('',90,undefined,halves('IPv4   '+label('v4'),'IPv6   '+label('v6')));
  if(!u.history&&h>=23&&w>=77){
    const rateLine=(name,r)=>name+'   UP '+num(rate(r?.up),9)+'   DOWN '+num(rate(r?.down),9);
    add('',90,undefined,halves(rateLine('转入',peer),rateLine('转出',out)));
  }
  if(u.help){
    add('快捷键   /   HELP',96,'bar');
    for(const line of help){
      if(line.startsWith('路径     DIRECT')||line.startsWith('多路径'))add('',37,undefined,pathSpans(clip(line,w-1),1));
      else add(line);
    }
  }else{
    const {items,title,format,detail}=rowsFor(s,u,w,writable);
    const id=keyOf;
    u.items=items;u.ids=items.map(id);u.count=items.length;
    const found=u.pin?u.ids.indexOf(u.pin):-1;
    if(found<0)u.pin=null;
    u.index=found>=0?found:Math.max(0,Math.min(u.index,u.count-1));
    u.selected=items[u.index];
    const list=u.page===2,group=u.page===0&&!u.history;
    const total=list?(t?.all.count||0)+(t?.forced||0):group?t?.groupCount:0;
    const query=u.search||u.query?'    / '+u.query+(u.search?'_':''):'';
    const partial=group&&(u.expanded.size||u.query)&&t?.all?.count>(s.detail?.raw?.length||0);
    const limit=(total>(list?2048:512)?'   速率前 '+(list?2048:512)+' / '+total:'')+
      (partial?'   连接明细 '+(s.detail?.raw?.length||0)+' / '+t.all.count:'');
    const health=({relief:'直连较慢，优先较快出口',shared:'多条路径偏慢，优先本机',slow:'本机路径偏慢'})[p.health4];
    const extraInfo=(health?'   IPv4 '+health:'')+(p.fastChecks?'   短测 '+p.fastChecks:'');
    const accounting=group&&t?.native?(t.native.capped?'   直连表已达上限':t.native.missing?'   未计量 '+t.native.missing:!t.native.ready?'   直连计量暂无读数':''):'';
    const sortInfo=u.history
      ?'    排序  '+sorts[u.trend?(u.trendSort??17):(u.historySort??11)]+((u.trend?(u.trendAsc??true):(u.historyAsc??false))?' 升序':' 降序')
      :list||group
        ?'    排序  '+(list&&u.sort===6?'目标地址':sorts[u.sort])+(u.ascending?' 升序':' 降序')
        :u.page===1?'   * 参与分流'+extraInfo:'';
    const caption=(u.menu?.title||(u.history?'历史':tabs[u.page]))+'   '+(u.count?u.index+1:0)+' / '+u.count+
      query+accounting+limit+sortInfo;
    if(h>=8)add(u.editor?u.editor.title+' > '+u.editor.text+'_':caption,u.search||u.editor?93:96);
    if(Array.isArray(title)){
      if(list)for(const cell of title)if(cell.sort===u.sort){
        cell.text=field(cell.text.trim()+(u.ascending?' ^':' v'),width(cell.text));
        cell.fg='#d1e4f4';
      }
      for(const z of title)if(z.sort!=null)u.hits.push({x:z.x,end:z.x+width(z.text),sort:z.sort,y:lines.length});
      add('',90,'bar',title);
    }else add('  '+title,90,'bar');
    const extra=u.inspect&&h>=19&&!u.selected?.originFlow&&u.selected?.endpoint?3:h>=14?1:0;
    u.height=Math.max(1,h-lines.length-1-extra);
    if(!items.length)add(u.query?'  没有匹配项 / Esc 清除':!s.detail&&(group||list)?'  明细仅在本机路由主窗口显示':u.page===3?'  暂无 TCP 路径记录':u.history?!s.detail?'  请在路由主窗口查看本机历史':'  暂无本机历史记录':'  暂无活跃连接',90);
    for(const i of viewport(items,u)){
      const r=items[i],selected=i===u.index;
      const cells=format(r);
      const tint=(group||list||(u.history&&!u.trend))?pathColors[flowPath(r,s.self)]||'#dce5ef':null;
      if(tint){
        for(const cell of cells)cell.fg??=tint;
        if(group||list)paintExit(cells,r,s.self);
        const index=cells.findIndex(c=>c.kind==='path'&&c.text.includes(','));
        if(index!==-1){
          const {text,x}=cells[index];
          cells.splice(index,1,...pathSpans(text.trimEnd(),x).map(span=>({...span,kind:'path'})));
        }
      }
      u.hits.push({x:0,end:w,y:lines.length,index:i,item:r,cells:Array.isArray(cells)?cells:[]});
      const fixed=u.pins.has(keyOf(r))?'*':' ';
      const marker=fixed+(r.branch||r.expandable?r.open?'v':'>':!group&&selected?'>':' ');
      add(selected?'> ':'  ',selected?97:r.inbound||r.leader?92:37,selected?'selected':i%2?'stripe':undefined,
        [{x:0,text:marker,fg:tint},...Array.isArray(cells)?cells:[{x:3,text:clip(cells,w-3)}]]);
    }
    while(lines.length<h-1-extra)add('');
    if(extra===3){
      const r=u.selected;
      add(r.endpoint+'    '+(r.net?.toUpperCase()||'TCP')+'    '+(r.app||'#'+r.id)+'    '+(r.exit||r.via),96);
      add(r.domains,97);
      add(r.bad?'最近成功 '+r.via+'   冷却 '+(r.bad.join(' / ')||'-')+'   '+(r.ttl?r.ttl+'s':'')+(s.web?.saved===false?'   仅内存':''):
        '来源 '+r.source+'  :'+r.srcPort+'    上传 '+bytes(r.tx)+'   下载 '+bytes(r.rx)+'    '+r.age+'s',90);
    }else if(extra){
      const r=u.selected,text=r?clip(detail(r),w-1):'';
      const path=group&&r?flowPath(r,s.self):'';
      if(path&&text.startsWith(path+'   ')){
        add('',90,undefined,[...pathSpans(path,1),{x:1+path.length,text:text.slice(path.length)}]);
      }else if(group&&r?.proxyRoot&&r.open&&r.unresolved){
        add('',90,undefined,pathSpans(text,1));
      }else add(text,90);
    }
  }
  lines.length=Math.min(lines.length,Math.max(0,h-1));
  while(lines.length<h-1)add('');
  const tools=u.history?[...(u.selected?.expandable||u.selected?.parentKey?[['return',u.selected.open||u.selected.parentKey?'收起':'展开']]:[]),['s','排序'],['t',u.trend?'按应用':'按时间']]:
    [[['return','展开'],['s','排序']],[['e','暂停出口'],['r','检测']],[['s','排序'],['return','详情']],[['x','清缓存']],[['return','执行']]][u.page];
  let actions=[['/','搜索'],...tools,['space',u.frozen?'继续':'冻结'],['?','帮助'],['escape','返回']];
  if(u.page===0||u.page===2||u.page===3){
    if(u.page===0&&!u.history)tools[0][1]=u.selected?.child&&!u.selected?.branch?'详情':u.selected?.open?'收起':'展开';
    if(u.page===3)actions.splice(1,0,['return','详情']);
  }
  if([0,2].includes(u.page)&&!(u.history&&u.trend))actions.splice(2,0,['f',u.pins.has(keyOf(u.selected||{}))?'取消固定':'固定']);
  if(u.page===0&&!u.history&&u.selected?.proxyRoot&&!p.origins&&writable&&!u.frozen)actions.splice(1,0,['o','来源计量']);
  if(u.selected?.gap&&!u.history)tools[0][1]='收起';
  if(u.page===2||u.menu)actions=[['escape','返回'],...actions.slice(0,-1)];
  if(!writable||u.frozen)actions=actions.filter(([k])=>!['x','e','r'].includes(k));
  if(u.help||u.search||u.prompt||u.editor||u.routeKeys)u.hits=[];
  if(u.routeKeys){
    const item=u.routeKeys;
    const system=item.system;
    const keys=proxyExe(item)?[system?'A '+system.kind.toUpperCase()+':'+system.port:'A 系统(无)','H HTTP','S SOCKS5',item.bound?'X 取消代理':'']:[];
    if(!item.portOnly)keys.push(!item.inbound&&item.exe?'D 进程直连':'',!item.inbound&&item.address?'I IP 直连':'','4 IPv4','6 IPv6');
    keys.push('Esc 取消');
    if(h>4)lines[h-2]={text:clip(' '+keys.filter(Boolean).join('   '),w),col:96,bg:'bar'};
    actions=[['escape','取消']];
  }else if(u.prompt||u.noticeUntil>now){
    if(h>4)lines[h-2]={text:clip(' '+(u.prompt?u.prompt.label+'？':u.notice),w),col:93,bg:'bar'};
    u.hits=u.hits.filter(z=>z.y!==h-2);
  }
  if(u.help)actions=[['?','返回']];
  if(u.search)actions=[['return','保留'],['escape','取消']];
  if(u.editor)actions=[['return','提交'],['escape','取消']];
  if(u.prompt)actions=[['y','确认'],['escape','取消']];
  const hot={'return':'Enter',space:'Space',escape:'Esc'};
  let tail=u.prompt?'':u.editor?'输入后按 Enter':u.search?'/ '+u.query+'_':'Ctrl+C 退出';
  const buttons=[];
  let x=1;
  for(const [key,label] of actions){
    const text=' '+(hot[key]||key.toUpperCase())+' '+label+' ';
    if(x+width(text)>w-((u.prompt||u.search)?1:14))break;
    const keyboardOnly=['e','x','y'].includes(key)||key==='return'&&u.page===4&&!u.search&&!u.editor&&!u.selected?.menu&&u.selected?.confirm;
    if(!keyboardOnly)hit(x,x+width(text),key);
    buttons.push({x,text,bg:u.prompt&&key==='y'?'#855133':'#263b51',fg:'#e1f7ff'});
    x+=width(text)+1;
  }
  if(u.routeKeys)tail='路径设置';
  else if(!u.history&&!u.prompt&&!u.editor&&!u.search&&!u.help&&writable&&!u.frozen&&!p.relayOnly&&[0,2,3].includes(u.page)&&w-x>=26)
    tail='P 路径设置   '+tail;
  const right=clip(tail,Math.max(0,w-x));
  if(right)buttons.push({x:w-width(right),text:right});
  add('',u.prompt?93:96,'bar',buttons);
  // Also expose a plain, cell-aligned view for diagnostics and tests.
  for(const line of lines)if(line.spans){
    line.text='';
    let col=0;
    for(const part of line.spans){
      line.text+=' '.repeat(Math.max(0,part.x-col))+part.text;
      col=part.x+width(part.text);
    }
    line.text=clip(line.text,w);
  }
  return lines;
}
