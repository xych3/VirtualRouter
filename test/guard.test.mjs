import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';

test('Windows guard uses and restores a temporary lease only on verified backup',{skip:process.platform!=='win32'},t=>{
  const home=mkdtempSync(join(tmpdir(),'vr-guard-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const src=readFileSync(new URL('../src/platform/uplink-guard.ps1',import.meta.url),'utf8');
  writeFileSync(join(home,'link-tools.ps1'),readFileSync(new URL('../src/platform/link-tools.ps1',import.meta.url)));
  const mock=[
    '$script:round=0;$script:stubMetric=10',
    'function Get-Link($alias){',
    ' if($alias -eq "main"){return [pscustomobject]@{ifIndex=1;guid="test";cost=($script:stubMetric+10);manual=$true;metric=$script:stubMetric;ready=$true}}',
    ' return [pscustomobject]@{ifIndex=2;cost=400;ready=$true}',
    '}',
    'function Test-Link($link){',
    ' if($link.ifIndex -eq 2){if($script:round -le 4){return "failed"};return "healthy"}',
    ' $script:round++;if($script:round -le 5){return "failed"};return "healthy"',
    '}',
    'function Set-TestMetric($InterfaceIndex,$AddressFamily,$PolicyStore,$InterfaceMetric,$Confirm){',
    ' $script:stubMetric=$InterfaceMetric;Write-Output "$script:round/$InterfaceMetric"',
    '}'
  ].join('\n');
  const script=src.replace("Save-Health 'unknown'","throw;Save-Health 'unknown'").replaceAll('Set-NetIPInterface','Set-TestMetric')
    .replace('$ownerProcess=Get-Process -Id $Owner',()=>mock+'\n$ownerProcess=Get-Process -Id $PID')
    .replace('Local\\VirtualRouter-Uplink','Local\\VR-Test-'+process.pid)
    .replace(/  for\(\$tick=0;[^]*?\n  \}/,'  if($script:round -ge 8){break}');
  assert.ok(script.includes('function Set-TestMetric')&&!script.includes('Set-NetIPInterface'));
  const file=join(home,'guard.ps1');
  writeFileSync(file,script);
  writeFileSync(join(home,'device.json'),JSON.stringify({nic:'main',uplinkGuard:true,fallbackNics:['spare']}));
  const out=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',file],{
    env:{...process.env,VIRTUALROUTER_HOME:home},windowsHide:true,timeout:15000,encoding:'utf8'});
  assert.deepEqual(out.trim().split(/\s+/),['5/450','8/10']);
  assert.equal(existsSync(join(home,'uplink-lease.json')),false);
  const restored=JSON.parse(readFileSync(join(home,'uplink-health.json')));
  assert.equal(restored.leased,false);
  assert.equal(restored.selected,'main','restoration must be reflected in the same report');
  // A stop while the metric is leased must still run finally and undo it.
  writeFileSync(file,script.replace('if($script:round -ge 8){break}',()=>`if($script:round -ge 5){[IO.File]::WriteAllText($stopFile,'stop')}`));
  const stop=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',file],{
    env:{...process.env,VIRTUALROUTER_HOME:home},windowsHide:true,timeout:15000,encoding:'utf8'});
  assert.deepEqual(stop.trim().split(/\s+/),['5/450','5/10']);
  assert.ok(!existsSync(join(home,'uplink-lease.json')));
  assert.equal(JSON.parse(readFileSync(join(home,'uplink-health.json'))).selected,'spare');
  // The enrolled adapter is missing on restart, then rejoins. A different
  // interface using the same alias must never receive the saved metric.
  const journal=join(home,'uplink-lease.json');
  writeFileSync(journal,JSON.stringify({guid:'test',original:10,auto:false,applied:450}));
  const missing=script.replace('$script:stubMetric=10','$script:stubMetric=450')
    .replace('function Get-Link($alias){',()=>`function Get-Link($alias){
      if($alias -eq 'main' -and $script:round -eq 0){return}
      if($alias -eq 'main' -and $script:round -eq 1){return [pscustomobject]@{ifIndex=3;guid='other';metric=450;manual=$true;ready=$true;cost=460}}`)
    .replace('if($script:round -ge 8){break}','if($script:round -ge 3){break}');
  writeFileSync(file,missing);
  const resumed=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',file],{
    env:{...process.env,VIRTUALROUTER_HOME:home},windowsHide:true,timeout:15000,encoding:'utf8'});
  assert.equal(resumed.trim(),'2/10');
  assert.equal(existsSync(journal),false);
  assert.equal(JSON.parse(readFileSync(join(home,'uplink-health.json'))).selected,'main');
});
test('campus rescue requires simultaneous failures, the enrolled profile and cooldown',{skip:process.platform!=='win32'},t=>{
  const home=mkdtempSync(join(tmpdir(),'vr-rescue-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const src=readFileSync(new URL('../src/platform/uplink-guard.ps1',import.meta.url),'utf8');
  const body=src.slice(src.indexOf('   # Last resort:'),src.indexOf('   Save-Health $health $other $issue'))
    .replaceAll('& "$env:SystemRoot/System32/netsh.exe" wlan connect name="$($c.rescueProfile)" interface="$primary"|Out-Null','Write-Output "request-$i";$LASTEXITCODE=0')
    .replaceAll('Get-NetAdapter ','Get-StubNic ').replaceAll('Get-NetConnectionProfile ','Get-StubProfile ');
  assert.ok(body.includes('request-')&&!body.includes('netsh'));
  const script=[
    "$ErrorActionPreference='Stop'",
    "$c=@{homeProfile='lab';rescueProfile='campus'};$a=@{ifIndex=1}",
    "function Get-StubNic { @{Status='Up'} }",
    "function Get-StubProfile { @{Name=$stubProfile} }",
    "$nextRescue=[datetime]::MinValue;$bothBad=0;$health='failed'",
    "foreach($i in 1..18){",
    "$other=if($i -le 4){'healthy'}else{'down'}",
    "$stubProfile=if($i -le 8){'unrelated'}else{'lab'}",
    body,
    "}"
  ].join('\n');
  const file=join(home,'rescue.ps1');
  writeFileSync(file,script);
  const out=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',file],{
    windowsHide:true,timeout:10000,encoding:'utf8'});
  assert.equal(out.trim(),'request-9');
});
