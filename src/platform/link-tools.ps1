$endpoint=$null
function Get-Control {
 try{
  $url=[uri]((& (Join-Path $env:ProgramFiles 'Tailscale/tailscale.exe') debug prefs 2>$null|ConvertFrom-Json).ControlURL)
  if($url.Scheme -eq 'https'){return $url}
 }catch{}
}
function Start-LinkCheck($adapter,[uri]$url){
 if(!('LinkProbe' -as [type])){Add-Type -Path (Join-Path $PSScriptRoot 'LinkProbe.cs')}
 return [LinkProbe]::Start([int]$adapter.ifIndex,[string]$adapter.ip,[string[]]$adapter.dns,$url)
}
function Test-Endpoint($adapter,[uri]$url){
 $script:watch=[Diagnostics.Stopwatch]::StartNew()
 $job=Start-LinkCheck $adapter $url
 return ($job.Wait(6500) -and $job.Result)
}
function Get-Link($alias){
 $nic=Get-NetAdapter -Physical|Where-Object Name -eq $alias|Select-Object -First 1
 if(!$nic){return}
 $idx=$nic.ifIndex
 $int=Get-NetIPInterface -InterfaceIndex $idx -AddressFamily IPv4 -PolicyStore ActiveStore
 $addr=Get-NetIPAddress -InterfaceIndex $idx -AddressFamily IPv4 -ErrorAction SilentlyContinue|Where-Object {$_.AddressState -eq 'Preferred' -and $_.IPAddress -notlike '169.254.*'}|Select-Object -First 1
 $route=Get-NetRoute -DestinationPrefix '0.0.0.0/0' -InterfaceIndex $idx -ErrorAction SilentlyContinue|Where-Object State -ne Dead|Sort-Object RouteMetric|Select-Object -First 1
 $dns=@((Get-DnsClientServerAddress -InterfaceIndex $idx -AddressFamily IPv4 -ErrorAction SilentlyContinue).ServerAddresses|Where-Object {$_ -and $_ -notlike '127.*' -and $_ -ne '100.100.100.100' -and $_ -ne '198.19.253.2'}|Select-Object -First 2)
 [pscustomobject]@{ifIndex=$idx;dns=$dns;guid=$nic.InterfaceGuid;ip=$addr.IPAddress;ready=($nic.Status -eq 'Up' -and $addr -and $route);metric=[int]$int.InterfaceMetric;manual=($int.AutomaticMetric -eq 'Disabled');cost=([int]$int.InterfaceMetric+[int]$route.RouteMetric)}
}
