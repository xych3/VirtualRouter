// Run from the project root on Windows with Chrome installed.
import {layout,theme} from '../src/screen.mjs';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
const tmp=mkdtempSync(join(tmpdir(),'vr-doc-'));
const now=new Date(2025,0,1,12).getTime();
const records={},devices=[];
for(const [i,name] of ['north','west'].entries()){
  devices.push({name,host:'DEMO-'+(i+1)});
  records[name]={tun:true,time:now-2000,via:'north',v6:'west',up:2048,down:32768,
    connections:12+i,hits:3,tx:1048576,rx:8388608,switches:1,reroutes:1,rows:[]};
}
const state={self:'north',controller:'north',online:true,policy:{prefer:'north',bonus:12},
  records,devices,routes:['local','west'].map((name,i)=>({name,ok:21-i,all:21,
    score:i?90.1:94.8,ms:i?98:72,v6:!!i,tests:['IEEE-Xplore','ACM-DL','Nature','Science'].map((label,j)=>({label,ok:true,ms:60+8*j}))})),
  web:{relay:'north',alternate:'west',reroutes:1,hits:3,table:[{id:'demo01',bad:['north'],port:443,via:'west',ttl:540}]}};
function capture(file,title,lines){
  const colors=theme;
  const body=lines.map(({col,text})=>'<div style="color:'+(colors[col]||theme.text)+'">'+text.replaceAll('&','&amp;').replaceAll('<','&lt;')+'</div>').join('');
  const path=join(tmp,file+'.html');
  writeFileSync(path,'<!doctype html><meta charset="utf-8"><style>body{margin:0;background:'+theme.background+';color:'+theme.title+';font:20px/29px Consolas,"Microsoft YaHei",monospace}header{background:'+theme.bar+';padding:14px 32px;margin-bottom:22px}div{white-space:pre;padding-left:24px;height:29px}</style><header>VirtualRouter &nbsp; / &nbsp; '+title+'</header>'+body);
  execFileSync(join(process.env.ProgramFiles,'Google/Chrome/Application/chrome.exe'),
    ['--headless','--disable-gpu','--no-first-run','--disable-background-networking','--user-data-dir='+join(tmp,file),
     '--window-size=1170,'+(110+lines.length*29),'--screenshot='+resolve('docs/images/'+file+'.png'),pathToFileURL(path).href],{stdio:'ignore',timeout:20000,windowsHide:true});
}
try{
  const result=execFileSync(process.execPath,['--test','--test-reporter=spec','test/*.test.mjs'],{encoding:'utf8',env:{...process.env,NO_COLOR:'1'}});
  const lines=result.trim().split(/\r?\n/);
  if(lines.some(x=>!/^([✔ℹ] |[√i] )/.test(x)||/[\\@:]|https?|\d+\.\d+\.\d+\./i.test(x.replace('HTTPS',''))))throw Error('Review test output before publishing');
  capture('tests','Node.js  /  Test run',[{text:'  > node --test --test-reporter=spec test/*.test.mjs',col:96},...lines.map(text=>({text:'  '+text,col:text.startsWith('✔')?92:37}))]);
  capture('console','DEMO  /  Synthetic data',layout(state,'DEMO',now-720000,now+90e3,101,30,now));
}finally{try{rmSync(tmp,{recursive:true,force:true,maxRetries:6})}catch{console.warn('Temporary browser profile still locked')}}
