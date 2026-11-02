$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'manual-session-functions.ps1')
$projectRoot = Split-Path -Parent $PSScriptRoot
$testRoot = Join-Path $projectRoot ('.artifacts/manual-controls-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $testRoot | Out-Null
$path = Join-Path $testRoot 'state.json'
Write-ManualJson $path @{value=1}
Write-ManualJson $path @{value=2}
if ((Get-Content -Raw -LiteralPath $path | ConvertFrom-Json).value -ne 2) { throw 'Atomic replacement failed' }
$refused = $false
try { Write-ManualJson $path @{value=3} -CreateOnly } catch { $refused = $true }
if (-not $refused -or (Get-Content -Raw -LiteralPath $path | ConvertFrom-Json).value -ne 2) { throw 'Exclusive request creation overwrote a pending request' }
if (@(Get-ChildItem -LiteralPath $testRoot -Filter '*.tmp-*').Count) { throw 'Temporary control file left behind' }
Write-ManualJson (Join-Path $testRoot 'result.json') @(
  @{name='atomic-state-replacement';passed=$true},
  @{name='pending-control-not-overwritten';passed=$true},
  @{name='temporary-files-cleaned';passed=$true}
)
Write-Output ('Manual controls 3/3: ' + $testRoot)
