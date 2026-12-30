param([Parameter(Mandatory=$true)][string]$Expected)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
foreach($base in $root,$PSScriptRoot){
 if((Get-Item -LiteralPath $base -Force).Attributes -band 1024){throw 'Directory link refused'}
}
$manifest=Join-Path $PSScriptRoot 'runtime.sha256'
if((Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash -ne $Expected){throw 'Unexpected runtime manifest'}
$seen=@{}
foreach($line in [IO.File]::ReadAllLines($manifest)){
 if($line -notmatch '^([a-fA-F0-9]{64})  ((?:(?:src|runtime)/[a-zA-Z0-9_./-]+)|(?:sites|package)\.json)$' -or $Matches[2].Contains('..')){throw 'Invalid manifest'}
 $name=$Matches[2];$hash=$Matches[1]
 $file=Join-Path $root $name
 if($seen.ContainsKey($name) -or (Get-Item -LiteralPath $file -Force).Attributes -band 1024){throw "Invalid entry $name"}
 if((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $hash){throw "Integrity check failed: $name"}
 $seen[$name]=$true
}
foreach($name in 'runtime/2026.12/node.exe','runtime/2026.12/sing-box.exe','src/console.mjs','src/router.mjs','sites.json','package.json'){
 if(!$seen[$name]){throw "Missing entry $name"}
}
foreach($sub in 'src','runtime'){
 $dir=Join-Path $root $sub
 if((Get-Item -LiteralPath $dir -Force).Attributes -band 1024){throw 'Directory link refused'}
 foreach($f in Get-ChildItem -LiteralPath $dir -Recurse -Force){
  if($f.Attributes -band 1024){throw 'Unexpected link'}
  if(!$f.PSIsContainer -and !$seen[$f.FullName.Substring($root.Length+1).Replace('\','/')]){throw 'Unexpected runtime file'}
 }
}
$allowedScripts=@('Check-Integrity.ps1','New-Manifest.ps1','runtime.sha256')
foreach($f in Get-ChildItem -LiteralPath $PSScriptRoot -Force){
 if($f.Attributes -band 1024){throw 'Unexpected link'}
 if($f.PSIsContainer -or $allowedScripts -notcontains $f.Name){throw 'Unexpected script file'}
}
$entrypoints=@('VirtualRouter.ps1','Test-Release.ps1')
foreach($f in Get-ChildItem -LiteralPath $root -File -Force){
 if($f.Attributes -band 1024){throw 'Unexpected link'}
 if($entrypoints -notcontains $f.Name -and $f.Extension -in '.dll','.exe','.mjs','.psm1','.node','.cs','.js','.cjs','.ps1','.psd1','.cmd','.bat','.com','.vbs','.wsf','.scr'){throw 'Unexpected root file'}
}
