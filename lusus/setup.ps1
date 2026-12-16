#requires -Version 7.0
param([int]$Steps=40)
$ErrorActionPreference='Stop'
$taskRoot = Split-Path $PSScriptRoot -Parent
Push-Location $taskRoot
try {
    if (-not (Test-Path '.local/lusus-env/Scripts/python.exe')) { python -m venv .local/lusus-env; if ($LASTEXITCODE -ne 0) { throw 'Could not create local Python environment.' } }
    $taskPython = Join-Path $taskRoot '.local/lusus-env/Scripts/python.exe'
    & $taskPython -m pip install --cache-dir .local/lusus/pip-cache torch==2.7.1 --index-url https://download.pytorch.org/whl/cu128
    if ($LASTEXITCODE -ne 0) { throw 'CUDA PyTorch installation failed.' }
    & $taskPython -m pip install --cache-dir .local/lusus/pip-cache -r lusus/requirements.txt
    if ($LASTEXITCODE -ne 0) { throw 'Model dependency installation failed.' }
    & $taskPython -m lusus.prepare
    if ($LASTEXITCODE -ne 0) { throw 'Reference index preparation failed.' }
    & $taskPython -m lusus.train --steps $Steps
    if ($LASTEXITCODE -ne 0) { throw 'Local training failed. See the console output; no cloud service was used.' }
    & $taskPython -m lusus.evaluate
    if ($LASTEXITCODE -ne 0) { throw 'The adapter was saved but reply checks need review. Inspect .local/lusus/adapter/generation-evaluation.json before using it.' }
    Write-Host 'Lusus adapter saved in .local/lusus/adapter. Start the assistant with pwsh -File lusus/start.ps1.'
} finally { Pop-Location }
