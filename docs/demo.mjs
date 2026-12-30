// Offline, deterministic inputs for the actual terminal renderer. Never load a profile.
import {appVersion,frame,panelLayout} from '../src/ui/screen.mjs';
import {diagnose} from '../src/ui/session.mjs';
import {uiState,handle} from '../src/ui/ui.mjs';

const now=new Date(2025,0,1,12,35,20).getTime();
const hosts=['docs.example.org','static.example.org','cdn.example.org','files.example.org',
  'mail.example.org','api.example.org','git.example.org','video.example.org'];
const address=i=>'192.0.2.'+(10+i);
const inputs=[
  // source, app, exit, connections, up, down, first destination, port
  ['north','Browser','west',3,810000,2800000,0,443],
  ['north','Browser','north',1,87000,230000,4,443],
  ['east','-','north',2,37000,1010000,8,443],
  ['north','Sync','north',2,666000,297000,3,443],
  ['north','Shell','north',1,393000,44000,6,22],
  ['west','-','north',1,18000,198000,10,443],
  ['north','Mail','west',1,8300,55000,4,993],
  ['north','Editor','west',2,8400,39000,5,443],
  ['north','Player','north',1,1650,25100,7,443],
  ['north','Meet','west',2,7100,8600,11,443]
];

function totals(rows){
  return Object.fromEntries(['up','down','count','tcp','udp','tx','rx'].map(k=>
    [k,rows.reduce((a,x)=>a+x[k],0)]));
}

function network(proxy){
  const groups=[],raw=[];
  for(const [source,app,exit,count,up,down,start,port] of inputs){
    const inbound=source!=='north',name=proxy&&start===0?'Xray':app;
    const udp=app==='Meet'?count:0;
    const row={key:String(groups.length),source,app:name,exit,inbound,exe:inbound?'':name+'.exe',
      count,tcp:count-udp,udp,up,down,tx:up*180,rx:down*180};
    groups.push(row);
    for(let i=0;i<count;i++){
      const n=start+i,id=raw.length;
      const share=x=>Math.floor(x/count)+Number(i<x%count);
      raw.push({...row,id:'demo'+id,address:address(n),endpoint:address(n)+':'+port,
        host:!inbound&&port===443&&n!==2?hosts[n]:undefined,names:n===2?[hosts[n]]:[],
        count:1,up:share(up),down:share(down),tx:share(row.tx),rx:share(row.rx),
        net:i<udp?'udp':'tcp',age:180+id,srcPort:35000+id});
    }
  }
  const all=totals(groups),local=totals(groups.filter(r=>!r.inbound));
  const peer=totals(groups.filter(r=>r.inbound)),out=totals(groups.filter(r=>r.exit!=='north'));
  const history=Array.from({length:61},(_,i)=>({at:now-(60-i)*1000,
    up:1e5*(13+5*Math.sin(i/4)+3*Math.sin(i/2)+11*Math.exp(-((i-24)**2)/16)),
    down:1e6*(4+1.6*Math.cos(i/5)+0.9*Math.sin(i/2)+3*Math.exp(-((i-45)**2)/18))}));
  const gaps=[['Tailscale',63000,5000],['TUN',34000,58000],['Unassigned',80000,20000]]
    .map(([app,up,down])=>({app,up,down,tx:up*180,rx:down*180}));
  const nic={ready:true,count:2,history,up:all.up+177000,down:all.down+83000,
    tx:all.tx+177000*180,rx:all.rx+83000*180};
  Object.assign(history.at(-1),{up:nic.up,down:nic.down});
  const day={tx:nic.tx*10,rx:nic.rx*10};
  const bins=[9,7,11,4,8,3,10].map(n=>({tx:nic.tx*n,rx:nic.rx*n}));
  function period(days,factor){
    const scale=r=>({...r,tx:r.tx*factor,rx:r.rx*factor});
    return {all:scale(all),local:scale(local),peer:scale(peer),groups:groups.map(scale),covered:days*86400000};
  }
  const usage={1:period(1,10),7:period(7,52)};
  const physical={1:{covered:86400000,all:day},7:{covered:604800000,bins,
    all:{tx:bins.reduce((a,b)=>a+b.tx,0),rx:bins.reduce((a,b)=>a+b.rx,0)}}};
  const routes=[['local',340,12,false],['west',224,13,true],['east@lan',302,12,false]]
    .map(([name,ms,ok,v6])=>({name,ms,ok,v6,all:14}));
  const table=hosts.slice(0,6).map((host,i)=>({
    id:'a000000'+i,address:address(i),endpoint:address(i)+':443',port:443,names:[host],
    via:i===3||i===4?'north':'west',bad:i===0?['north']:[],ok:17+i,fail:i===0?2:0,
    ttl:i===0?144:0,ms:[182,249,227,320,291,171][i]
  }));
  return {at:now,self:'north',controller:'west',uplink:'Wi-Fi',
    exceptions:{nets:[],apps:['Shell.exe']},remoteApps:['Remote.exe'],
    devices:['north','east','west'].map(name=>({name,host:'demo-'+name})),
    routes,web:{table},pool:{mode:'auto',v4:['local','west','east@lan'],v6:['west'],
      options4:['local','west','east'],options6:['west'],origins:proxy},
    records:{
      north:{time:now,tun:true,hits:16,reroutes:3,via:'north',v6:'west',connections:all.count,...all},
      west:{time:now-2100,connections:28,up:435000,down:3400000,rows:[{name:'west',ms:142}]},
      east:{time:now-3500,connections:12,up:84000,down:970000,rows:[{name:'east',ms:285}]}
    },
    linkPlan:{canApply:true,text:'Ethernet → Wi-Fi',rows:[
      {name:'Ethernet',ok:15,total:15,ready:true,median:127,p90:173,rate:1000},
      {name:'Wi-Fi',ok:15,total:15,ready:true,median:168,p90:212,rate:780}]},
    traffic:{all,history,nic,groupCount:groups.length,peer,out,gaps},
    detail:{groups,raw,usage,physical,routes:table,ports:{system:{kind:'http',port:8080},rules:[]}}};
}

