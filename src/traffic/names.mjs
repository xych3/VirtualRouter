// Local display hints. Only a host reported on the actual connection is
// definitive. Names on another connection or in the resolver cache are hints.
import {isIP} from 'node:net';
import {execFile} from 'node:child_process';
import {join} from 'node:path';
export function hostname(value){
  if(typeof value!=='string')return '';
  const h=value.toLowerCase().replace(/\.$/,'');
  return h.length<=253&&!isIP(h)&&h.includes('.')&&h.split('.').every(s=>/^[a-z0-9_][a-z0-9_-]{0,62}$/.test(s))?h:'';
}
export function enableNames(plan){
  const rules=plan.engine.route.rules;
  const index=rules.findIndex(x=>x.action==='hijack-dns');
  if(index<0)return;
  // Sniff only client greetings from this device. No override_destination:
  // all IP-based rules and SOCKS CONNECT requests retain the original address.
  rules.splice(index+1,0,...['tcp','udp'].map((network,i)=>({
    inbound:['system'],network,port:443,action:'sniff',sniffer:[i?'quic':'tls'],timeout:'150ms'
  })));
}
export function observations(){
  const seen=new Map();
  return (connections,now)=>{
    for(const c of connections||[]){
      const m=c.metadata;
      if(m?.type!=='tun/system'||m.network!=='tcp'||!isIP(m.destinationIP))continue;
      const host=hostname(m.host);
      if(!host)continue;
      const key=(m.destinationIP.includes(':')?'['+m.destinationIP+']':m.destinationIP)+':'+m.destinationPort;
      if(!seen.has(key)&&seen.size>=2048)seen.delete(seen.keys().next().value);
      const names=seen.get(key)||new Map();
      names.delete(host);names.set(host,now);
      if(names.size>6)names.delete(names.keys().next().value);
      seen.set(key,names);
    }
    for(const [key,names] of seen){
      for(const [host,at] of names)if(now-at>=600000)names.delete(host);
      if(!names.size)seen.delete(key);
    }
    return key=>[...seen.get(key)?.keys()||[]].reverse();
  };
}
// Local DNS cache only, never resolve or submit the IP to an external service.
// Addresses are passed on stdin. Do not include visited destinations in argv.
const script=[
  "$ErrorActionPreference='Stop';$wanted=@{}",
  "[Console]::In.ReadToEnd().Split(',')|ForEach-Object{$wanted[$_]=1}",
  "foreach($row in Get-DnsClientCache){$ip=[string]$row.Data",
  "if($wanted.ContainsKey($ip) -and $row.TimeToLive -gt 0){$hostName=$row.Entry",
  "if(!$hostName){$hostName=$row.Name}",
  "Write-Output ($ip+' '+$hostName+' '+[int]$row.TimeToLive)}}"
].join(';');
export function parseDns(text,wanted,now){
  const result=new Map();
  for(const line of text.split(/\r?\n/)){
    const [ip,raw,ttl]=line.split(' '),host=hostname(raw);
    if(!host||!wanted.has(ip)||!(+ttl>0))continue;
    const set=result.get(ip)||new Map();
    if(set.size<6)set.set(host,now+Math.min(60,+ttl)*1000);
    result.set(ip,set);
  }
  return result;
}
export function nameCache(){
  let cache=new Map(),last=0,pending;
  return {
    lookup(ip,now=Date.now()){
      return [...cache.get(ip)||[]].filter(([,expiry])=>now<expiry).map(([name])=>name);
    },
    refresh(detail){
      const now=Date.now();
      if(!detail||pending||now-last<20000||process.platform!=='win32')return;
      const wanted=new Set([...(detail.routes||[]),...detail.raw]
        .filter(r=>!r.inbound&&!r.host&&!r.names?.length&&isIP(r.address)).map(r=>r.address));
      if(!wanted.size)return;
      last=now;
      const exe=join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
      pending=execFile(exe,['-NoProfile','-NonInteractive','-Command',script],
        {windowsHide:true,timeout:8000,maxBuffer:524288},(err,out)=>{
          if(!err)cache=parseDns(out,wanted,Date.now());
          pending=null;
        });
      pending.stdin.on('error',()=>{});pending.stdin.end([...wanted].join(','));
    },
    close(){pending?.kill();cache.clear()}
  };
}
