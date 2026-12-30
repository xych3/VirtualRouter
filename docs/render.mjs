// Maintenance only. Run from a reviewed checkout on Windows, with no router or profile.
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {mkdirSync,writeFileSync} from 'node:fs';
import {cellSize} from '../src/ui/ui.mjs';
import {capture,scenes} from './demo.mjs';

const here=fileURLToPath(new URL('.',import.meta.url));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

// Preserve the console's exact cell widths, clipping, colors and emphasis.
function runs(line){
  let fg,bg,bold=false;
  const result=[];
  for(const match of line.matchAll(/\x1b\[([\d;]+)m|([^\x1b]+)/g)){
    if(match[1]){
      const [slot,mode,...rgb]=match[1].split(';').map(Number);
      if(slot===1||slot===22)bold=slot===1;
      else if((slot===38||slot===48)&&mode===2&&rgb.length===3){
        const color=(rgb[0]<<16)|(rgb[1]<<8)|rgb[2];
        if(slot===38)fg=color;else bg=color;
      }else throw Error('Unsupported style: '+match[1]);
    }else{
      const text=match[2];
      result.push({text,fg:fg??0,bg,bold,widths:Array.from(text,cellSize)});
    }
  }
  return result;
}

if(process.platform!=='win32')throw Error('PNG rendering requires Windows PowerShell and System.Drawing');
const frames=Object.keys(scenes).map(capture);
const ps=join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
const result=spawnSync(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',join(here,'render.ps1')],{
  input:JSON.stringify(frames.map(({cols,lines})=>({cols,rows:lines.map(runs)}))),
  encoding:'utf8',windowsHide:true,timeout:90000,maxBuffer:32*1024*1024
});
if(result.error)throw result.error;
if(result.status!==0)throw Error(result.stderr||'Rasterization failed');
const images=result.stdout.trim().split(/\r?\n/);
if(images.length!==frames.length)throw Error('Incomplete image set');
const manifest={};
mkdirSync(join(here,'images'),{recursive:true});
for(const [i,{name,cols,rows,lines}] of frames.entries()){
  const png=Buffer.from(images[i],'base64');
  if(png.toString('ascii',1,4)!=='PNG')throw Error('Invalid PNG for '+name);
  manifest[name]={cols,rows,frame:sha(JSON.stringify(lines)),png:sha(png)};
  writeFileSync(join(here,'images',name+'.png'),png);
  console.log(name,cols+'x'+rows,Math.round(png.length/1024)+' KiB');
}
writeFileSync(join(here,'captures.json'),JSON.stringify(manifest,null,2)+'\n');
