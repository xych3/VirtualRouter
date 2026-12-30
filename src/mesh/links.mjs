import {networkInterfaces} from 'node:os';
import {isIPv4} from 'node:net';
import {check,verifyEngine,keys,tail,verify,known} from './identity.mjs';
export function localNic(ip,ifaces=networkInterfaces()){
  return Object.keys(ifaces).find(k=>ifaces[k].some(x=>!x.internal&&x.address===ip));
}
export function wireFor(c,ifaces=networkInterfaces()){
  const w=c.wired;
  if(!w)return;
  const valid=x=>isIPv4(x)&&x.startsWith('169.254.');
  check(valid(w.local)&&valid(w.remote)&&w.local!==w.remote&&c.peers.some(p=>p.name===w.peer),'Invalid wired peer');
  const nic=localNic(w.local,ifaces);
  if(!nic)return;
  return {...w,nic};
}
export function independent(c){
  verifyEngine(c);

  return {Self:{},Peer:{},independent:true};
}
export function membership(c,only=false){
  if(only)return independent(c);
  let ts;
  try{ts=tail()}catch(e){
    if(/exit node/i.test(e.message))throw e;
    return independent(c);
  }
  if(!localNic(c.self.ip))return independent(c);
  verify(c,ts);
  return ts;
}
export function transports(c,ts){
  const normal=ts.independent?[]:keys(c).filter(p=>known(ts,p));
  const w=wireFor(c);
  if(!w)return normal;
  const p=keys(c,'wired-v1').find(x=>x.name===w.peer);
  return [...normal,{...p,tag:p.name+'@lan',bind:w.local,nic:w.nic,ip:w.remote}];
}
