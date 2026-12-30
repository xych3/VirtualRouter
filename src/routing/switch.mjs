import {DialGuard} from '../traffic/flows.mjs';
// Only TCP flows selected by the TUN rules visit this local switch.
// Never copy a request to a second connection. Change the next dial only.
import {createServer,connect,BlockList,isIPv4,isIPv6} from 'node:net';
import {randomBytes,createHmac} from 'node:crypto';
import {once} from 'node:events';
import {check} from '../mesh/identity.mjs';
import {private4 as reserved,special6} from './routes.mjs';
import {endpoint,fields} from './experience.mjs';

const loop='127.0.0.1';
const blocked=new BlockList();
for(const range of reserved){
  const [ip,len]=range.split('/');
  blocked.addSubnet(ip,Number(len));
}
for(const range of special6){
  const [ip,len]=range.split('/');
  blocked.addSubnet(ip,Number(len),'ipv6');
}
export const publicTarget=(ip,port)=>Number.isInteger(port)&&port>0&&port<65536&&
  (isIPv4(ip)?!blocked.check(ip):isIPv6(ip)&&/^[23][a-f0-9]{3}:/i.test(ip)&&!blocked.check(ip,'ipv6'));
function address(req){
  if(req[3]===1)return req.subarray(4,8).join('.');
  const groups=Array.from({length:8},(_,i)=>req.readUInt16BE(4+2*i).toString(16));
  return new URL('http://['+groups.join(':')+']/').hostname.slice(1,-1);
}
// Use the first response timing of independent, already-opened web connections.
// Each path has a bounded window. No additional dials, payloads or persistent keys.
export class DelayWatch {
  #paths=new Map();
  #last=-Infinity;
  observe(path,ip,elapsed,now=Date.now()){
    let samples=this.#paths.get(path);
    if(!samples)this.#paths.set(path,samples=new Map());
    this.#prune(samples,now);
    samples.delete(ip);
    if(samples.size>=64)samples.delete(samples.keys().next().value);
    samples.set(ip,{at:now,slow:elapsed>=1800});
  }
  #prune(samples,now){
    for(const [ip,s] of samples)if(now-s.at>20000||s.at>now)samples.delete(ip);
  }
  take(enabled,now=Date.now()){
    if(now-this.#last<90000)return false;
    for(const [path,samples] of this.#paths){
      this.#prune(samples,now);
      if(samples.size<3||!enabled(path))continue;
      const slow=[...samples.values()].filter(s=>s.slow);
      if(slow.length<3||slow.length<samples.size*.6||slow.at(-1).at-slow[0].at<3000)continue;
      this.#paths.clear();
      this.#last=now;
      return true;
    }
    return false;
  }
}
export class Decisions {
  cache=new Map();salt=randomBytes(16);hits=0;
  choose(key,order,now=Date.now()){
    const v=this.cache.get(key);
    if(!v||v.until<=now){this.cache.delete(key);return order[0]}
    if(order.includes(v.good)){this.hits++;return v.good}
    return order.find(x=>!v.bad.includes(x))||order[0];
  }
  fail(key,path,now=Date.now()){
    let v=this.cache.get(key);
    if(!v||v.until<=now)v={bad:[]};
    if(v.good===path)v.good=null;
    if(!v.bad.includes(path))v.bad.push(path);
    v.until=now+180000;
    if(!this.cache.has(key)&&this.cache.size>=1024)this.cache.delete(this.cache.keys().next().value);
    this.cache.set(key,v);
  }
  success(key,path,now=Date.now()){
    const v=this.cache.get(key);
    if(!v||v.until<=now||v.good||v.bad.includes(path))return;
    v.good=path;v.until=now+600000;
  }
  rows(now=Date.now(),privateView=false){
    const out=[];
    for(const [key,v] of this.cache){
      if(v.until<=now){this.cache.delete(key);continue}
      const id=createHmac('sha256',this.salt).update(key).digest('hex').slice(0,8);
      out.push({id,...(privateView?fields(key):{port:fields(key).port}),bad:v.bad,via:v.good||'pending',ttl:Math.ceil((v.until-now)/1000)});
    }
    return out;
  }
}
function credential(){
  return {username:'VirtualRouter',password:randomBytes(24).toString('hex')};
}
function auth({username,password}){
  return Buffer.concat([Buffer.from([1,username.length]),Buffer.from(username),Buffer.from([password.length]),Buffer.from(password)]);
}
export async function take(socket,length){
  let b;
  while(!(b=socket.read(length))){
    if(socket.destroyed||socket.readableEnded)throw Error('Socket closed');
    await new Promise((yes,no)=>{
      const cleanup=()=>{socket.off('readable',ok);socket.off('close',fail);socket.off('end',fail)};
      const ok=()=>{cleanup();yes()},fail=()=>{cleanup();no(Error('Socket ended'))};
      socket.once('readable',ok);socket.once('close',fail);socket.once('end',fail);
    });
  }
  return b;
}
async function request(socket,credentials){
  const [version,n]=await take(socket,2);
  check(version===5&&n>0&&(await take(socket,n)).includes(2),'Expected SOCKS5 auth');
  socket.write(Buffer.from([5,2]));
  const login=await take(socket,auth(credentials[0]).length);
  const kind=credentials.findIndex(c=>login.equals(auth(c)));
  check(kind!==-1,'Invalid local user');
  socket.write(Buffer.from([1,0]));
  const head=await take(socket,4);
  check(head[0]===5&&head[1]===1&&head[2]===0&&[1,4].includes(head[3]),'IP CONNECT only');
  const req=Buffer.concat([head,await take(socket,head[3]===1?6:18)]);
  return {req,kind};
}
export async function dial(socket,user,req){
  socket.write(Buffer.from([5,1,2]));
  check((await take(socket,2)).readUInt16BE(0)===0x0502,'Auth refused');
  socket.write(auth(user));
  check((await take(socket,2)).readUInt16BE(0)===256,'Auth failed');
  socket.write(req);
  const reply=await take(socket,4);
  check(reply[0]===5&&reply[1]===0,'Dial failed');
  const size=reply[3]===1?4:reply[3]===4?16:(await take(socket,1))[0];
  await take(socket,size+2);
}
export function transferOrder(order,prefer){
  return prefer&&order.includes('local')?['local',...order.filter(x=>x!=='local')]:order;
}
export async function attachSwitch(plan,targets,log,decisions=new Decisions(),policy={ports:[],servers:[]},webEnabled=true,learning,experience){
  const cfg=plan.engine,local=credential(),guard=new DialGuard();
  const credentials=learning?[local,credential(),credential()]:[local];
  const history=webEnabled?experience?.history:null;
  const scope=()=>learning?.key||experience?.scope;
  let revision=0,epoch=learning?.epoch;
  function refreshNetwork(){
    if(epoch!==learning?.epoch){decisions.cache.clear();epoch=learning.epoch}
  }
  let order=['local'],planner,preferences=()=>({transfer:true,learned:true});
  const hops=new Map();
  const sockets=new Set();
  const web=[...new Set([...(webEnabled?[80,443]:[]),...policy.ports])];
  const endpoints=[...targets,...policy.servers.filter(s=>!web.includes(s.port))];
  const delays=new DelayWatch();
  let preferred=0,transit=0;
  let stopped=false,relay=0,direct=0,bypasses=0,up=0,down=0;
  function watch(s){
    s.on('error',()=>s.destroy());
    s.setNoDelay(true);s.setTimeout(12000,()=>s.destroy());
    sockets.add(s);s.once('close',()=>sockets.delete(s));
    return s;
  }
  async function forward(input){
    const {req,kind}=await request(input,credentials);
    refreshNetwork();
    const generation=epoch;
    const ip=address(req),port=req.readUInt16BE(req.length-2);
    const match=t=>t.ip===ip&&t.port===port;
    const transfer=kind===1||policy.ports.includes(port)||policy.servers.some(match);
    const learned=learning?.has(ip);
    const settings=preferences();
    const prefer=transfer&&settings.transfer||learned&&settings.learned;
    check(publicTarget(ip,port)&&(history&&experience.allTcp||kind!==0||web.includes(port)||endpoints.some(match)),'Outside policy');
    if(learned&&!transfer)learning.hits++;
    const key=endpoint(ip,port),paths=transferOrder(planner?.(key,prefer)??order,prefer);
    check(paths.length,'No available exit');
    const adaptive=history&&settings.adaptive&&!prefer;
    const token=revision,network=scope();
    const stale=()=>stopped||generation!==learning?.epoch||token!==revision;
    const ranked=adaptive?history.rank(network,key,paths,experience.context(key)):paths;
    let selected=adaptive?ranked[0]:decisions.choose(key,paths);
    let sent=false,received=false,failed=false,timer,correctTimeout,started=0,other;
    let dialAt=0,connectMs=0;
    const timing=()=>{
      if(!isIPv4(ip)||!dialAt||prefer||transfer||kind!==0||!webEnabled||![80,443].includes(port)||settings.ip4?.mode==='fixed')return;
      const elapsed=started?connectMs+Date.now()-started:Date.now()-dialAt;
      if(started||elapsed>=1800)delays.observe(selected,ip,elapsed);
    };
    const fail=(timeout=false)=>{
      if(stopped||failed||received)return;
      failed=true;
      if(stale())return;
      timing();
      if(adaptive&&timeout)correctTimeout=history.timeout(network,key,selected);
      else if(adaptive)history.record(network,key,selected,null);
      else decisions.fail(key,selected);
      if(selected==='local'&&prefer)learning?.fail(ip,generation);
      log('TCP '+port+' no response via '+selected+' / retry on next dial');
    };
    // Retry only a failed SOCKS CONNECT. Once connected, no bytes may be replayed.
    const begin=Date.now();
    const attempts=[selected];
    if(adaptive){
      // At most two alternatives, only before CONNECT succeeds.
      attempts.push(...ranked.slice(1,3));
    }else if(prefer||planner){
      const bad=decisions.cache.get(key)?.bad||[];
      const alternative=paths.find(x=>x!==selected&&!bad.includes(x))??paths.find(x=>x!==selected);
      if(alternative)attempts.push(alternative);
    }
    for(const path of attempts){
      if(input.destroyed||stale()||Date.now()-begin>=10500)throw Error('Dial expired');
      if(path!==attempts[0]&&planner&&!planner(key,prefer).includes(path))throw Error('Path withdrawn');
      selected=path;failed=false;
      const hop=plan.probes.find(p=>p.name===path);
      if(!hop)throw Error('Unknown path');
      const routeKey=key+'@'+path;
      if(guard.blocked(routeKey)){
        if(path===attempts.at(-1))throw Error('Dial cooldown');
        continue;
      }
      dialAt=Date.now();
      other=watch(connect({host:loop,port:hop.port,allowHalfOpen:true}));
      const abort=()=>other.destroy();
      input.once('close',abort);
      if(prefer||planner)other.setTimeout(Math.max(1,Math.min(4200,10500-(Date.now()-begin))));
      try{
        await dial(other,{username:'probe',password:hop.password},req);
        connectMs=Date.now()-dialAt;
        guard.success(routeKey);
        break;
      }catch(e){
        other.destroy();
        if(input.destroyed||stopped)return;
        guard.fail(routeKey);fail();
        if(path===attempts.at(-1))throw e;
      }finally{input.off('close',abort)}
    }
    if(input.destroyed||other.destroyed){other.destroy();input.destroy();return}
    let map=hops.get(key);
    if(!map)hops.set(key,map=new Map());
    map.set(selected,(map.get(selected)||0)+1);
    const using=selected!==paths[0];
    if(prefer){if(selected==='local')preferred++;else transit++}
    if(using){direct++;bypasses++}else relay++;
    input.once('close',()=>{
      if(map.get(selected)===1)map.delete(selected);else map.set(selected,map.get(selected)-1);
      if(!map.size)hops.delete(key);
      if(prefer){if(selected==='local')preferred--;else transit--}
      if(using)direct--;else relay--;
      clearTimeout(timer);
      if(sent&&!received&&Date.now()-started>=3000)fail();
      if(!input.readableEnded||!input.writableFinished)other.destroy();
    });
    const first=port===22||[21,25,110,143,220,587,873].includes(port);
    other.once('end',()=>{if((sent||first)&&!received&&!input.destroyed)fail()});
    other.once('close',()=>{
      if((sent||first)&&!received&&!input.destroyed)fail();
      if(!other.readableEnded||!other.writableFinished)input.destroy();
    });
    // Normal FIN only closes one direction. Bound abandoned half-open sockets.
    const drain=()=>{input.setTimeout(120000);other.setTimeout(120000)};
    input.once('end',drain);other.once('end',drain);
    input.setTimeout(0);other.setTimeout(0);
    input.write(Buffer.from([5,0,0,1,0,0,0,0,0,0]));
    if(first)timer=setTimeout(fail,5000,true);
    input.once('data',()=>{
      sent=true;started=Date.now();
      if(!timer&&!received)timer=setTimeout(fail,5000,true);
    });
    other.once('data',()=>{
      received=true;clearTimeout(timer);
      if(stale())return;
      const elapsed=started?connectMs+Date.now()-started:Date.now()-dialAt;
      if(failed){
        correctTimeout?.(elapsed);
        return;
      }
      timing();
      if(adaptive)history.record(network,key,selected,elapsed);
      else decisions.success(key,selected);
      if(settings.learned&&transfer&&selected==='local')learning?.response(ip,Date.now()-begin,generation);
    });
    if(using){
      input.on('data',b=>{up+=b.length});
      other.on('data',b=>{down+=b.length});
    }
    input.pipe(other);other.pipe(input);
  }
  const server=createServer({allowHalfOpen:true},s=>{watch(s);forward(s).catch(()=>s.destroy())});
  server.maxConnections=1024;
  server.listen({host:loop,port:0,exclusive:true});
  await once(server,'listening');
  const port=server.address().port;
  const close=()=>{
    stopped=true;server.close();history?.close();
    for(const s of sockets)s.destroy();
  };
  server.on('error',()=>{log('Web switch failed');close()});

  cfg.outbounds.push({type:'socks',tag:'web',server:loop,server_port:port,version:'5',...local});
  const rules=cfg.route.rules;
  const route={inbound:['system'],network:'tcp',ip_version:4,action:'route',outbound:'web'};
  if(learning){
    const tag='learned-hosts';
    (cfg.route.rule_set??=[]).push({tag,type:'local',format:'source',path:learning.path});
    for(const [i,name] of ['transfer','learned'].entries()){
      cfg.outbounds.push({type:'socks',tag:'direct-'+name,server:loop,server_port:port,version:'5',...credentials[i+1]});
    }
    rules.push({...route,process_name:['ssh.exe','scp.exe','sftp.exe','rsync.exe','WinSCP.exe','XshellCore.exe','Xftp.exe','filezilla.exe'],outbound:'direct-transfer'},
      {...route,rule_set:[tag],outbound:'direct-learned'});
  }
  const broad=!!history&&experience.allTcp===true;
  if(broad)rules.push({...route});
  else if(web.length)rules.push({...route,port:web});
  const six=[];
  if(history&&(broad||web.length))six.push({...route,ip_version:6,ip_cidr:['2000::/3'],...(broad?{}:{port:web})});
  for(const t of endpoints){
    check(publicTarget(t.ip,t.port),'Invalid TCP target');
    if(isIPv6(t.ip))six.push({...route,ip_version:6,ip_cidr:[t.ip+'/128'],port:t.port});
    else rules.push({...route,ip_cidr:[t.ip+'/32'],port:t.port});
  }
  const i6=rules.findIndex(r=>r.outbound==='best6');
  if(six.length)rules.splice(i6<0?rules.length:i6,0,...six);
  const reset=()=>{revision++;decisions.cache.clear()};
  const rows=(now,local=false)=>{
    refreshNetwork();
    const temporary=decisions.rows(now,local);
    const learned=history?history.rows(scope(),now,local,local?1024:64):[];
    return [...temporary,...learned];
  };
  return {close,delays,privateRows:now=>rows(now,true),pool:(fn,settings)=>{planner=fn;if(settings)preferences=settings},
    reset,clear:()=>{reset();history?.clear()},
    exit:key=>hops.get(key)?.size===1?[...hops.get(key).keys()][0]:undefined,
    rank:list=>{order=[...new Set(list)]},stats:()=>({limited:guard.limited,learning:learning?.stats(),preferred,transit,relay,alternate:direct,reroutes:bypasses,up,down,hits:decisions.hits+(history?.hits||0),saved:!!history?.file&&!history.error,entries:history?.records.size||0,table:rows(Date.now()).slice(0,64)})};
}
