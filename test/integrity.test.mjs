import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,readFileSync,cpSync,mkdirSync,copyFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';

test('a modified executable or script fails the manifest check before any payload runs',
 {skip:!process.env.VR_ENGINE||process.platform!=='win32',timeout:30000},t=>{
  const root=fileURLToPath(new URL('../',import.meta.url));
  const folder=mkdtempSync(join(tmpdir(),'vr-integrity-'));
  t.after(()=>rmSync(folder,{recursive:true,force:true,maxRetries:3}));
  const manifest=readFileSync(join(root,'VirtualRouter.ps1'),'utf8').match(/manifestPin='([A-F0-9]{64})'/)[1];
  for(const name of ['src','scripts','sites.json','package.json'])cpSync(join(root,name),join(folder,name),{recursive:true});
  const bin=join(folder,'runtime','2026.12');
  mkdirSync(bin,{recursive:true});
  const node=join(bin,'node.exe');
  writeFileSync(node,'inert placeholder');
  const validate=()=>execFileSync(join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',join(folder,'scripts/Check-Integrity.ps1'),'-Expected',manifest],
    {windowsHide:true,stdio:'pipe',timeout:10000});
  assert.throws(validate,/Integrity check failed: runtime\/2026.12\/node.exe/);
  copyFileSync(process.execPath,node);
  copyFileSync(process.env.VR_ENGINE,join(bin,'sing-box.exe'));
  validate();
  const origSites=readFileSync(join(folder,'sites.json'),'utf8');
  writeFileSync(join(folder,'sites.json'),'[[\"Bad\",\"https://bad.example/\",1]]');
  assert.throws(validate,/Integrity check failed: sites.json/);
  writeFileSync(join(folder,'sites.json'),origSites);
  writeFileSync(join(folder,'rogue.dll'),'inert');
  assert.throws(validate,/Unexpected root file/);
  rmSync(join(folder,'rogue.dll'));
  writeFileSync(join(folder,'unexpected.ps1'),'# inert');
  assert.throws(validate,/Unexpected root file/);
  rmSync(join(folder,'unexpected.ps1'));
  writeFileSync(join(folder,'src','extra.cmd'),'rem inert');
  assert.throws(validate,/Unexpected runtime file/);
  rmSync(join(folder,'src','extra.cmd'));
  writeFileSync(join(folder,'src','package.json'),'{}');
  assert.throws(validate,/Unexpected runtime file/);
  rmSync(join(folder,'src','package.json'));
  writeFileSync(join(folder,'scripts','extra.ps1'),'exit 0');
  assert.throws(validate,/Unexpected script file/);
  rmSync(join(folder,'scripts','extra.ps1'));
  writeFileSync(join(folder,'src','router.mjs'),'// inert');
  assert.throws(validate,/Integrity check failed: src\/router.mjs/);
});
