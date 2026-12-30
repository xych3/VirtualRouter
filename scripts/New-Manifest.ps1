# Maintainers only. Run after reviewing source, never on a deployed machine.
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$manifest=Join-Path $PSScriptRoot 'runtime.sha256'
$lines=@(
 '48D1892809AC34D21AED7B21B3FBF6D6A4273B34A6637215E02F2D8FCEFCB38E  runtime/2026.12/node.exe'
 '60B7336156E510111D69EBE58A82D3CEF4F96450EE1C4AA65927BD2C4BF4F663  runtime/2026.12/sing-box.exe'
 ((Get-FileHash -LiteralPath (Join-Path $root 'package.json')).Hash+'  package.json')
 ((Get-FileHash -LiteralPath (Join-Path $root 'sites.json')).Hash+'  sites.json')
 foreach($f in Get-ChildItem -LiteralPath (Join-Path $root 'src') -File -Recurse|Sort-Object FullName){
  (Get-FileHash -LiteralPath $f.FullName).Hash+'  '+$f.FullName.Substring($root.Length+1).Replace('\','/')
 }
)
[IO.File]::WriteAllText($manifest,($lines -join [char]10)+[char]10,[Text.Encoding]::ASCII)
$expected=(Get-FileHash -LiteralPath $manifest).Hash
$check=(Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'Check-Integrity.ps1')).Hash
$entry=Join-Path $root 'VirtualRouter.ps1'
$content=[IO.File]::ReadAllText($entry)
foreach($item in @{manifestPin=$expected;checkerPin=$check}.GetEnumerator()){
 $pattern=[regex]::Escape('$'+$item.Key+"='")+"[0-9A-F]{64}'"
 if([regex]::Matches($content,$pattern).Count -ne 1){throw "Missing or duplicate $($item.Key)"}
 $content=$content -replace $pattern,('$$'+$item.Key+"='"+$item.Value+"'")
}
[IO.File]::WriteAllText($entry,$content,[Text.UTF8Encoding]::new($false))
"manifest=$expected"
