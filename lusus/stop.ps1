#requires -Version 7.0
$ErrorActionPreference='Stop'
$taskRoot=Split-Path $PSScriptRoot -Parent
$taskPidFile=Join-Path $taskRoot '.local/lusus/service.pid'
if (-not (Test-Path -LiteralPath $taskPidFile)) { Write-Host 'No Lusus service PID is recorded.'; return }
$taskServiceId=[int](Get-Content -LiteralPath $taskPidFile -Raw)
$taskService=Get-CimInstance Win32_Process -Filter "ProcessId=$taskServiceId" -ErrorAction SilentlyContinue
if ($taskService -and $taskService.Name -eq 'python.exe' -and $taskService.CommandLine -match '\-m lusus.service') {
    Stop-Process -Id $taskServiceId
    Write-Host 'Lusus stopped. Its GPU memory will be released.'
} elseif ($taskService) { throw 'The recorded PID belongs to another process; nothing was stopped.' }
Remove-Item -LiteralPath $taskPidFile -ErrorAction SilentlyContinue
