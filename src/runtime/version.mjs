import {readFileSync} from 'node:fs';

function readVersion(){
  try{
    const v=JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8')).version;
    if(/^\d+\.\d+\.\d+$/.test(v))return v;
  }catch{}
  return 'unknown';
}
export const appVersion=readVersion();
export const userAgent='VirtualRouter/'+appVersion;
// Local summary schema. Its consumers do not negotiate an application release.
export const summaryVersion=20;
