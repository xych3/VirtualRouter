param([int]$Owner=0,[int]$Engine=0,[switch]$Check)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -Path (Join-Path $PSScriptRoot 'InterfaceCounters.cs')
function Get-HardwareIds([string]$Json) {
 # Keep the inner arrays intact even on Windows PowerShell with a single NIC.
 foreach($match in [regex]::Matches($Json,'\[(\d+),')){[int]$match.Groups[1].Value}
}
if($Check){
 Add-Type -Path (Join-Path $PSScriptRoot 'LoopbackMeter.cs')
 $expected=@(Get-NetAdapter -Physical|Where-Object Status -eq Up|ForEach-Object {$_.ifIndex}|Sort-Object)
 $actual=@(Get-HardwareIds ([InterfaceCounters]::Read()) |Sort-Object)
 "physical=$($expected.Count) measured=$($actual.Count) match=$(($actual -join ',') -eq ($expected -join ','))"
 return
}
$parent=Get-Process -Id $Owner
$serializer=$null
try{
 Add-Type -AssemblyName System.Web.Extensions
 $serializer=[Web.Script.Serialization.JavaScriptSerializer]::new()
 $serializer.MaxJsonLength=8388608
}catch{}
$meter=$null
if($Engine -gt 0){
 try{
  Add-Type -Path (Join-Path $PSScriptRoot 'LoopbackMeter.cs')
  $meter=[LoopbackMeter]::new()
 }catch{}
}
try{
 while(!$parent.HasExited -and $null -ne [Console]::ReadLine()){
  $cards=[InterfaceCounters]::Read()
  $tcp='null';$ports='[]';$system='null'
  if($meter){
   try{
    $indices=[int[]]@(Get-HardwareIds $cards)
    $mesh=[int[]]@(Get-HardwareIds ([InterfaceCounters]::Mesh))
    $flows=$meter.Direct($indices,$Owner,$Engine,$mesh)
    if($serializer){
     $tcp=$serializer.Serialize(@($flows))
     $ports=$serializer.Serialize($meter.Listeners.ToArray())
    }else{
     $tcp=ConvertTo-Json -InputObject @($flows) -Compress -Depth 3
     $ports=ConvertTo-Json -InputObject $meter.Listeners.ToArray() -Compress -Depth 3
    }
    $cfg=Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
    if($cfg.ProxyEnable){
     foreach($part in ([string]$cfg.ProxyServer).Split(';')){
      if($part.Trim() -match '^(?:(?<scheme>https?|socks)=)?(?:(?<proto>http|socks5)://)?(?:127\.0\.0\.1|localhost):(?<port>[1-9]\d{0,4})$'){
       $kind=if($Matches.proto -eq 'socks5' -or $Matches.scheme -eq 'socks'){'socks5'}else{'http'}
       $system=ConvertTo-Json -Compress -InputObject @{kind=$kind;port=[int]$Matches.port}
       if($Matches.scheme -ne 'socks'){break}
      }
     }
    }
   }catch{}
  }
  [Console]::WriteLine('{"cards":'+$cards+',"mesh":'+[InterfaceCounters]::Mesh+',"tun":'+[InterfaceCounters]::Tun+',"direct":'+$tcp+',"ports":'+$ports+',"system":'+$system+'}')
 }
}finally{if($meter){$meter.Dispose()}}
