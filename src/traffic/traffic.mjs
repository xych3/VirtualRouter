// Measure each socket once. The engine owns TUN and peer sessions. Windows
// supplies direct TCP sessions on physical and Tailscale interfaces. Only aggregate rates
// leave this process, except for the private console frame.
import {isIP} from 'node:net';
import {hostname} from './names.mjs';
const clean=s=>String(s||'').replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu,'').slice(0,100);
const empty=()=>({up:0,down:0,tx:0,rx:0,count:0,tcp:0,udp:0});
function add(dst,row){
  for(const key of ['up','down','tx','rx'])dst[key]+=row[key];
  dst.count++;dst[row.net]++;
}
const portOK=v=>Number.isInteger(v)&&v>0&&v<=65535;
const countOK=v=>Number.isSafeInteger(v)&&v>=0;
const canonical=addr=>addr?.toLowerCase().replace(/^::ffff:(?=\d+\.)/,'');
const tuple=(ip,port,src)=>canonical(ip)+'/'+port+'/'+src;
const endpoint=(ip,port)=>(ip.includes(':')?'['+ip+']':ip)+':'+port;
export function meter(self,resolve=()=>undefined,enginePID=0){
  let last=0,known=new Map();
  const history=[],running=new Map();
  return (connections,now,native,card)=>{
    const group=new Map(),next=new Map(),raw=[],all=empty(),peer=empty(),out=empty();
    const dt=(now-last)/1000,seen=new Set(),direct=empty(),forced=[];
    let missing=0;
    const overlay=empty(),inner=empty(),relay=empty();
    const account=(bucket,row,reverse=false)=>{
      bucket.up+=reverse?row.down:row.up;
      bucket.down+=reverse?row.up:row.down;
    };
    function put(row){
      const {key,source,app,exe,exit,inbound}=row;
      if(!group.has(key))group.set(key,{...empty(),source,app,exe,exit,key,inbound});
      const g=group.get(key);
      if(row.overlay)g.overlay=(g.overlay||0)+1;
      if(row.native)g.native=(g.native||0)+1;
      if(row.unknown)g.missing=(g.missing||0)+1;
      add(g,row);add(all,row);
      if(inbound)add(peer,row);
      else if(exit!==self&&exit!=='-')add(out,row);
      raw.push(row);
    }
    for(const c of connections||[]){
      const m=c.metadata;
      const net=m?.network;
      if(net!=='udp'&&net!=='tcp')continue;
      const inbound=m.type?.startsWith('shadowsocks/in-');
      if(!inbound&&m.type!=='tun/system')continue;
      const source=inbound?clean(m.type.slice('shadowsocks/in-'.length)):self;
      const filename=inbound?'':(m.processPath||'').split(/[\\/]/).pop().replace(/\.exe \(.*$/i,'.exe');
      const exe=filename===clean(filename)&&/\.exe$/i.test(filename)?filename:'';
      const app=inbound?'-':clean(filename).replace(/\.exe$/i,'')||'Unknown';
      const address=isIP(m.destinationIP)?m.destinationIP:isIP(m.host)?m.host:'';
      const host=inbound?'':hostname(m.host);
      const port=+m.destinationPort||0;
      if(!inbound&&net==='tcp'&&address&&+m.sourcePort)seen.add(tuple(address,port,+m.sourcePort));
      let exit=c.chains?.find(x=>!['best','best6'].includes(x)&&!x.startsWith('lane:'));
      if(['web','direct-transfer','direct-learned'].includes(exit))exit=resolve((address.includes(':')?'['+address+']':address)+':'+port);
      if(exit==='local')exit=self;
      exit=clean(exit)||'-';
      const old=known.get(c.id),tx=Math.max(0,+c.upload||0),rx=Math.max(0,+c.download||0);
      const start=Date.parse(c.start);
      const delta=(value,key)=>dt>0&&dt<=10&&(old||start>=last)?Math.max(0,value-(old?.[key]||0))/dt:0;
      const key=JSON.stringify([source,app,exit]);
      const row={source,app,exe,exit,key,net,tx,rx,up:delta(tx,'tx'),down:delta(rx,'rx'),inbound};
      if(next.size<32768)next.set(c.id,{tx,rx});
      const full={...row,id:c.id,address,host,port,endpoint:address?endpoint(address,port):'-:'+port,
        srcPort:+m.sourcePort||0,age:start?Math.max(0,Math.floor((now-start)/1000)):0};
      // Traffic returned to a peer uses the reverse direction on the tunnel.
      if(inbound){if(!source.endsWith('@lan'))account(relay,row,true)}
      else account(inner,row);
      if(!inbound&&exit.startsWith('process-proxy-')){
        // The proxy's real uplink owns these bytes. Keep the inner connection
        // visible without adding a second copy to totals or usage history.
        full.egressPort=Number(exit.split('-').at(-1));full.exit='PROXY';full.forced=true;
        forced.push(full);raw.push(full);continue;
      }
      if(!inbound&&exit!==self&&exit!=='-'&&!exit.endsWith('@lan'))account(relay,row);
      put(full);
    }
    for(const f of Array.isArray(native)?native.slice(0,2048):[]){
      if(!f||!isIP(f.local)||!isIP(f.remote)||!portOK(f.src)||!portOK(f.port)||
        !(Number.isInteger(f.pid)&&f.pid>0)||f.pid===enginePID||f.pid===process.pid||
        /^(?:127\.|::1$)/.test(canonical(f.local))||/^(?:127\.|::1$)/.test(canonical(f.remote))||
        seen.has(tuple(f.remote,f.port,f.src)))continue;
      const app=clean(f.app).replace(/\.exe$/i,'')||'Unknown';
      if(/^tailscaled$/i.test(app))continue;
      const id='nic/'+[f.pid,f.local,f.src,f.remote,f.port].join('/');
      if(next.has(id))continue;
      const prev=known.get(id);
      const measured=countOK(f.tx)&&countOK(f.rx);
      const fresh=measured&&prev?.measured&&dt>0&&dt<=10&&f.tx>=prev.a&&f.rx>=prev.b;
      const sent=fresh?f.tx-prev.a:0,received=fresh?f.rx-prev.b:0;
      const tx=(prev?.tx||0)+sent,rx=(prev?.rx||0)+received,began=prev?.began||now;
      next.set(id,{measured,a:f.tx,b:f.rx,tx,rx,began});
      if(!measured)missing++;
      const row={key:JSON.stringify([self,app,self]),source:self,app,exit:self,inbound:false,native:true,overlay:f.overlay===true,
        exe:app!=='-'&&app!=='Unknown'&&app.length<=96?app+'.exe':'',id,net:'tcp',pid:f.pid,srcPort:f.src,
        address:f.remote,port:f.port,endpoint:endpoint(f.remote,f.port),host:'',age:Math.max(0,Math.floor((now-began)/1000)),
        unknown:!measured,warming:!fresh,tx,rx,up:fresh?sent/dt:0,down:fresh?received/dt:0};
      put(row);add(direct,row);if(row.overlay)add(overlay,row);
    }
    const byRate=(a,b)=>b.up+b.down-a.up-a.down||b.tx+b.rx-a.tx-a.rx;
    known=next;last=now;
    history.push({at:now,up:all.up,down:all.down});
    while(history.length>1&&history[0].at<=now-300000)history.shift();
    const groups=[...group.values()].sort(byRate);
    const totals={all,peer,out,history:history.slice(),groupCount:groups.length,
      native:{...direct,ready:Array.isArray(native),missing,capped:native?.length>=2048},forced:forced.length};
    if(card)totals.nic=card;
    totals.overlay=overlay;
    if(card?.ready){
      const parts=['Tailscale','TUN','Unassigned'].map(app=>{
        if(!running.has(app))running.set(app,{tx:0,rx:0});
        return {source:'NIC',app,exit:'-',...running.get(app)};
      });
      // These are estimates *inside* the residual. Tunnel bytes must never be
      // added to physical traffic or recharged to the originating program.
      for(const [rate,key] of [['up','tx'],['down','rx']]){
        let budget=Math.max(0,card[rate]-all[rate]);
        const candidates=[(card.mesh?.[rate]||0)-overlay[rate]-relay[rate],
          (card.tun?.[rate]||0)-inner[rate],budget];
        for(const [i,p] of parts.entries()){
          p[rate]=Math.max(0,Math.min(budget,candidates[i]));
          budget-=p[rate];
          p[key]+=Math.round(p[rate]*(card.ms||0)/1000);
          running.get(p.app)[key]=p[key];
        }
      }
      totals.gaps=parts;
    }
    return {groups,interval:Math.round(dt*1000),totals,
      detail:{groups:groups.slice(0,512),raw:raw.sort(byRate).slice(0,2048)}};
  };
}
