param([ValidateRange(1,8)][int]$Rounds=3)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
. (Join-Path $PSScriptRoot 'link-tools.ps1')
$control=Get-Control
$sites=@($control,'https://www.baidu.com/','https://www.microsoft.com/','https://dblp.org/','https://arxiv.org/')
$links=@()
foreach($nic in (Get-NetAdapter -Physical|Where-Object Status -eq Up)){
 $link=Get-Link $nic.Name
 if(!$link.ready){continue}
 $stats=Get-NetAdapterStatistics -Name ([WildcardPattern]::Escape($nic.Name)) -ErrorAction SilentlyContinue
 $links+=@{adapter=$link;name=$nic.Name;rate=[int]($nic.ReceiveLinkSpeed/1000000);loss=([long]$stats.ReceivedPacketErrors+$stats.OutboundPacketErrors);times=@()}
}
for($i=0;$i -lt $Rounds;$i++){
 foreach($site in $sites){
  foreach($entry in $links){
   $ms=if(Test-Endpoint $entry.adapter $site){[int]$script:watch.ElapsedMilliseconds}else{-1}
   $entry.times+=$ms
  }
 }
}
$wireless=@{}
try{
 $id=$null
 foreach($line in (& "$env:SystemRoot/System32/netsh.exe" wlan show interfaces 2>$null)){
  if($line -match '^\s*GUID\s*:\s*\{?([0-9a-f-]{36})\}?\s*$'){$id=$Matches[1]}
  if($id -and $line -match '^\s*SSID\s*:\s*(.+)$'){$wireless[$id]=$Matches[1].Trim()}
 }
}catch{}
$rows=@(foreach($entry in $links){
 $a=$entry.adapter
 $now=Get-Link $entry.name
 if(!$now.ready -or $now.guid -ne $a.guid -or $now.ip -ne $a.ip -or $now.cost -ne $a.cost){continue}
 $profile=(Get-NetConnectionProfile -InterfaceIndex $now.ifIndex -ErrorAction SilentlyContinue|Select-Object -First 1).Name
 $ssid=$wireless[([string]$a.guid).Trim('{}')]
 if($ssid -and $profile -match ('^'+[regex]::Escape($ssid)+'( [0-9]+)?$')){$profile=$ssid}
 $saved=$null
 if($profile -and $profile -match '^[a-zA-Z0-9._ -]{1,32}$'){
  $null=& "$env:SystemRoot/System32/netsh.exe" wlan show profile name="$profile" interface="$($entry.name)" 2>$null
  if(!$LASTEXITCODE){$saved=$profile}
 }
 [pscustomobject]@{network=$profile;saved=$saved;name=$entry.name;cost=$a.cost;id=[string]$a.guid;rate=$entry.rate;errors=$entry.loss;times=$entry.times}
})
ConvertTo-Json -InputObject $rows -Depth 4 -Compress
