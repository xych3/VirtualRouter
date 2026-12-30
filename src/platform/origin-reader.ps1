param([int]$Owner=0,[switch]$Check)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -Path (Join-Path $PSScriptRoot 'LoopbackMeter.cs')
$meter=[LoopbackMeter]::new()
try{
 if($Check){
  foreach($addr in [IPAddress]::Loopback,[IPAddress]::IPv6Loopback){
   $listener=[Net.Sockets.TcpListener]::new($addr,0)
   $listener.Start()
   $port=$listener.LocalEndpoint.Port
   $client=[Net.Sockets.TcpClient]::new($addr.AddressFamily)
   $client.Connect($addr,$port)
   $server=$listener.AcceptTcpClient()
   $null=$meter.Poll(@($port),@($port),$true)
   $buf=New-Object byte[] 8192
   $client.GetStream().Write($buf,0,8192)
   $null=$server.GetStream().Read($buf,0,8192)
   $server.GetStream().Write($buf,0,2048)
   $null=$client.GetStream().Read($buf,0,2048)
   Start-Sleep -Milliseconds 100
   $f=$meter.Poll(@($port),@($port),$true)[0]
   "$($addr.AddressFamily) sent=$($f.tx) received=$($f.rx) status=$($f.status)"
   $meter.Dispose()
   $client.Dispose();$server.Dispose();$listener.Stop()
  }
  return
 }
 $parent=Get-Process -Id $Owner
 $closed=[LoopbackMeter]::Closed()
 while(!$parent.HasExited -and !$closed.IsCompleted){
  $cfg=Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
  $v4=@();$v6=@()
  if($cfg.ProxyEnable){
   foreach($entry in ([string]$cfg.ProxyServer).Split(';')){
    if($entry.Trim() -match '^(?:(?:https?|socks)=)?(?:https?://)?(127\.0\.0\.1|localhost|\[::1\]):([0-9]{1,5})$'){
     $ip=$Matches[1];$port=[int]$Matches[2]
     if($ip -in '127.0.0.1','localhost'){$v4+=$port}
     if($ip -in '[::1]','localhost'){$v6+=$port}
    }
   }
  }
  $state=if(!$cfg.ProxyEnable){'off'}elseif(!$v4.Count -and !$v6.Count){'unsupported'}else{'ok'}
  $rows=$meter.Poll($v4,$v6,$false)
  # Resolve the selected proxy process only. Keep the controller response
  # local and send only tuple metadata for established loopback clients.
  $links=[Collections.Generic.List[object]]::new()
  $servers=@{}
  foreach($r in $rows){$servers[$r.server]=$r.proxy}
  foreach($id in $servers.Keys){
   if($servers[$id] -notmatch '^(verge-mihomo|mihomo|clash-meta)(-|$)'){continue}
   try{
    $json=[LoopbackMeter]::Connections($id)
    if(!$json){continue}
    foreach($item in ($json|ConvertFrom-Json).connections){
     $m=$item.metadata
     if($m.network -ne 'tcp' -or $m.sourceIP -notin '127.0.0.1','::1' -or $m.inboundIP -notin '127.0.0.1','::1','0.0.0.0','::'){continue}
     $addr=$null
     if(![IPAddress]::TryParse($m.remoteDestination,[ref]$addr)){continue}
     if($addr.IsIPv4MappedToIPv6){$addr=$addr.MapToIPv4()}
     $links.Add(@{server=$id;six=($m.sourceIP -eq '::1');src=[int]$m.sourcePort;port=[int]$m.inboundPort;remote=$addr.ToString()})
     if($links.Count -ge 4096){break}
    }
   }catch{}
  }
  $sockets=@()
  try{$sockets=[LoopbackMeter]::Uplinks([int[]]@($servers.Keys))}catch{}
  [Console]::WriteLine((@{state=$state;rows=$rows;links=$links;sockets=$sockets;time=[datetimeoffset]::UtcNow.ToUnixTimeMilliseconds()}|ConvertTo-Json -Depth 4 -Compress))
  $null=$closed.Wait(2000)
 }
}finally{$meter.Dispose()}
