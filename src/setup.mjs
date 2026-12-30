import {confirmedV6} from './routing/routes.mjs';
import {init,read,save,withEngine,removePeer,trust,card,tail,verify,check,home,directory} from './mesh/identity.mjs';
import {join} from 'node:path';
import {readFileSync,existsSync} from 'node:fs';
const [mode,...args]=process.argv.slice(2);
if(mode==='uplinks'){
  const {scan,install}=await import('./routing/discovery.mjs');
  const plan=await scan();
  for(const r of plan.summary)console.log(r.name,r.ok+'/'+r.total,'p50',r.median,'p90',r.p90,r.ready?'ready':'degraded');
  console.log(plan.text);
  if(args.includes('--apply')){
    await install(plan);
    console.log('Verified pair saved. Restart the router to apply.');
  }
}else if(mode==='init'){
  const c=init(...args);console.log(card(c.self));
}else if(mode==='engine'){
  check(args.length===1,'Specify one verified sing-box executable');
  save(withEngine(read(),args[0]));
  console.log('Engine validated and saved. Restart the router to apply.');
}else if(mode==='join'){
  const c=read();for(const item of args.slice(1))trust(c,item);
  check([c.self,...c.peers].some(p=>p.name===args[0]),'Unpaired controller');
  c.controller=args[0];c.ipv6=true;save(c);console.log('Trusted peers:',c.peers.length);
}else if(mode==='card')console.log(card(read().self));
else if(mode==='devices'||mode==='sites'||mode==='routes'){
  const c=read(),path=join(home,'summary.json');
  const s=existsSync(path)?JSON.parse(readFileSync(path,'utf8')):{};
  if(mode==='devices'){
    let ts;
    try{ts=tail()}catch{ts={Self:{},Peer:{}}}
    console.table(directory(c,ts).filter(p=>p.name===c.self.name||Date.now()-s.records?.[p.name]?.time<16000).map(p=>{
      const r=s.records?.[p.name],live=r&&Date.now()-r.time<16000;
      return {alias:p.name,computer:p.host,tailnet:p.online?'up':'down',role:p.name===(s.controller||c.controller)?'control':'peer',
        router:live?(r.tun?'TUN':'observe'):(!r&&c.self.name!==c.controller?'see control':'offline'),
        IPv4:live?r.via:'-',IPv6:live?confirmedV6(r.rows||[],r.v6):'-',connections:live?r.connections:'-',cache:live?r.cache:'-'};
    }));
  }else if(mode==='routes'){console.table(s.web?.table||[])}
  else{
    console.table((s.routes?.slice().sort((a,b)=>b.all-a.all)[0]?.tests||[]).map((t,index)=>Object.fromEntries([['HTTPS',t.label],['weight',t.weight],
      ...s.routes.map(r=>{const x=r.tests.find(i=>i.label===t.label);return [r.name==='local'?c.self.name:r.name,!x?'-':x.code?x.code+' / '+x.ms+'ms':'connect error']})])));
  }
}else if(mode==='remove'){
  save(removePeer(read(),args[0]));
  console.log('Pairing removed locally. Verify that the running worker has reloaded.');
}else if(mode==='status'){
  const path=join(home,'summary.json');
  if(existsSync(path))console.log(readFileSync(path,'utf8'));
  else console.log('No snapshot');
}else{
  console.log('init <alias> <physical NIC> <engine.exe> | engine <engine.exe> | card | join <controller> <cards...> | remove <alias> | uplinks [--apply] | status | devices | sites | routes');
}
