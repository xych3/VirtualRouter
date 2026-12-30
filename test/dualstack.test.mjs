import {test} from 'node:test';
import assert from 'node:assert/strict';
import {confirmedV6,config} from '../src/routing/routes.mjs';
test('IPv6 exit requires a positive sample for the selected path',()=>{
 const rows=[{name:'local',v6:false},{name:'west@lan',v6:true}];
 assert.equal(confirmedV6(rows,'local'),'-');
 assert.equal(confirmedV6(rows,'west'),'-');
 assert.equal(confirmedV6([], 'west@lan'),'-');
 assert.equal(confirmedV6(rows,'west@lan'),'west@lan');
});
test('cable-only DNS uses TCP via selected relay and rejects private lookups',()=>{
 const peer={name:'west',tag:'west@lan',bind:'169.254.33.1',nic:'Ethernet',ip:'169.254.33.2',port:32001,rx:'a',tx:'b'};
 const dns=config({self:{ip:'100.75.0.1'},nic:'Ethernet',relayOnly:true,dns:'223.5.5.5'},[peer],true).engine.dns;
 assert.ok(dns.servers.every(s=>s.detour==='best'&&s.type==='tcp'&&s.server==='223.5.5.5'));
 assert.equal(dns.rules[0].action,'reject');
});
test('native interface DNS targets are hijacked only on the TUN and normal DNS uses the physical link',()=>{
 for(const ipv6 of [true,false]){
  const engine=config({self:{ip:'100.75.0.1'},nic:'Ethernet',dns:'192.0.2.1',ipv6},[],true).engine;
  const tun=engine.inbounds.find(i=>i.type==='tun'),dns=engine.dns;
  assert.equal(tun.dns_mode,'native');
  assert.equal(tun.dns_address.length,ipv6?2:1);
  assert.deepEqual(tun.dns_address,engine.route.rules.find(x=>x.action==='hijack-dns').ip_cidr.map(c=>c.split('/')[0]));
  assert.deepEqual(dns.servers[0],{tag:'system-dns',type:'udp',server:'192.0.2.1',bind_interface:'Ethernet'});
  assert.equal(dns.rules[0].server,'system-dns');
  assert.equal(dns.rules[1].server,'aaaa');
  assert.ok(dns.servers.every(s=>!('address' in s)));
 }
});
