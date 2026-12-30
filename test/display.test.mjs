import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {frame,appVersion} from '../src/ui/screen.mjs';

test('header first line displays semantic x.x.x version matching package.json',()=>{
  const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
  assert.match(pkg.version,/^\d+\.\d+\.\d+$/);
  assert.equal(appVersion,pkg.version);
  const out=frame([{text:'OK'}],80,20,'north   /   TUN');
  const firstRow=out.split('\x1b[2;1H')[0];
  assert.ok(firstRow.includes('VirtualRouter v'+pkg.version));
});

test('truecolor frame fills all rows without scrolling',()=>{
  for(const [cols,rows] of [[42,12],[100,30],[132,45]]){
    const text=frame([{text:'OK\x1b[2J',col:92}],cols,rows,'TUN');
    assert.equal(text.split('\x1b[48;2;13;22;38m'+' '.repeat(cols)).length,rows-1);
    assert.ok(text.includes('\x1b[48;2;25;38;56m'));
    assert.ok(text.includes('\x1b[38;2;121;234;192mOK'));
    assert.doesNotMatch(text,/\n|\x1b\[2J/);
  }
});
test('resize redraws and restore leaves the alternate screen once',()=>{
  const data=execFileSync(process.execPath,['--input-type=module','-e',[
    "import {notice,restore} from './src/ui/screen.mjs'",
    "Object.assign(process.stdout,{isTTY:true,columns:80,rows:25})",
    "notice('READY')","process.stdout.columns=120","process.stdout.emit('resize')",
    "restore()","restore()","process.stdout.emit('resize')"
  ].join(';')],{encoding:'utf8'});
  assert.equal(data.split('READY').length,3);
  assert.ok(data.includes(' '.repeat(120)));
  assert.ok(data.startsWith('\x1b[?1049h\x1b[?25l'));
  assert.ok(data.endsWith('\x1b[?1049l\x1b[?25h'));
  assert.equal(data.split('\x1b[?1049l').length,2);
});

test('unchanged rows are not repainted, changes replace content without a prior wipe',()=>{
  const cache={},list=[{text:'traffic'},{text:'steady'}];
  const first=frame(list,80,20,'TUN',cache);
  assert.match(first,/traffic/);
  assert.equal(frame(list,80,20,'TUN',cache),'');
  list[0].text='new';
  const update=frame(list,80,20,'TUN',cache);
  assert.ok(update.includes('new'+' '.repeat(77)));
  assert.ok(!update.includes(' '.repeat(80)));
  assert.doesNotMatch(update,/steady|VirtualRouter/);
  assert.ok(update.startsWith('\x1b[?2026h')&&update.endsWith('\x1b[?2026l'));
  assert.ok(frame(list,81,20,'TUN',cache).includes('steady'));
});

test('syncSize refreshes live dimensions from handle and bridged console resize messages',()=>{
  const data=execFileSync(process.execPath,['--input-type=module','-e',[
    "import {notice,syncSize,restore} from './src/ui/screen.mjs'",
    "let live=[80,25]",
    "Object.assign(process.stdout,{isTTY:true,columns:80,rows:25,_handle:{getWindowSize(a){a[0]=live[0];a[1]=live[1];return 0}}})",
    "notice('A')",
    "live=[110,34];notice('B')",
    "syncSize(135,42);notice('C')",
    "restore()"
  ].join(';')],{encoding:'utf8'});
  assert.ok(data.includes('\x1b[34;1H'));
  assert.ok(data.includes('\x1b[42;1H'));
  assert.ok(data.includes(' '.repeat(135)));
});
