const logo=[
 '  ██╗   ██╗ ██████╗    VirtualRouter',
 '  ██║   ██║ ██╔══██╗   ───────────────────────',
 '  ╚██╗ ██╔╝ ██████╔╝   虚拟路由  /  MESH CONSOLE',
 '   ╚████╔╝  ██╔══██╗   Tailscale  ·  TCP / UDP',
 '    ╚═══╝   ╚═╝  ╚═╝'
];
const size=n=>{let i=0;while(n>=1024&&i<4){i++;n/=1024}return n.toFixed(i?1:0)+['B','K','M','G','T'][i]};
const duration=ms=>[Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(x=>String(x).padStart(2,'0')).join(':');
const clip=(s,w)=>{let line='',used=0;for(const ch of s){used+=ch.charCodeAt(0)>255?2:1;if(used>w)break;line+=ch}return line};
const f=(v,n=10)=>String(v).slice(0,n-1).padEnd(n);
export function layout(s,info,start,next,cols=100,rows=30,now=Date.now()){
  const width=Math.min(cols-1,112),lines=[];
  const add=(str,col=37)=>lines.push({text:clip(str,width),col});
  const rule=(name)=>add('  '+name+'  '+'-'.repeat(width),96);
  const hub=s.self===s.controller,me=s.records[s.self];
  if(rows>=29&&width>=58)logo.forEach(x=>add(x,96));
  else if(rows>=22&&width>=56)add('  ▌VR▐  V I R T U A L   R O U T E R    /    M E S H',96);
  add('  VirtualRouter  /  虚拟路由   '+(hub?'CONTROL  控制端':'PEER  对端')+'   '+s.self+'   '+duration(now-start)+'   '+new Date(now).toTimeString().slice(0,8),97);
  add('  '+(me.tun?'TUN  自动路由':'MONITOR  评分与共享')+'    IPv4 > '+me.via+'    IPv6 > '+me.v6+'    '+(s.online?'SYNC OK':'独立运行')+'    优先 '+s.policy.prefer+' +'+s.policy.bonus,92);
  rule('01   MESH  /  设备与出口');

  const devices=s.devices||Object.keys(s.records).map(name=>({name,host:'-'}));
  const long=width>=90;
  add('  ALIAS     COMPUTER             STATE      IPv4     IPv6     UP/s    DOWN/s  '+(long?'CONN   HITS   AGE':''),90);
  for(const d of devices){
    const r=s.records[d.name];
    const age=r?Math.round((now-r.time)/1000):0;
    const live=r&&age<16;
    const status=live?(r.tun?'ONLINE':'MEASURE'):hub?'OFFLINE':d.online?'TAILNET':'OFFLINE';
    add('  '+f(d.name,10)+f(d.host,21)+f(status,11)+(live?
      f(r.via,9)+f(r.v6,9)+f(size(r.up),8)+f(size(r.down),8)+(long?f(r.connections,7)+f(r.hits,7)+age+'s':''):'-'),
      live?(d.name===s.self?92:97):status==='OFFLINE'?93:90);
  }
  const all=Object.values(s.records).filter(r=>now-r.time<16000);
  const sum=x=>all.reduce((n,r)=>n+r[x],0);
  add('  在线 '+all.length+'    引擎累计 UP '+size(sum('tx'))+'B   DOWN '+size(sum('rx'))+'B    切换 '+sum('switches')+'   回退 '+sum('reroutes')+'   命中 '+sum('hits'),97);
  if(me.peakUp!=null)add('  本机 60s 均速 '+size(me.meanUp)+' / '+size(me.meanDown)+'B/s    峰值 '+size(me.peakUp)+' / '+size(me.peakDown)+'B/s    上行 / 下行',90);
  rule('02   PATHS  /  本机实测');
  add('  EXIT       SCORE     HTTPS     MEDIAN      IPv6     REACHABILITY',90);
  for(const r of s.routes){
    const bars=Math.round(16*r.ok/r.all);
    add('  '+f(r.name==='local'?s.self:r.name,11)+f(r.score)+f(r.ok+'/'+r.all)+f(r.ms?r.ms+'ms':'--',12)+f(r.v6?'OK':'--',9)+'['+'='.repeat(bars)+'.'.repeat(16-bars)+']',r.ok?37:93);
  }
  if(hub&&rows>=33&&all.length>1){
    for(const [name,r] of Object.entries(s.records))if(name!==s.self&&now-r.time<16000){
      add('  '+f(name,11)+'> '+r.rows.map(x=>x.name+' '+x.score).join('   /   '),90);
    }
  }
  if(s.web){
    rule('03   ROUTE CACHE  /  本机 TCP');
    add('  默认 '+s.web.relay+'   备选 '+s.web.alternate+'   回退 '+s.web.reroutes+'   命中 '+s.web.hits+'   表项 '+s.web.table.length);
    for(const x of s.web.table.slice(rows>28?-2:-1))add('  #'+x.id+':'+x.port+'   '+x.bad.join(',')+' -> '+x.via+'    '+x.ttl+'s',93);
  }

  if(rows-lines.length>=3&&s.routes.length){
    const best=s.routes.find(r=>(r.name==='local'?s.self:r.name)===me.via)||s.routes[0];
    const n=Math.max(1,Math.min(4,Math.floor((width-10)/22)));
    const per=n*Math.min(4,rows-lines.length-2);
    const pages=Math.ceil(best.tests.length/per),page=Math.floor(now/10000)%pages;
    for(let i=page*per;i<Math.min(best.tests.length,(page+1)*per);i+=n){
      add('  '+f((page+1)+'/'+pages,7)+best.tests.slice(i,i+n).map(t=>f(t.label+' '+(t.ok?t.ms+'ms':t.code||'ERR'),22)).join(''),90);
    }
  }
  const foot='  Ctrl+C 退出   /   '+(next===null?'实时快照':next>now?'下轮 '+Math.ceil((next-now)/1000)+'s':'检测中')+'   /   '+info;
  lines.splice(Math.max(0,rows-2));add(foot,96);return lines;
}
export const theme={background:'#0d1626',bar:'#1b2c45',title:'#c1d5ef',text:'#edf4ff',
  90:'#a2b4cf',92:'#79eac0',93:'#ffce85',96:'#64d9ff'};
const color=(slot,hex)=>'\x1b['+slot+';2;'+hex.slice(1).match(/../g).map(x=>parseInt(x,16)).join(';')+'m';
const clean=text=>String(text).replace(/[\x00-\x1f\x7f-\x9f]/g,' ');
export function frame(lines,cols,rows,title){
  const bar=rows>3;
  let result='\x1b[?7l';
  for(let i=0;i<rows;i++){
    const head=bar&&i===0;
    const line=head?{text:'  VirtualRouter   /   '+title}:lines[i-Number(bar)];
    const pos='\x1b['+(i+1)+';1H';
    result+=pos+color(48,head?theme.bar:theme.background)+' '.repeat(cols);
    if(line)result+=pos+color(38,head?theme.title:theme[line.col]||theme.text)+clip(clean(line.text),cols-1);
  }
  return result+'\x1b[?7h\x1b[0m\x1b[H';
}
let active=false,latest;
const out=process.stdout;
function draw(){
  if(!latest)return;
  const {args,message,title}=latest,cols=out.columns||80,rows=out.rows||25;
  const lines=args?layout(...args,cols,rows):[{text:'  '+message,col:96}];
  out.write(frame(lines,cols,rows,title));
}
export function restore(){
  latest=null;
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