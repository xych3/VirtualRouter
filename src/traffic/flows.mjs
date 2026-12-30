// Only aggregate counters leave this object. Never publish session IDs, endpoints or paths.
const uuid=/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const apps=new Set(['awesun','sunloginclient','rustdesk','todesk','tailscaled','tailscale','sing-box','xray','verge-mihomo','mihomo','chrome','msedge','firefox','svchost','node','steam','chatgpt','codex','curl','ssh']);
function app(path){
  const n=String(path||'').split(/[\\/]/).pop().split(' (')[0].replace(/\.exe$/i,'').toLowerCase();
  return !n?'unknown':apps.has(n)?n:'other';
}
function count(o,key){o[key]=(o[key]||0)+1}
export function flowWatch(closeOne,remoteApps=[]){
  const pinned=new Set(remoteApps.map(app));
  let previous=new Map(),last=0,busy=false,requests=0,errors=0,backoff=0;
  async function collect(ids){
    busy=true;
    try{
      for(const id of ids){
        try{await closeOne(id);requests++}
        catch{errors++;backoff=Date.now()+30000;break}
      }
    }finally{busy=false}
  }
  return (connections,now=Date.now())=>{
    const fresh=last>0&&now>=last&&now-last<=10000;
    const next=new Map(),targets=new Set(),sources=new Set(),due=[];
    const f={tcp:0,udp:0,peerUDP:0,peerTCP:0,tunUDP:0,udp443:0,udp53:0,udpNoReply:0,
      observedTCP:0,observedUDP:0,intervalMs:fresh?now-last:0,stalePeerUDP:0,tracked:0,
      cleanupRequests:requests,cleanupErrors:errors,udpApps:{},tcpApps:{},peerNonLocal:0,remoteLocal:0,remoteOther:0,staleAweUDP:0};
    for(const c of connections||[]){
      const m=c?.metadata;
      if(!m||!['udp','tcp'].includes(m.network))continue;
      const udp=m.network==='udp',peer=m.type?.startsWith('shadowsocks/in-'),tun=m.type==='tun/system';
      if(peer&&c.chains?.length&&!c.chains.includes('local'))f.peerNonLocal++;
      if(udp){
        f.udp++;
        if(peer)f.peerUDP++;
        if(tun)f.tunUDP++;
        if(+m.destinationPort===443)f.udp443++;
        if(+m.destinationPort===53)f.udp53++;
        if(!c.download)f.udpNoReply++;
        if(targets.size<32768)targets.add(m.destinationIP+':'+m.destinationPort);
        if(sources.size<32768)sources.add(m.sourceIP+':'+m.sourcePort);
      }else{
        f.tcp++;
        if(peer)f.peerTCP++;
      }
      const owner=peer?'peer':tun?app(m.processPath):'internal';
      const local=c.chains?.length===1&&c.chains[0]==='local';
      const remote=tun&&pinned.has(owner);
      if(remote)f[local?'remoteLocal':'remoteOther']++;
      count(udp?f.udpApps:f.tcpApps,owner);
      if(next.size>=32768||!uuid.test(c.id))continue;
      const old=fresh&&previous.get(c.id);
      if(fresh&&!old)f[udp?'observedUDP':'observedTCP']++;
      const row={up:c.upload,down:c.download,since:now};
      if(old&&Number.isSafeInteger(row.up)&&Number.isSafeInteger(row.down)&&
        old.up===row.up&&old.down===row.down)row.since=old.since;
      next.set(c.id,row);
      // Give the native 30s timeout two extra ticks. Only unanswered, idle
      // local AweSun UDP is eligible. Never close TCP or active flows.
      const idle=now-row.since;
      const staleAwe=remote&&owner==='awesun'&&row.down===0&&idle>=35000;
      if(udp&&local&&((peer&&idle>=300000)||staleAwe)){
        if(peer)f.stalePeerUDP++;else f.staleAweUDP++;
        if(due.length<32)due.push(c.id);
      }
    }
    f.tracked=next.size;f.udpTargets=targets.size;f.udpSources=sources.size;
    previous=next;last=now;
    if(!busy&&due.length&&now>=backoff)void collect(due);
    return f;
  };
}

// A failing path may trigger an immediate selector change. Do not fan out a new
// full benchmark on every heartbeat transition.
export function probeDelay(previousStart,now=Date.now()){
  return Math.max(0,previousStart+30000-now);
}

// A per-destination brake for rapid failed SOCKS handshakes. Never queue payloads.
export class DialGuard {
  failures=new Map();limited=0;
  blocked(key,now=Date.now()){
    const v=this.failures.get(key);
    if(!v||now>=v.until){this.failures.delete(key);return false}
    if(v.count<12)return false;
    this.limited++;return true;
  }
  fail(key,now=Date.now()){
    const v=this.failures.get(key);
    if(v&&now<v.until){v.count++;return}
    if(this.failures.size>=1024)this.failures.delete(this.failures.keys().next().value);
    this.failures.set(key,{count:1,until:now+5000});
  }
  success(key){this.failures.delete(key)}
}
