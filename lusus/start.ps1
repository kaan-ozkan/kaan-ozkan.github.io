#requires -Version 7.0
$ErrorActionPreference='Stop'
$taskRoot=Split-Path $PSScriptRoot -Parent
$taskPython=Join-Path $taskRoot '.local/lusus-env/Scripts/python.exe'
if (-not (Test-Path -LiteralPath $taskPython)) { throw 'Run pwsh -File lusus/setup.ps1 first.' }
try {
    $taskHealth = Invoke-RestMethod 'http://127.0.0.1:8766/health' -TimeoutSec 2
    if ($taskHealth.service -eq 'lusus') { Write-Host 'Lusus is already running: http://127.0.0.1:8766/#arbitrage'; return }
} catch { }
Push-Location $taskRoot
try { & $taskPython -m lusus.service } finally { Pop-Location }
