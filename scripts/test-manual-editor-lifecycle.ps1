# Real editor failure injection in a fresh, hidden synthetic session. No login.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'manual-session-functions.ps1')
$projectRoot = Split-Path -Parent $PSScriptRoot
$testRoot = Join-Path $projectRoot ('.artifacts/manual-editor-exit-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $testRoot | Out-Null
$stdout = Join-Path $testRoot 'owner.stdout.log'
$owner = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',('"' + (Join-Path $PSScriptRoot 'manual-acceptance.ps1') + '"'),'-SessionSeconds','120') -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdout -RedirectStandardError (Join-Path $testRoot 'owner.stderr.log')
$sessionId = $null
$checks = [Collections.Generic.List[object]]::new()
function Check-Lifecycle($name, $condition) {
  $checks.Add([pscustomobject]@{name=$name;passed=[bool]$condition})
  if (-not $condition) { throw ('Failed: ' + $name) }
}
try {
  $null = $owner.get_Handle()
  $deadline = [DateTime]::UtcNow.AddSeconds(50)
  $ready = $false
  while ([DateTime]::UtcNow -lt $deadline) {
    $text = Get-Content -Raw -LiteralPath $stdout -ErrorAction SilentlyContinue
    if ($text -match 'Preparing manual session: ([a-f0-9]{32})') { $sessionId = $Matches[1] }
    if ($sessionId) {
      $runPath = Join-Path $projectRoot ('.artifacts/listener-' + $sessionId)
      $state = Read-ManualState $runPath $sessionId
      if ($state.phase -eq 'ready') { $ready = $true; break }
    }
    if ($owner.HasExited) { break }
    Start-Sleep -Milliseconds 100
  }
  Check-Lifecycle 'owned-session-ready' ($ready -and $state.ownerPid -eq $owner.Id)
  $owned = @(Get-CimInstance Win32_Process -Filter "name='Code.exe'" | Where-Object {
    $_.ProcessId -eq $state.codePid -and $_.ExecutablePath -eq $state.codeExe -and $_.CommandLine -and $_.CommandLine.Contains((Join-Path $runPath 'manual-editor/user-data'))
  })
  Check-Lifecycle 'exact-owned-editor-selected' ($owned.Count -eq 1)
  Stop-Process -Id $owned[0].ProcessId
  Check-Lifecycle 'owner-fails-after-injected-editor-exit' ($owner.WaitForExit(15000) -and $owner.get_ExitCode() -eq 1)
  $report = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $runPath 'manual-editor/process.json') | ConvertFrom-Json
  Check-Lifecycle 'actual-nonzero-code-saved' ($report.handleRetained -and $report.observedExit.exitCodeState -eq 'known' -and $report.observedExit.exitCode -ne 0 -and $report.final.exitCode -eq $report.observedExit.exitCode -and $report.sessionReason -eq 'session_failed')
  $results = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $runPath 'result.json') | ConvertFrom-Json
  $failed = @($results | Where-Object { -not $_.passed })
  Check-Lifecycle 'only-expected-editor-fault-fails-session' ($failed.Count -eq 1 -and $failed[0].name -eq 'probe-error' -and $failed[0].detail.Contains(('code ' + $report.final.exitCode + ';')))
  $state = Read-ManualState $runPath $sessionId
  Check-Lifecycle 'owned-processes-and-credentials-cleaned' ($state.phase -eq 'stopped' -and $state.cleanupPassed -and @(Get-ManualOwnedProcesses $state $runPath).Count -eq 0)
} finally {
  if ($sessionId) {
    & (Join-Path $PSScriptRoot 'manual-acceptance.ps1') -Action Stop -Session $sessionId | Out-Null
  }
  if (-not $owner.HasExited) { $null = $owner.WaitForExit(10000) }
  $owner.Dispose()
  Write-ManualJson (Join-Path $testRoot 'result.json') @{sessionId=$sessionId;checks=@($checks.ToArray())}
}
Write-Output ('Manual editor exit ' + $checks.Count + '/' + $checks.Count + ': ' + $testRoot)
