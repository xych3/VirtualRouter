# Read-only Windows diagnostics. No packet capture, connection attempts or elevation.
param([ValidateRange(2,3600)][int]$Samples=12,[ValidateRange(2,120)][int]$Interval=5)
$ErrorActionPreference='Stop'
$net=[Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()
$dir=Join-Path $env:LOCALAPPDATA 'VirtualRouter'
$file=Join-Path $dir 'connection-audit.jsonl'
$utf8=[Text.UTF8Encoding]::new($false)
$last=$null
for($i=0;$i -lt $Samples;$i++){
  $now=[datetimeoffset]::UtcNow
  $n4=$net.GetTcpIPv4Statistics()
  $n6=$net.GetTcpIPv6Statistics()
  $started=$n4.ConnectionsInitiated+$n6.ConnectionsInitiated
  $failed=$n4.FailedConnectionAttempts+$n6.FailedConnectionAttempts
  $s=$null
  try{$s=Get-Content (Join-Path $dir 'summary.json') -Raw -Encoding UTF8 |ConvertFrom-Json}catch{}
  $addresses=@{}
  foreach($nic in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()){
    if($nic.Name -ne $s.uplink){continue}
    foreach($ip in $nic.GetIPProperties().UnicastAddresses){$addresses[$ip.Address.ToString()]=$true}
  }
  $rows=$net.GetActiveTcpConnections()
  $targets=@{};$est=0;$tw=0;$syn=0;$max=0;$count=0
  foreach($r in $rows){
    if(!$addresses.ContainsKey($r.LocalEndPoint.Address.ToString())){continue}
    $key=$r.RemoteEndPoint.ToString()
    $targets[$key]++
    if($targets[$key] -gt $max){$max=$targets[$key]}
    $count++
    switch($r.State.ToString()){
      'Established' {$est++}
      'TimeWait' {$tw++}
      'SynSent' {$syn++}
    }
  }
  $event=[ordered]@{utc=$now.ToString('o');elapsedMs=$null;opened=$null;failed=$null;allTCP=$rows.Length
    nicMatched=[bool]$addresses.Count;nicTCP=$count;established=$est;timeWait=$tw;synSent=$syn
    endpoints=$targets.Count;maxSameEndpoint=$max;udpSockets=$net.GetActiveUdpListeners().Length
    routerSessions=$null;summaryAgeSec=$null}
  if($s.at){
    $event.routerSessions=$s.records.($s.self).connections
    $event.summaryAgeSec=[math]::Round(($now-[datetimeoffset]$s.at).TotalSeconds,1)
  }
  if($last -and $started -ge $oldStart -and $failed -ge $oldFail){
    $event.elapsedMs=[int]($now-$last).TotalMilliseconds
    $event.opened=$started-$oldStart;$event.failed=$failed-$oldFail
  }
  $line=($event|ConvertTo-Json -Compress)
  if(Test-Path -LiteralPath $dir){
    if((Test-Path -LiteralPath $file) -and ((Get-Item -LiteralPath $file).Length+$utf8.GetByteCount($line)+2 -gt 256KB)){
      Move-Item -LiteralPath $file -Destination ($file+'.1') -Force
    }
    [IO.File]::AppendAllText($file,$line+[Environment]::NewLine,$utf8)
  }
  $line
  $last=$now;$oldStart=$started;$oldFail=$failed
  if($i+1 -lt $Samples){Start-Sleep -Seconds $Interval}
}
