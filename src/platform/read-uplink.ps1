param([switch]$Probe)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$nic=Get-NetAdapter -Physical|Where-Object Name -eq $env:VR_NIC|Select-Object -First 1
if(!$nic){throw 'Missing uplink'}
$i=$nic.ifIndex
$dns=@((Get-DnsClientServerAddress -InterfaceIndex $i -AddressFamily IPv4).ServerAddresses|Where-Object {$_ -and $_ -notlike '127.*' -and $_ -ne '100.100.100.100' -and $_ -ne '198.19.253.2'}|Select-Object -First 4)
$good=@()
if($Probe -and $dns.Count -gt 1){
 Add-Type -Path (Join-Path $PSScriptRoot 'LinkProbe.cs')
 $jobs=@(foreach($d in $dns){[LinkProbe]::DnsWorks($i,$env:VR_LOCAL_IP,$d,'www.microsoft.com')})
 $null=[Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]$jobs,2000)
 for($j=0;$j -lt $jobs.Count;$j++){if($jobs[$j].IsCompleted -and $jobs[$j].Result){$good+=$dns[$j]}}
}
$gw=Get-NetRoute -InterfaceIndex $i -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue|Sort-Object RouteMetric|Select-Object -First 1
$mac=if($gw){(Get-NetNeighbor -InterfaceIndex $i -IPAddress $gw.NextHop -ErrorAction SilentlyContinue|Select-Object -First 1).LinkLayerAddress}
@{servers=$dns;good=$good;mac=[string]$mac}|ConvertTo-Json -Compress
