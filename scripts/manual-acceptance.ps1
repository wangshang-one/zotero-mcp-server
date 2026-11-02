param([ValidateSet('Start','Status','RestartHost','Stop')][string]$Action = 'Start',
  [string]$Session,
  [ValidateRange(15,7200)][int]$SessionSeconds = 1800,
  [switch]$ShowWindows,
  [string]$NodeExe,
  [string]$CodeExe)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'manual-session-functions.ps1')
if (-not $NodeExe) { $NodeExe = Join-Path $projectRoot '.artifacts/runtimes/node-v24.19.0-win-x64/node.exe' }
if (-not $CodeExe) { $CodeExe = Join-Path $projectRoot '.artifacts/runtimes/vscode-win32-x64-1.143.1/Code.exe' }
if ($Action -eq 'Start') {
  if ($Session) { throw 'Start always creates a fresh session; do not pass Session' }
  & (Join-Path $PSScriptRoot 'probe-zotero.ps1') -NodeExe $NodeExe -CodeExe $CodeExe -Pairing -Lifecycle -PreferencesUI -ManualAcceptance -ManualSeconds $SessionSeconds -ShowWindows:$ShowWindows -UILocale zh-CN
  exit $LASTEXITCODE
}
if ($Session -notmatch '^[a-f0-9]{32}$') { throw 'Pass the 32-character session ID printed by Start' }
$runPath = Join-Path $projectRoot ('.artifacts/listener-' + $Session)
$state = Read-ManualState $runPath $Session
$lease = Get-ManualLease $Session
try {
  if ($Action -eq 'Status') { $state | Add-Member -NotePropertyName ownerActive -NotePropertyValue (-not $lease.owned) -Force; $state | ConvertTo-Json; exit 0 }
  if ($lease.owned) {
    if ($Action -ne 'Stop') { throw 'No active owner; use Stop to recover cleanup, not RestartHost' }
    if ($state.phase -eq 'stopped' -and $state.cleanupPassed) { $state | ConvertTo-Json; exit 0 }
    Invoke-OrphanManualCleanup $state $runPath $NodeExe; $state | ConvertTo-Json; exit 0
  }
  if ($state.phase -notin @('starting','ready')) {
    if ($Action -eq 'Stop' -and -not $state.cleanupPassed) { throw 'Manual cleanup is incomplete' }
    $state | ConvertTo-Json; exit 0
  }
  $requestId = [Guid]::NewGuid().ToString('N')
  $requestPath = Join-Path $runPath 'manual-control.json'
  if (Test-Path -LiteralPath $requestPath) { throw 'Another manual operation is pending' }
  Write-ManualJson $requestPath @{sessionId=$Session;requestId=$requestId;operation=$Action} -CreateOnly
  $deadline = [DateTime]::UtcNow.AddSeconds(45)
  while ([DateTime]::UtcNow -lt $deadline) {
    $state = Read-ManualState $runPath $Session
    if ($Action -eq 'Stop' -and $state.phase -in @('stopped','failed')) { if (-not $state.cleanupPassed) { throw 'Manual cleanup failed' }; $state | ConvertTo-Json; exit 0 }
    if ($Action -eq 'Stop') {
      try { $lease.owned = $lease.mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $lease.owned = $true }
      if ($lease.owned) {
        $state = Read-ManualState $runPath $Session
        if ($state.phase -ne 'stopped' -or -not $state.cleanupPassed) { Invoke-OrphanManualCleanup $state $runPath $NodeExe }
        $state | ConvertTo-Json; exit 0
      }
    }
    $responsePath = Join-Path $runPath 'manual-response.json'
    if ($Action -eq 'RestartHost' -and (Test-Path -LiteralPath $responsePath)) {
      $response = Read-ManualJson $responsePath 1024
      if ($response.requestId -eq $requestId) { $response | ConvertTo-Json; exit 0 }
    }
    Start-Sleep -Milliseconds 150
  }
  throw 'Manual operation not acknowledged in time; inspect Status before retrying'
} finally { Close-ManualLease $lease }
