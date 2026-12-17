import {init,read,save,trust,card,tail,verify,check,home,directory} from './identity.mjs';
import {join} from 'node:path';
import {readFileSync,existsSync} from 'node:fs';
const [mode,...args]=process.argv.slice(2);
if(mode==='init'){
  const c=init(...args);console.log(card(c.self));
}else if(mode==='join'){
  const c=read();for(const item of args.slice(1))trust(c,item);
  check([c.self,...c.peers].some(p=>p.name===args[0]),'Unpaired controller');
  c.controller=args[0];c.ipv6=true;save(c);console.log('Trusted peers:',c.peers.length);
}else if(mode==='card')console.log(card(read().self));
else if(mode==='devices'||mode==='sites'||mode==='routes'){
  const c=read(),path=join(home,'summary.json');
  const s=existsSync(path)?JSON.parse(readFileSync(path,'utf8')):{};
  if(mode==='devices'){
    console.table(directory(c,tail()).map(p=>{
      const r=s.records?.[p.name],live=r&&Date.now()-r.time<16000;
      return {alias:p.name,computer:p.host,tailnet:p.online?'up':'down',role:p.name===c.controller?'control':'peer',
        router:live?(r.tun?'TUN':'observe'):(!r&&c.self.name!==c.controller?'see control':'offline'),
        IPv4:live?r.via:'-',IPv6:live?r.v6:'-',connections:live?r.connections:'-',cache:live?r.cache:'-'};
    }));
  }else if(mode==='routes'){console.table(s.web?.table||[])}
  else{
    console.table((s.routes?.[0]?.tests||[]).map((t,index)=>Object.fromEntries([['HTTPS',t.label],['weight',t.weight],
      ...s.routes.map(r=>{const x=r.tests[index];return [r.name==='local'?c.self.name:r.name,x.code?x.code+' / '+x.ms+'ms':'connect error']})])));
  }
}else if(mode==='remove'){
  const c=read();c.peers=c.peers.filter(p=>p.name!==args[0]);save(c);
}else if(mode==='status'){
  const path=join(home,'summary.json');
  if(existsSync(path))console.log(readFileSync(path,'utf8'));
  else console.log('No snapshot');
}else{
  console.log('init <alias> <physical NIC> <engine.exe> | card | join <controller> <cards...> | remove <alias> | status | devices | sites | routes');
}
