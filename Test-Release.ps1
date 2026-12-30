# Standalone check of the candidate build. It does not restart the live TUN.
param([switch]$SourceOnly)
$ErrorActionPreference='Stop'
$oldEngine=$env:VR_ENGINE
$oldOptions=$env:NODE_OPTIONS
$oldPath=$env:NODE_PATH
$ps=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
Push-Location -LiteralPath $PSScriptRoot
try {
    $env:NODE_OPTIONS=$null
    $env:NODE_PATH=$null
    & $ps -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\VirtualRouter.ps1 Check
    if($LASTEXITCODE){throw 'PowerShell entry point check failed'}
    $env:VR_ENGINE=(Resolve-Path .\runtime\2026.12\sing-box.exe).Path
    $node=(Resolve-Path .\runtime\2026.12\node.exe).Path
    if((Get-FileHash $node).Hash -ne '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e' -or (Get-FileHash $env:VR_ENGINE).Hash -ne '60B7336156E510111D69EBE58A82D3CEF4F96450EE1C4AA65927BD2C4BF4F663'){throw 'Bundle mismatch'}
    & $ps -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\src\platform\console-input.ps1 -Check
    if($LASTEXITCODE){throw 'Input check failed'}
    Add-Type -Path .\src\platform\LinkProbe.cs
    if(!$SourceOnly){
        & $node .\src\router.mjs --check
        if($LASTEXITCODE){throw 'Engine configuration check failed'}
    }
    & $ps -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\src\platform\interface-reader.ps1 -Check
    if($LASTEXITCODE){throw 'Meter check failed'}
    $out=& $node --test --test-reporter=tap 'test/*.test.mjs'
    if($LASTEXITCODE){$out|Select-String '^not ok' -Context 0,10;throw 'Test failure'}
    $summary=@($out | Select-Object -Last 8 | ForEach-Object {($_ -replace '\x1b\[[0-9;]*m','').Trim()})
    $summary
    foreach($required in '# tests 164','# pass 164','# fail 0','# cancelled 0','# skipped 0','# todo 0'){
        if($summary -notcontains $required){throw "Missing test result: $required"}
    }
    if($SourceOnly){'VR_SOURCE_OK'}else{'VR_CHECK_OK'}
} finally {
    $env:VR_ENGINE=$oldEngine
    $env:NODE_OPTIONS=$oldOptions
    $env:NODE_PATH=$oldPath
    Pop-Location
}
