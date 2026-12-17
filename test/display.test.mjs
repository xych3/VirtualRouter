import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {frame} from '../src/screen.mjs';

test('truecolor frame fills all rows without scrolling',()=>{
  for(const [cols,rows] of [[42,12],[100,30],[132,45]]){
    const text=frame([{text:'OK\x1b[2J',col:92}],cols,rows,'TUN');
    assert.equal(text.split('\x1b[48;2;13;22;38m'+' '.repeat(cols)).length,rows);
    assert.ok(text.includes('\x1b[48;2;27;44;69m'));
    assert.ok(text.includes('\x1b[38;2;121;234;192mOK'));
    assert.doesNotMatch(text,/\n|\x1b\[2J/);
  }
});
test('resize redraws and restore leaves the alternate screen once',()=>{
  const data=execFileSync(process.execPath,['--input-type=module','-e',[
    "import {notice,restore} from './src/screen.mjs'",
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
