import {execFileSync} from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,statSync} from 'node:fs';
import {resolve,dirname,relative,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {appVersion,userAgent} from '../src/runtime/version.mjs';
import {frame} from '../src/ui/screen.mjs';
import {capture,scenes} from '../docs/demo.mjs';
import {options,chooseOption} from '../src/ui/options.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const read=file=>readFileSync(resolve(root,file),'utf8');
const sha=file=>createHash('sha256').update(readFileSync(resolve(root,file))).digest('hex').toUpperCase();

test('live UI, probes, package metadata and changelog use one application version',()=>{
  const pkg=JSON.parse(read('package.json'));
  assert.equal(appVersion,pkg.version);
  assert.equal(userAgent,'VirtualRouter/'+pkg.version);
  const live={};
  frame([],100,8,'TUN',live);
  assert.ok(live.lines[0].includes('VirtualRouter v'+pkg.version+' '));
  assert.ok(read('CHANGELOG.md').includes('## '+pkg.version));
});

test('public overview and demo titles stay independent of the release number',()=>{
  const readme=read('README.md');
  assert.ok(!readme.includes(appVersion));
  assert.doesNotMatch(readme,/发布前核验|发布核验中|待核验|测试阶段|未发布|发布候选/);
  assert.ok(readme.includes('](docs/runtime.md)'));
  for(const name of Object.keys(scenes)){
    const {lines}=capture(name);
    assert.ok(lines[0].includes('DEMO')&&!lines[0].includes(appVersion),name);
  }
});

test('MIT license and runtime guide agree with the source distribution',()=>{
  const pkg=JSON.parse(read('package.json'));
  assert.equal(pkg.license,'MIT');
  assert.match(read('LICENSE'),/^MIT License\n\nCopyright \(c\) \d{4} VirtualRouter contributors\n/);
  assert.ok(read('README.md').includes('](LICENSE)'));
  const guide=read('docs/runtime.md');
  for(const line of read('scripts/runtime.sha256').split('\n').filter(l=>l.includes('  runtime/'))){
    const path=line.split('  ')[1];
    assert.ok(guide.includes(path.replaceAll('/','\\')),path);
  }
});

test('each documented screen matches the current console cells and the reviewed PNG',()=>{
  const manifest=JSON.parse(read('docs/captures.json'));
  const names=Object.keys(scenes).sort();
  const guide=read('docs/console.md'),home=read('README.md');
  assert.deepEqual(Object.keys(manifest).sort(),names);
  assert.deepEqual(readdirSync(resolve(root,'docs/images')).sort(),names.map(n=>n+'.png'));
  for(const name of names){
    const file='docs/images/'+name+'.png';
    assert.ok(guide.includes('](images/'+name+'.png)'),name);
    if(['dashboard','exits','connections','routes','settings'].includes(name))assert.ok(home.includes(']('+file+')'),name);
    const {cols,rows,lines}=capture(name);
    const frame=createHash('sha256').update(JSON.stringify(lines)).digest('hex');
    assert.deepEqual(manifest[name],{cols,rows,frame,png:sha(file).toLowerCase()},name+' changed; review and regenerate previews');
  }
});

test('console PNGs have exact cell dimensions, no text, location, EXIF or trailing bytes',()=>{
  const allowed=new Set(['IHDR','sRGB','gAMA','pHYs','IDAT','IEND']);
  for(const name of Object.keys(scenes)){
    const b=readFileSync(resolve(root,'docs/images',name+'.png'));
    const {cols,rows}=capture(name);
    assert.equal(b.toString('hex',0,8),'89504e470d0a1a0a',name);
    assert.equal(b.readUInt32BE(16),14*cols+24,name);
    assert.equal(b.readUInt32BE(20),32*rows+24,name);
    const chunks=[];
    let i=8;
    while(i<b.length){
      const size=b.readUInt32BE(i),type=b.toString('latin1',i+4,i+8);
      assert.ok(allowed.has(type),name+' contains '+type);
      chunks.push(type);
      i+=size+12;
      if(type==='IEND'){assert.equal(size,0);break}
    }
    assert.equal(i,b.length,name);
    assert.equal(chunks[0],'IHDR');
    assert.ok(chunks.includes('IDAT'));
    assert.equal(chunks.at(-1),'IEND');
  }
});

test('settings prompt discloses the full scope before clearing any TCP history',()=>{
  const item=options({}).find(row=>row.key==='clear'),ui={};
  chooseOption(ui,item,()=>assert.fail('clear needs explicit confirmation'));
  assert.equal(ui.prompt.action,'clear');
  assert.equal(ui.prompt.label,item.hint);
  assert.match(ui.prompt.label,/全部网络.*TCP 路径历史.*回退缓存/);
});

test('all local documentation links and section anchors resolve inside the source tree',()=>{
  const docs=['README.md','CHANGELOG.md','CONTRIBUTING.md','SECURITY.md',...readdirSync(resolve(root,'docs')).filter(n=>n.endsWith('.md')).map(n=>'docs/'+n)];
  for(const file of docs){
    for(const [,url] of read(file).matchAll(/\]\(([^)]+)\)/g)){
      if(url.startsWith('https://'))continue;
      const [path,anchor]=url.split('#');
      const target=resolve(root,path?dirname(file):'.',path||file);
      const local=relative(root,target);
      assert.ok(!isAbsolute(local)&&!local.startsWith('..'),file+' -> '+url);
      assert.ok(readdirSync(dirname(target)).includes(relative(dirname(target),target)),file+' -> check filename case '+url);
      const entry=statSync(target);
      assert.ok(entry.isFile()||entry.isDirectory(),file+' -> '+url);
      if(anchor){
        const headers=[...read(target).matchAll(/^#+ +(.+)$/gm)].map(([,s])=>s.trim().toLowerCase().replaceAll(' ','-'));
        assert.ok(headers.includes(anchor),file+' -> '+url);
      }
    }
  }
});

test('every runtime source is pinned and the PowerShell entry point references the same digests',()=>{
  const manifest='scripts/runtime.sha256';
  const lines=read(manifest).trimEnd().split('\n');
  const files=new Map(lines.map(line=>line.split('  ').reverse()));
  assert.equal(files.size,lines.length);
  const expected=['package.json','sites.json',...readdirSync(resolve(root,'src'),{recursive:true,withFileTypes:true})
    .filter(x=>x.isFile()).map(x=>relative(root,resolve(x.parentPath,x.name)).replaceAll('\\','/'))];
  for(const name of expected)assert.equal(files.get(name),sha(name),name);
  assert.equal(files.size,expected.length+2);
  const entry=read('VirtualRouter.ps1');
  assert.ok(entry.includes("manifestPin='"+sha(manifest)+"'"));
  assert.ok(entry.includes("checkerPin='"+sha('scripts/Check-Integrity.ps1')+"'"));
});

test('interactive launches, restarts and elevation stay in PowerShell',()=>{
  const pkg=JSON.parse(read('package.json'));
  for(const [cmd,mode] of Object.entries({start:'Start',monitor:'Monitor',restart:'Restart',stop:'Stop'})){
    assert.match(pkg.scripts[cmd],/^powershell\.exe .* -File .\/VirtualRouter\.ps1 /);
    assert.ok(pkg.scripts[cmd].endsWith(' '+mode));
  }
  const launcher=read('VirtualRouter.ps1');
  assert.doesNotMatch(launcher,/cmd\.exe|\.cmd\b|comspec/i);
  assert.match(launcher,/Start-Process -FilePath \$ps -Verb RunAs/);
  assert.match(launcher,/\$id\.User\.Value -ne \$Account/);
  assert.match(launcher,/'Restart'\s+\{'src\/console\.mjs','--tun','--restart'\}/);
  assert.match(launcher,/& \$node @invokeArgs/);
});
test('Terminal is preferred when installed, reused when already hosted and never used for noninteractive actions',()=>{
  const script=read('VirtualRouter.ps1');
  const policy=script.match(/function Get-PanelHost[\s\S]*?\n\}/)[0];
  assert.match(script,/if\(\$TerminalSession -and !\$inside\)/);
  assert.match(script,/Start-Process -FilePath \$terminal -ArgumentList \$wtArgs/);
  if(process.platform!=='win32')return;
  const check=policy+'\n'+[
    'foreach($action in "Start","Restart","Monitor","Dashboard"){',
    'if((Get-PanelHost $action $false $true) -ne "WindowsTerminal"){exit 1}',
    'if((Get-PanelHost $action $false $false) -ne "PowerShell"){exit 2}',
    'if((Get-PanelHost $action $true $true) -ne "CurrentTerminal"){exit 3}',
    '}',
    'foreach($action in "Check","Status","Devices","Sites","Routes","Stop"){',
    'if((Get-PanelHost $action $false $true) -ne "Inline"){exit 4}',
    '}'
  ].join('\n');
  execFileSync(resolve(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(check,'utf16le').toString('base64')],{timeout:15000,windowsHide:true});
});
