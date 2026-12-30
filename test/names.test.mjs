import test from 'node:test';
import assert from 'node:assert/strict';
import {hostname,parseDns,enableNames,observations} from '../src/traffic/names.mjs';
import {meter} from '../src/traffic/traffic.mjs';
import {dashboard,handle,pointer,uiState} from '../src/ui/ui.mjs';
const address='192.0.2.17';
const flow=(type,id='a',host='www.example.org')=>({id,upload:12,download:5,chains:['local'],
  metadata:{type,network:'tcp',destinationIP:address,destinationPort:443,host,processPath:'C:/private/Demo.exe'}});
test('only local TCP and UDP handshakes on 443 can supply observed names',()=>{
  const rules=[{action:'hijack-dns'},{outbound:'best'}];
  enableNames({engine:{route:{rules}}});
  assert.equal(rules.length,4);
  assert.deepEqual(rules.slice(1,3).map(r=>[r.inbound,r.network,r.port,r.sniffer,r.action,r.override_destination]),
    [[['system'],'tcp',443,['tls'],'sniff',undefined],[['system'],'udp',443,['quic'],'sniff',undefined]]);
  for(const s of ['127.0.0.1','2001:db8::1','bad\x1b.target','https://example.org','a..b','a.test/path'])assert.equal(hostname(s),'');
  assert.equal(hostname('ExaMple.Org.'),'example.org');
});
test('ambiguity and TTL survive lookup, remote incoming hosts are ignored',()=>{
  const names=observations(),endpoint=address+':443';
  const a=flow('tun/system'),b=flow('tun/system','b','b.example.org'),remote=flow('shadowsocks/in-box','c','private.invalid');
  const seen=names([a,b,remote],100);
  assert.deepEqual(seen(endpoint),['b.example.org','www.example.org']);
  assert.deepEqual(names([],600100)(endpoint),[]);
  const hints=parseDns(address+' www.example.org 90\n'+address+' expired.net 0\n192.0.2.2 another.net 10',new Set([address]),300);
  assert.equal(hints.size,1);assert.deepEqual([...hints.get(address)],[['www.example.org',60300]]);
  const m=meter('home')([a,b,remote],3000);
  assert.equal(m.detail.raw.find(r=>r.inbound).host,'');
  assert.doesNotMatch(JSON.stringify(m),/private/);
  assert.doesNotMatch(JSON.stringify(m.totals),/example|192\.0\.2/);
});
test('inline children, IP confirmation and route hints remain local and searchable',()=>{
  const {detail,totals}=meter('home')([flow('tun/system'),flow('tun/system','b','two.example.org')],3000);
  detail.routes=[{id:'0123abcd',address,endpoint:address+':443',names:['www.example.org','two.example.org'],bad:['peer'],via:'local',ttl:66}];
  const s={self:'home',records:{home:{tun:true}},traffic:totals,detail},u=uiState(),events=[];
  const key=k=>handle(u,k.length===1?k:'',{name:k},s,e=>events.push(e));
  const draw=()=>dashboard(s,u,130,30).map(x=>x.text).join('\n');
  draw();pointer(u,1,u.hits.find(x=>x.index===0).y,0,key);
  assert.match(draw(),/two\.example\.org/);assert.equal(u.page,0);assert.equal(u.count,3);
  const child=u.hits.find(x=>x.index===1),ip=child.cells.find(x=>x.kind==='ip').x;
  pointer(u,ip,child.y,0,key,false,100);draw();assert.ok(!u.prompt);
  pointer(u,ip,child.y,0,key,false,990);draw();assert.ok(!u.prompt);
  pointer(u,ip,child.y,0,key,true,1040);assert.ok(!u.prompt);assert.ok(u.inspect);
  key('i');assert.equal(u.prompt.id.value,address);
  key('escape');key('left');draw();assert.equal(u.count,1);
  u.query='two.example';draw();assert.equal(u.count,2);assert.equal(u.items[1].id,'b');
  key('3');assert.match(draw(),/192\.0\.2\.17:443/);assert.equal(u.count,2);
  key('4');const text=draw();
  assert.match(text,/#0123abcd/);assert.match(text,/192\.0\.2\.17:443/);assert.match(text,/~www\.example\.org/);
  assert.equal(events.length,0);
});
test('expanded rows align their counters and respect visibility, sorting stays per tab',()=>{
  const sample=meter('home'),active=flow('tun/system'),idle=flow('tun/system','b','idle.example.org');
  sample([active,idle],1000);
  active.download+=100;
  const {detail,totals}=sample([active,idle],3500);
  const s={self:'home',pool:{idle:false},records:{home:{tun:true}},traffic:totals,detail};
  const u=uiState(),key=k=>handle(u,k.length===1?k:'',{name:k},s,()=>assert.fail());
  const draw=(w=130)=>dashboard(s,u,w,30);
  draw();key('return');
  for(const w of [80,96,119,140]){
    draw(w);
    const group=u.hits.find(x=>x.index===0),child=u.hits.find(x=>x.index===1);
    assert.equal(u.count,2);assert.equal(child.item.id,'a');
    for(const c of group.cells.filter(c=>[1,2,3].includes(c.sort))){
      assert.ok(child.cells.some(x=>x.x===c.x&&x.text.length===c.text.length));
    }
  }
  const sort=column=>{
    const h=u.hits.find(x=>x.sort===column);
    pointer(u,h.x,h.y,0,key);
  };
  sort(6);key('3');draw();sort(10);
  key('1');draw();assert.equal(u.sort,6);assert.equal(u.count,2);
  key('3');draw();assert.equal(u.sort,10);assert.equal(u.count,1);
});
