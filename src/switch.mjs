// Only IPv4 TCP flows selected by the TUN rules visit this local switch.
// Never copy a request to a second connection. Change the next dial only.
import {createServer,connect,BlockList,isIPv4} from 'node:net';
import {randomBytes,createHmac} from 'node:crypto';
import {once} from 'node:events';
import {check} from './identity.mjs';
import {private4 as reserved} from './routes.mjs';

const loop='127.0.0.1';
const blocked=new BlockList();
for(const range of reserved){
  const [ip,len]=range.split('/');
  blocked.addSubnet(ip,Number(len));
}
const valid=(ip,port)=>isIPv4(ip)&&!blocked.check(ip)&&Number.isInteger(port)&&port>0&&port<65536;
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
  rows(now=Date.now()){
    const out=[];
    for(const [key,v] of this.cache){
      if(v.until<=now){this.cache.delete(key);continue}
      const id=createHmac('sha256',this.salt).update(key).digest('hex').slice(0,8);
      out.push({id,port:Number(key.split(':')[1]),bad:v.bad,via:v.good||'pending',ttl:Math.ceil((v.until-now)/1000)});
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
async function take(socket,length){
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
  const expected=auth(credentials);
  check((await take(socket,expected.length)).equals(expected),'Invalid local user');
  socket.write(Buffer.from([1,0]));
  const req=await take(socket,10);
  check(req.readUInt32BE(0)===0x05010001,'IPv4 CONNECT only');
  return req;
}
async function dial(socket,user,req){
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
export async function attachSwitch(plan,targets,log,decisions=new Decisions()){
  const cfg=plan.engine,local=credential();
  let order=['local'];
  const sockets=new Set();
  const web=[80,443];
  let stopped=false,relay=0,direct=0,bypasses=0,up=0,down=0;
  function watch(s){
    s.on('error',()=>s.destroy());
    s.setNoDelay(true);s.setTimeout(12000,()=>s.destroy());
    sockets.add(s);s.once('close',()=>sockets.delete(s));
    return s;
  }
  async function forward(input){
    const req=await request(input,local);
    const ip=req.subarray(4,8).join('.'),port=req.readUInt16BE(8);
    const rack=targets.some(t=>t.ip===ip&&t.port===port);
    check(valid(ip,port)&&(web.includes(port)||rack),'Outside policy');
    const key=ip+':'+port,selected=decisions.choose(key,order),using=selected!==order[0];
    const hop=plan.probes.find(p=>p.name===selected);
    const other=watch(connect({host:loop,port:hop.port}));
    let sent=false,received=false,failed=false,timer,started=0;
    const fail=()=>{
      if(stopped||failed||received)return;
      failed=true;
      decisions.fail(key,selected);
      log('TCP '+port+' no response via '+selected+' / retry on next dial');
    };
    if(using){direct++;bypasses++}else relay++;
    input.once('close',()=>{
      if(using)direct--;else relay--;
      clearTimeout(timer);
      if(sent&&!received&&Date.now()-started>=3000)fail();
      other.destroy();
    });
    other.once('close',()=>{
      if(sent&&!received&&!input.destroyed)fail();
      input.destroy();
    });
    try{await dial(other,{username:'probe',password:hop.password},req)}
    catch(e){if(!input.destroyed)fail();other.destroy();throw e}
    if(input.destroyed){other.destroy();return}
    input.setTimeout(0);other.setTimeout(0);
    input.write(Buffer.from([5,0,0,1,0,0,0,0,0,0]));
    input.once('data',()=>{
      sent=true;started=Date.now();
      if(!received)timer=setTimeout(fail,5000);
    });
    other.once('data',()=>{received=true;clearTimeout(timer);if(!failed)decisions.success(key,selected)});
    if(using){
      input.on('data',b=>{up+=b.length});
      other.on('data',b=>{down+=b.length});
    }
    input.pipe(other);other.pipe(input);
  }
  const server=createServer(s=>{watch(s);forward(s).catch(()=>s.destroy())});
  server.maxConnections=1024;
  server.listen({host:loop,port:0,exclusive:true});
  await once(server,'listening');
  const port=server.address().port;
  const close=()=>{
    stopped=true;server.close();
    for(const s of sockets)s.destroy();
  };
  server.on('error',()=>{log('Web switch failed');close()});

  cfg.outbounds.push({type:'socks',tag:'web',server:loop,server_port:port,version:'5',...local});
  const rules=cfg.route.rules;
  const route={inbound:['system'],network:'tcp',ip_version:4,action:'route',outbound:'web'};
  rules.push({...route,port:web});
  for(const t of targets)rules.push({...route,ip_cidr:[t.ip+'/32'],port:t.port});
  return {close,rank:list=>{order=[...new Set(list)]},stats:()=>({relay,alternate:direct,reroutes:bypasses,up,down,hits:decisions.hits,table:decisions.rows()})};
}
