import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {networkInterfaces} from 'node:os';
const run=promisify(execFile);
export function usable(name,interfaces=networkInterfaces()){
  return interfaces[name]?.some(x=>x.family==='IPv4'&&!x.internal&&!x.address.startsWith('169.254.'))||false;
}
export function bestPhysical(allowed,rows,interfaces=networkInterfaces()){
  return rows.filter(x=>allowed.includes(x.name)&&usable(x.name,interfaces)&&Number.isFinite(x.cost))
    .sort((a,b)=>a.cost-b.cost||allowed.indexOf(a.name)-allowed.indexOf(b.name))[0]?.name;
}
// TUN installs more-specific routes. Compare only connected physical /0 routes.
export async function physical(allowed){
  const script=`
    $ErrorActionPreference='Stop'
    [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
    $up=@(Get-NetAdapter -Physical | Where-Object Status -eq Up | Select-Object -ExpandProperty ifIndex)
    $routes=@(Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue |
      Where-Object {$_.InterfaceIndex -in $up -and $_.State -ne 'Dead'} |
      ForEach-Object {[pscustomobject]@{name=$_.InterfaceAlias;cost=([int]$_.RouteMetric+[int]$_.InterfaceMetric)}})
    ConvertTo-Json -InputObject $routes -Compress
  `;
  const {stdout}=await run(join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:12000});
  return bestPhysical(allowed,JSON.parse(stdout));
}
// Keep a working resolver. Switch only to another address supplied by
// this interface; a failed health check never authorizes a public resolver.
export function resolverChoice({servers,good},current){
  const live=servers.filter(ip=>good.includes(ip));
  if(live.length)return live.includes(current)?current:live[0];
  return servers.includes(current)?current:servers[0];
}
export function fromGuard(state,allowed,owner,now=Date.now()){
  const age=now-Date.parse(state?.at);
  if(state?.owner===owner&&age>=0&&age<45000&&allowed.includes(state.selected))return state.selected;
}
// A configured address alone does not prove that the interface has a /0.
// A stable single uplink can skip a cold PowerShell query, but never let
// that optimization trigger a switch or cancel an emergency wired route.
export async function activeUplink(allowed,current,wire,state,owner,interfaces=networkInterfaces(),query=physical){
  const ready=allowed.filter(n=>usable(n,interfaces));
  if(!ready.length)return undefined;
  const confirmed=fromGuard(state,ready,owner);
  if(confirmed)return confirmed;
  if(!wire&&ready.length===1&&ready[0]===current)return current;
  return query(allowed);
}
export function changed(previous,candidate,current){
  return candidate&&candidate!==current?{pending:candidate,restart:previous===candidate}:{pending:null,restart:false};
}

export function wiredRequired(hasWire,physicalName,state,owner,now=Date.now()){
  if(!hasWire)return false;
  if(!physicalName)return true;
  const age=now-Date.parse(state?.at);
  return state?.owner===owner&&state?.wired===true&&age>=0&&age<120000;
}