function origins(ui,status){
  ui.expanded=new Set([['proxy','north','xray'],['client','xray','browser']].map(key=>JSON.stringify(key)));
  ui.expanded.add('nic:other');
  const sockets=status.detail.raw.filter(r=>r.app==='Xray')
    .map(r=>({server:9000,remote:r.address,src:r.srcPort,port:443}));
  const rows=['Browser','Editor','Sync'].map((app,i)=>{
    const row={key:'proc'+i,app,originApp:true,proxy:'Xray',pid:8000+i,count:1,
      up:420000/(i+1),down:1200000/(i+1),tx:86000000/(i+1),rx:240000000/(i+1)};
    return {...row,flows:[{...row,server:9000,originApp:false,originFlow:true,id:'tcp'+i,
      srcPort:52000+i,endpoint:'127.0.0.1:8080',net:'tcp'}]};
  });
  ui.origins={at:now,state:'ok',rows,sockets};
}

export const scenes={
  // page, rows, optional columns
  dashboard:[0,30],origins:[0,35,136],history:[0,24],trend:[0,20,106],
  exits:[1,16],connections:[2,32],routes:[3,22],settings:[4,45,138],
  policy:[4,19],process:[0,25],help:[0,32],startup:[0,15,96],retry:[0,13,96],confirm:[1,18],
  measure:[1,16],readonly:[3,20],search:[2,18],blocked:[0,11,96],clear:[3,20]
};

export function capture(name){
  const [page,rows,cols=124]=scenes[name];
  const ui={...uiState(),page},status=network(name==='origins');
  const state={phase:'live',mode:'TUN',input:'mouse',ui,snapshot:{status,time:now}};
  switch(name){
    case 'dashboard':ui.expanded.add(JSON.stringify(['app','north','browser']));break;
    case 'origins':origins(ui,status);break;
    case 'history':ui.history=true;ui.historyOpen.add(JSON.stringify(['north','Browser',false]));break;
    case 'trend':Object.assign(ui,{history:true,trend:true,days:7});break;
    case 'exits':ui.index=1;break;
    case 'connections':case 'routes':ui.inspect=true;break;
    case 'policy':ui.menu={key:'ip4'};ui.index=3;break;
    case 'process':
      panelLayout(state,cols,rows,now);
      handle(ui,'p',{name:'p'},status,()=>{throw Error('preview must be read only')});
      break;
    case 'help':ui.help=true;break;
    case 'startup':Object.assign(state,{phase:'starting',stage:'policy',snapshot:null});break;
    case 'retry':Object.assign(state,{phase:'retry',attempt:2,snapshot:{status,time:now-30000},
      problem:diagnose('Network changed')});break;
    case 'blocked':Object.assign(state,{phase:'blocked',snapshot:null,problem:diagnose('already running')});break;
    case 'measure':
      state.mode='MONITOR';status.records.north.tun=false;
      Object.assign(status.traffic,{all:status.traffic.peer,out:totals([])});
      Object.assign(status.records.north,{connections:status.traffic.peer.count,...status.traffic.peer,hits:0,reroutes:0});
      break;
    case 'readonly':
      state.mode='LIVE';
      delete status.detail;
      status.web.table=status.web.table.map(({id,port,via,bad,ttl,ok,fail,ms})=>({id,port,via,bad,ttl,ok,fail,ms}));
      break;
    case 'search':Object.assign(ui,{search:true,query:'browser'});break;
    case 'clear':
      panelLayout(state,cols,rows,now);
      handle(ui,'x',{name:'x'},status,()=>{throw Error('preview must be read only')});
      break;
    case 'confirm':state.confirm=true;break;
  }
  const {lines,title}=panelLayout(state,cols,rows,now),cache={};
  frame(lines,cols,rows,title+'   /   DEMO',cache);
  // Keep the documentation title stable across releases. The live title is unchanged.
  const titleRow=cache.lines[0];
  cache.lines[0]=titleRow.replace('VirtualRouter v'+appVersion,'VirtualRouter').padEnd(titleRow.length);
  return {name,...cache};
}
