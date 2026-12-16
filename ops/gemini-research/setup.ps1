#requires -Version 7.0
$ErrorActionPreference = 'Stop'
$taskRepo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$taskCli = Join-Path $taskRepo '.local/cloudflare-tools/node_modules/wrangler/wrangler-dist/cli.js'
$taskConfig = Join-Path $PSScriptRoot 'wrangler.jsonc'
if (-not (Test-Path -LiteralPath $taskCli)) { throw 'Install the isolated Wrangler CLI described in ops/gemini-research/README.md first.' }
Write-Host 'Create a Gemini key at https://aistudio.google.com/apikey in a separate project WITHOUT billing enabled.'
Write-Host 'This feature uses a free-tier model and no paid search. An unbilled Google project is what prevents Google charges.'
$taskConfirmation = Read-Host 'Confirm the key belongs to a project with billing disabled (type FREE)'
if ($taskConfirmation -cne 'FREE') { throw 'No secrets changed. Use an unbilled Gemini project.' }
$taskSecure = Read-Host 'Paste the Gemini API key (hidden; do not paste it into chat)' -AsSecureString
$taskPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($taskSecure)
try {
    $taskKey = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($taskPointer)
    if ([string]::IsNullOrWhiteSpace($taskKey)) { throw 'The Gemini key is empty.' }
    $taskRandom = [Security.Cryptography.RandomNumberGenerator]::Create()
    $taskBytes = [byte[]]::new(32)
    $taskRandom.GetBytes($taskBytes)
    $taskCode = [Convert]::ToBase64String($taskBytes).TrimEnd('=').Replace('+','-').Replace('/','_')
    $taskHasher = [Security.Cryptography.SHA256]::Create()
    $taskHash = -join ($taskHasher.ComputeHash([Text.Encoding]::UTF8.GetBytes($taskCode)) | ForEach-Object { $_.ToString('x2') })
    $taskJson = @{ GEMINI_API_KEY=$taskKey; CHAT_ACCESS_SHA256=$taskHash; GEMINI_FREE_PROJECT='unbilled' } | ConvertTo-Json -Compress
    # Send secrets over stdin, never command arguments, logs, or a plaintext key file.
    $taskJson | & node $taskCli secret bulk --config $taskConfig
    if ($LASTEXITCODE -ne 0) { throw 'Cloudflare did not accept the secrets. The chat is not activated.' }
    $taskPrivate = Join-Path $taskRepo '.local/gemini-chat-access.txt'
    [IO.File]::WriteAllText($taskPrivate, $taskCode, [Text.UTF8Encoding]::new($false))
    Write-Host ''
    Write-Host 'Gemini connected. Reload the site, open item research, and unlock it with this private chat access code:'
    Write-Host $taskCode
    Write-Host ('A copy of this access code (not the Gemini API key) is saved in ' + $taskPrivate)
}
finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($taskPointer)
    $taskKey = $null; $taskJson = $null
    if ($taskRandom) { $taskRandom.Dispose() }
    if ($taskHasher) { $taskHasher.Dispose() }
}
