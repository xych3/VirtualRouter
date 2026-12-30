param([int]$Owner,[switch]$Check,[switch]$RestoreOnly)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$root=if($env:VIRTUALROUTER_HOME){$env:VIRTUALROUTER_HOME}else{Join-Path $env:LOCALAPPDATA VirtualRouter}
$c=Get-Content (Join-Path $root device.json) -Raw -Encoding UTF8|ConvertFrom-Json
$wiredWatch=(!$c.uplinkGuard -and $c.wired -and !@($c.fallbackNics|Where-Object {$_}).Count)
if(!$c.uplinkGuard -and !$wiredWatch -and !$Check -and !$RestoreOnly){exit}
foreach($k in 'backupProfile','homeProfile','rescueProfile'){
 $v=$c.$k
 if($null -ne $v -and ($v -isnot [string] -or $v.Length -gt 256 -or $v -match '[\x00-\x1f\x7f"<>]')){throw "Invalid $k"}
}
$primary=$c.nic
$secondary=@($c.fallbackNics)[0]
if(!$primary -or (!$RestoreOnly -and !$wiredWatch -and (!$secondary -or $primary -eq $secondary))){throw 'Invalid uplink pair'}
. (Join-Path $PSScriptRoot 'link-tools.ps1')
function Test-Link($link){
 if(!$link.ready){return 'down'}
 if(!$script:endpoint){$script:endpoint=Get-Control}
 $ctlJob=Start-LinkCheck $link $script:endpoint
 $site1=Start-LinkCheck $link 'https://www.baidu.com/'
 $site2=Start-LinkCheck $link 'https://www.microsoft.com/'
 $null=[Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($ctlJob,$site1,$site2),6500)
 $ctl=$ctlJob.IsCompleted -and $ctlJob.Result
 $web=($site1.IsCompleted -and $site1.Result) -or ($site2.IsCompleted -and $site2.Result)
 if($Check){Write-Host "control=$ctl public=$web"}
 if($ctl -and $web){return 'healthy'}
 if(!$ctl -and !$web){return 'failed'}
 if($web){return 'public-only'}
 return 'control-only'
}
if($Check){
 foreach($alias in $primary,$secondary){if(!$alias){continue};$link=Get-Link $alias;Write-Host $alias $link.cost (Test-Link $link)}
 exit
}
$ownerProcess=Get-Process -Id $Owner
$stopFile=Join-Path $root "uplink-stop-$PID"
$journal=Join-Path $root 'uplink-lease.json'
$state=Join-Path $root 'uplink-health.json'
$restorePending=$false
function Restore-Link {
 $script:restorePending=$false
 if(!(Test-Path -LiteralPath $journal)){return}
 $saved=Get-Content -LiteralPath $journal -Raw|ConvertFrom-Json
 $link=Get-Link $primary
 if(!$link -or $link.guid -ne $saved.guid){
  # Leave the journal intact, even if a different device took this alias.
  $script:restorePending=$true
  if($RestoreOnly){throw 'Lease adapter unavailable'}
  return
 }
 if($link.manual -and $link.metric -eq $saved.applied){
  if($saved.auto){
   Set-NetIPInterface -InterfaceIndex $link.ifIndex -AddressFamily IPv4 -PolicyStore ActiveStore -AutomaticMetric Enabled -Confirm:$false
  }else{
   Set-NetIPInterface -InterfaceIndex $link.ifIndex -AddressFamily IPv4 -PolicyStore ActiveStore -InterfaceMetric $saved.original -Confirm:$false
  }
 }
 Remove-Item -LiteralPath $journal -Force
}
$lock=[Threading.Mutex]::new($false,'Local\VirtualRouter-Uplink')
try{if(!$lock.WaitOne(3000)){exit 2}}catch [Threading.AbandonedMutexException]{}
$bothBad=0;$nextRescue=[datetime]::MinValue
$last='';$backupBad=0;$nextRepair=[datetime]::MinValue;$wireMode=$false
function Save-Health($health,$other,$issue){
 $now=[datetime]::UtcNow.ToString('o')
 $leased=Test-Path -LiteralPath $journal
 $selected=if(!$issue -and $a.ready -and (!$b.ready -or $a.cost -le $b.cost)){$primary}elseif(!$issue -and $b.ready){$secondary}
 $data=@{selected=$selected;at=$now;owner=$Owner;guard=$PID;primary=$health;backup=$other;leased=$leased;failures=$bad;wired=$wireMode;issue=$issue}
 $json=$data|ConvertTo-Json -Compress
 $tmp=$state+'.new'
 [IO.File]::WriteAllText($tmp,$json)
 if([IO.File]::Exists($state)){[IO.File]::Replace($tmp,$state,$state+'.bak')}else{[IO.File]::Move($tmp,$state)}
 $key="$health/$other/$leased/$wireMode/$issue"
 if($script:last -ne $key){
  $history=Join-Path $root 'uplink-events.jsonl'
  if((Test-Path $history) -and ((Get-Item $history).Length+$json.Length+2) -gt 262144){Move-Item -LiteralPath $history -Destination ($history+'.old') -Force}
  Add-Content -LiteralPath $history -Value $json -Encoding ASCII
  $script:last=$key
 }
}
$bad=0;$good=0;$lost=0
try{
 Restore-Link
 if($RestoreOnly){return}
 while(!$ownerProcess.HasExited -and ![IO.File]::Exists($stopFile)){
  try{
   $currentConfig=Get-Content (Join-Path $root device.json) -Raw -Encoding UTF8|ConvertFrom-Json
   if($currentConfig.linkRevision -ne $c.linkRevision){break}
   if($restorePending){Restore-Link}
   $a=Get-Link $primary
   $b=if(!$wiredWatch){Get-Link $secondary}
   if(($a -and $c.primaryId -and $a.guid -ne $c.primaryId) -or ($b -and $c.backupId -and $b.guid -ne $c.backupId)){throw 'Interface changed'}
   $health=Test-Link $a
   $other=if($wiredWatch){'wire'}else{Test-Link $b}
   if($ownerProcess.HasExited -or [IO.File]::Exists($stopFile)){break}
   $leased=Test-Path -LiteralPath $journal
   if($restorePending){
    $bad=0;$good=0;$lost=0
   }elseif($wiredWatch){
    if($health -in 'down','failed'){$bad++;$good=0}
    elseif($health -in 'healthy','public-only'){$good++;$bad=0}
    else{$good=0;$bad=0}
    if($bad -ge 3){$wireMode=$true}
    if($good -ge 3){$wireMode=$false}
   }elseif($leased){
    $good=if($health -eq 'healthy'){$good+1}else{0}
    $lost=if($other -in 'failed','down'){$lost+1}else{0}
    if($good -ge 3 -or $lost -ge 2){
     Restore-Link
     $a=Get-Link $primary
     $leased=Test-Path -LiteralPath $journal
     $bad=0;$good=0;$lost=0
    }
   }else{
    $bad=if($health -in 'failed','control-only' -and $a.ready -and $a.cost -lt $b.cost -and $b.ready){$bad+1}else{0}
    if($bad -ge 3){
     if($other -eq 'healthy' -and !$ownerProcess.HasExited){
      $metric=$b.cost+50
      if($metric -gt 9999){throw 'Metric out of range'}
      $now=Get-Link $primary
      if($now.guid -ne $a.guid -or $now.metric -ne $a.metric -or $now.manual -ne $a.manual){throw 'Interface changed'}
      $standby=Get-Link $secondary
      if(!$standby.ready -or $standby.guid -ne $b.guid -or $standby.cost -ne $b.cost -or
         $standby.ip -ne $b.ip -or $now.ip -ne $a.ip -or $now.ifIndex -ne $a.ifIndex -or !$now.ready){throw 'Interface changed'}
      $record=@{guid=[string]$a.guid;original=$a.metric;auto=(!$a.manual);applied=$metric}|ConvertTo-Json -Compress
      [IO.File]::WriteAllText($journal+'.new',$record)
      [IO.File]::Move($journal+'.new',$journal)
      Set-NetIPInterface -InterfaceIndex $a.ifIndex -AddressFamily IPv4 -PolicyStore ActiveStore -InterfaceMetric $metric -Confirm:$false
      $refreshed=Get-Link $primary
      $leased=$true
      if(!$refreshed -or $refreshed.guid -ne $a.guid -or $refreshed.metric -ne $metric){
       Restore-Link
       throw 'Metric update not confirmed'
      }
      $a=$refreshed
      $good=0;$lost=0
     }
    }
   }
   $issue=if($restorePending){'lease-adapter-missing'}else{''}
   if(!$wiredWatch -and $c.backupProfile -and $other -eq 'down' -and
      $b -and !$leased -and [datetime]::UtcNow -ge $nextRepair -and !$ownerProcess.HasExited){
    $adapter=Get-NetAdapter -InterfaceIndex $b.ifIndex -ErrorAction SilentlyContinue
    if($adapter.Status -eq 'Disconnected'){
     $nextRepair=[datetime]::UtcNow.AddMinutes(3)
     $issue='standby-associate'
     & "$env:SystemRoot/System32/netsh.exe" wlan connect name="$($c.backupProfile)" interface="$secondary"|Out-Null
     if($LASTEXITCODE){$issue='standby-associate-error'}
    }
   }
   # Reassociate only the enrolled standby profile when its gateway is unreachable.
   $backupBad=if(!$leased -and $health -eq 'healthy' -and $other -eq 'failed' -and $c.backupProfile){$backupBad+1}else{0}
   if($backupBad -ge 3 -and [datetime]::UtcNow -ge $nextRepair){
    $gw=(Get-NetRoute -InterfaceIndex $b.ifIndex -DestinationPrefix '0.0.0.0/0'|Sort-Object RouteMetric|Select-Object -First 1).NextHop
    $neighbor=Get-NetNeighbor -InterfaceIndex $b.ifIndex -IPAddress $gw -ErrorAction SilentlyContinue
    $current=(Get-NetConnectionProfile -InterfaceIndex $b.ifIndex -ErrorAction SilentlyContinue).Name
    if($neighbor.State -in 'Incomplete','Unreachable' -and $a.cost -lt $b.cost -and
       ($current -match ('^'+[regex]::Escape($c.backupProfile)+'( [0-9]+)?$')) -and !$ownerProcess.HasExited){
     $nextRepair=[datetime]::UtcNow.AddMinutes(10)
     $issue='standby-reconnect'
     & "$env:SystemRoot/System32/netsh.exe" wlan disconnect interface="$secondary"|Out-Null
     Start-Sleep -Seconds 2
     & "$env:SystemRoot/System32/netsh.exe" wlan connect name="$($c.backupProfile)" interface="$secondary"|Out-Null
     $backupBad=0
    }
   }
   # Last resort: only on the enrolled primary and only after both paths failed.
   if(!$wiredWatch -and $c.homeProfile -and $c.rescueProfile){
    $bothBad=if($health -in 'failed','down' -and $other -in 'failed','down' -and !$leased){$bothBad+1}else{0}
    if($bothBad -ge 4 -and [datetime]::UtcNow -ge $nextRescue -and $a -and !$ownerProcess.HasExited){
     $nicState=(Get-NetAdapter -InterfaceIndex $a.ifIndex).Status
     $profile=(Get-NetConnectionProfile -InterfaceIndex $a.ifIndex -ErrorAction SilentlyContinue).Name
     if($nicState -eq 'Disconnected' -or ($profile -match ('^'+[regex]::Escape($c.homeProfile)+'( [0-9]+)?$'))){
      $nextRescue=[datetime]::UtcNow.AddMinutes(10)
      $issue='primary-campus-request'
      & "$env:SystemRoot/System32/netsh.exe" wlan connect name="$($c.rescueProfile)" interface="$primary"|Out-Null
      if($LASTEXITCODE){$issue='primary-campus-error'}
      $bothBad=0
     }
    }
   }
   Save-Health $health $other $issue
  }catch{
   $bad=0;$good=0;$lost=0
   Save-Health 'unknown' 'unknown' ($_.Exception.GetType().Name+'-'+$_.InvocationInfo.ScriptLineNumber)
  }
  for($tick=0;$tick -lt 30;$tick++){
   if($ownerProcess.WaitForExit(500) -or [IO.File]::Exists($stopFile)){break}
  }
 }
}finally{
 try{Restore-Link}finally{
  try{[IO.File]::Delete($stopFile)}finally{$lock.ReleaseMutex();$lock.Dispose()}
 }
}
