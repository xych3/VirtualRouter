# Native Windows PowerShell / PowerShell entry point. Keep check mode non-interactive.
[CmdletBinding()]
param(
    [Parameter(Position=0)]
    [ValidateSet('Start','Restart','Monitor','Dashboard','Devices','Status','Routes','Sites','Stop','Check')]
    [string]$Mode='Start',
    [ValidatePattern('^S-1-[0-9-]+$')][string]$Account,
    [switch]$TerminalSession
)
$ErrorActionPreference='Stop'
$manifestPin='B896D22009C8DCB07DFB0B518D1C82D833D2602C427D0F60A14E6A95A8D0035C'
$checkerPin='9487DBCA77DA35C7357D1B12AB0388999E72B70616B790C14DB4F7CC5CE6A4AB'
function Get-PanelHost([string]$Action,[bool]$Inside,[bool]$Installed){
    if($Action -notin 'Start','Restart','Monitor','Dashboard'){return 'Inline'}
    if($Inside){return 'CurrentTerminal'}
    if($Installed){return 'WindowsTerminal'}
    return 'PowerShell'
}
function Get-TerminalPath {
    $aliasPath=Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\wt.exe'
    if(Test-Path -LiteralPath $aliasPath -PathType Leaf){return $aliasPath}
    if(Get-Command Get-AppxPackage -ErrorAction SilentlyContinue){
        $app=Get-AppxPackage -Name Microsoft.WindowsTerminal -ErrorAction SilentlyContinue | Select-Object -First 1
        if($app.InstallLocation){
            $exe=Join-Path $app.InstallLocation 'WindowsTerminal.exe'
            if(Test-Path -LiteralPath $exe -PathType Leaf){return $exe}
        }
    }
}
$ps=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$node=Join-Path $PSScriptRoot 'runtime\2026.12\node.exe'
$checker=Join-Path $PSScriptRoot 'scripts\Check-Integrity.ps1'
$oldOptions=$env:NODE_OPTIONS
$oldNodePath=$env:NODE_PATH
$oldModules=$env:PSModulePath
$rc=0
Push-Location -LiteralPath $PSScriptRoot
try {
    $env:NODE_OPTIONS=$null
    $env:NODE_PATH=$null
    $env:PSModulePath="$env:SystemRoot\System32\WindowsPowerShell\v1.0\Modules"
    if((Get-FileHash -Algorithm SHA256 -LiteralPath $checker).Hash -ne $checkerPin){throw 'Invalid verification script'}
    & $checker -Expected $manifestPin
    $id=[Security.Principal.WindowsIdentity]::GetCurrent()
    $admin=([Security.Principal.WindowsPrincipal]::new($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    if($Account -and (!$admin -or $id.User.Value -ne $Account)){throw 'Use the original administrative account'}
    $inside=![string]::IsNullOrWhiteSpace($env:WT_SESSION)
    if($TerminalSession -and !$inside){throw 'Windows Terminal session was not established'}
    $terminal=$null
    if(!$inside -and $Mode -in 'Start','Restart','Monitor','Dashboard','Check'){$terminal=Get-TerminalPath}
    $target=Get-PanelHost $Mode $inside ([bool]$terminal)
    if($Mode -eq 'Check'){
        $preferred=Get-PanelHost 'Start' $inside ([bool]$terminal)
        Write-Host "Integrity OK. Elevated=$admin Host=$preferred"
    }elseif($Mode -in 'Start','Restart' -and !$admin){
        $argsLine='-NoProfile -ExecutionPolicy Bypass -File "'+$PSCommandPath+'" -Mode '+$Mode+' -Account '+$id.User.Value
        Start-Process -FilePath $ps -Verb RunAs -WorkingDirectory $PSScriptRoot -ArgumentList $argsLine -WindowStyle Normal
    }elseif($target -eq 'WindowsTerminal'){
        # Keep the absolute script path out of wt's semicolon-separated argument syntax.
        $quoted=$PSCommandPath.Replace("'","''")
        $invoke="& '$quoted' -Mode $Mode -TerminalSession"
        if($Mode -in 'Start','Restart'){$invoke+=' -Account '+$id.User.Value}
        $encoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($invoke))
        $wtArgs='-w new new-tab --title VirtualRouter --suppressApplicationTitle -- "'+$ps+'" -NoProfile -ExecutionPolicy Bypass -EncodedCommand '+$encoded
        Start-Process -FilePath $terminal -ArgumentList $wtArgs -WorkingDirectory $PSScriptRoot -WindowStyle Normal
    }else{
        $nodeArgs=switch($Mode){
            'Start'     {'src/console.mjs','--tun'}
            'Restart'   {'src/console.mjs','--tun','--restart'}
            'Monitor'   {'src/console.mjs'}
            'Dashboard' {'src/view.mjs'}
            'Stop'      {'src/router.mjs','--stop'}
            default     {'src/setup.mjs',$Mode.ToLowerInvariant()}
        }
        [string[]]$invokeArgs=@($nodeArgs)
        & $node @invokeArgs
        $rc=$LASTEXITCODE
    }
}finally{
    $env:NODE_OPTIONS=$oldOptions
    $env:NODE_PATH=$oldNodePath
    $env:PSModulePath=$oldModules
    Pop-Location
}
exit $rc
