# Test-session lifecycle only. Dot-sourced by the probe and the manual controller.
function Get-ManualLease($sessionId) {
  if ($sessionId -notmatch '^[a-f0-9]{32}$') { throw 'Invalid manual session ID' }
  $mutex = [Threading.Mutex]::new($false, ('Local\ZoteroMcpManual-' + $sessionId))
  $owned = $false
  try { $owned = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned = $true }
  return [pscustomobject]@{mutex=$mutex;owned=$owned}
}
function Close-ManualLease($lease) {
  if ($lease) { if ($lease.owned) { $lease.mutex.ReleaseMutex() }; $lease.mutex.Dispose() }
}
function Save-ManualIoDiagnostic($path, $record) {
  $diagnostic = $path + '.write-error-' + [Guid]::NewGuid().ToString('N') + '.json'
  try {
    # Best-effort evidence only; do not recurse through the failing writer or
    # include file contents, original exception text, arguments or credentials.
    $record.diagnosticWritten = $true
    [IO.File]::WriteAllText($diagnostic, ($record | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
  } catch { $record.diagnosticWritten = $false }
}
function New-ManualWriteFailure($path, $stage, $exception, $attempts = 1) {
  $cause = $exception
  while ($cause.InnerException) { $cause = $cause.InnerException }
  $record = [pscustomobject]@{schemaVersion=1;targetFile=[IO.Path]::GetFileName($path);stage=$stage;outcome='failed';attempts=$attempts;
    observedAt=[DateTime]::UtcNow.ToString('o');exceptionType=$cause.GetType().FullName;
    hresult=('0x{0:X8}' -f $cause.HResult);win32Error=$null;diagnosticWritten=$false}
  if (($cause.HResult -band -65536) -eq -2147024896) { $record.win32Error = $cause.HResult -band 65535 }
  Save-ManualIoDiagnostic $path $record
  $failure = [IO.IOException]::new(('Manual JSON write failed: target=' + $record.targetFile + '; stage=' + $stage + '; HRESULT=' + $record.hresult + '; Win32=' + $record.win32Error + '; attempts=' + $attempts))
  $failure.Data['ManualIoDiagnostic'] = $record
  return $failure
}
function Write-ManualJson($path, $value, [switch]$CreateOnly) {
  $temporary = $path + '.tmp-' + [Guid]::NewGuid().ToString('N')
  $stage = 'serialize'
  $failure = $null
  $attempts = 1
  $lastRetry = $null
  try {
    $json = $value | ConvertTo-Json -Depth 8
    $stage = 'write_temporary'
    [IO.File]::WriteAllText($temporary, $json, [Text.UTF8Encoding]::new($false))
    if (-not $CreateOnly -and [IO.File]::Exists($path)) {
      $stage = 'replace'
      for ($attempts = 1; $attempts -le 8; $attempts++) {
        try { [IO.File]::Replace($temporary, $path, [NullString]::Value); break }
        catch {
          $cause = $_.Exception; while ($cause.InnerException) { $cause = $cause.InnerException }
          $nativeCode = if (($cause.HResult -band -65536) -eq -2147024896) { $cause.HResult -band 65535 } else { $null }
          # ReplaceFile documents unchanged names for 1175 and sharing errors.
          # The session lease serializes writers; retry this SAME staged file
          # only for these definite non-commit failures, never 1176/1177.
          if ($nativeCode -notin @(32,33,1175) -or $attempts -eq 8 -or -not [IO.File]::Exists($temporary) -or -not [IO.File]::Exists($path)) { throw }
          $lastRetry = @{exceptionType=$cause.GetType().FullName;hresult=('0x{0:X8}' -f $cause.HResult);win32Error=$nativeCode}
          Start-Sleep -Milliseconds 25
        }
      }
      if ($lastRetry) {
        $record = [pscustomobject]@{schemaVersion=1;targetFile=[IO.Path]::GetFileName($path);stage=$stage;outcome='recovered';attempts=$attempts;
          observedAt=[DateTime]::UtcNow.ToString('o');exceptionType=$lastRetry.exceptionType;hresult=$lastRetry.hresult;win32Error=$lastRetry.win32Error;diagnosticWritten=$false}
        Save-ManualIoDiagnostic $path $record
      }
    }
    else { $stage = if ($CreateOnly) { 'create_only' } else { 'move' }; [IO.File]::Move($temporary, $path) }
  } catch { $failure = New-ManualWriteFailure $path $stage $_.Exception $attempts }
  finally {
    try { if ([IO.File]::Exists($temporary)) { Remove-Item -LiteralPath $temporary } }
    catch { if (-not $failure) { $failure = New-ManualWriteFailure $path 'cleanup_temporary' $_.Exception } }
  }
  if ($failure) { throw $failure }
}
function Read-ManualJson($path, [ValidateRange(1,131072)][int]$MaxBytes = 16384) {
  # Atomic replacement needs DELETE sharing. Read one bounded open handle so a
  # concurrent rename yields a complete old or new snapshot, with no stat/read
  # path race. Get-Content in Windows PS 5.1 can block File.Replace instead.
  $stream = [IO.File]::Open($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, ([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
  try {
    if ($stream.Length -gt $MaxBytes) { throw 'Manual JSON exceeds byte limit' }
    $bytes = [byte[]]::new($MaxBytes + 1)
    $count = 0
    while ($count -lt $bytes.Length) {
      $read = $stream.Read($bytes, $count, $bytes.Length - $count)
      if ($read -eq 0) { break }; $count += $read
    }
    if ($count -gt $MaxBytes) { throw 'Manual JSON exceeds byte limit' }
    $text = [Text.UTF8Encoding]::new($false,$true).GetString($bytes,0,$count)
    if ($text.Length -gt 0 -and $text[0] -eq [char]0xFEFF) { $text = $text.Substring(1) }
    return ($text | ConvertFrom-Json)
  } finally { $stream.Dispose() }
}
function Read-ManualState($runPath, $sessionId) {
  $path = Join-Path $runPath 'manual-session.json'
  $state = Read-ManualJson $path 16384
  if ($state.schemaVersion -ne 1 -or $state.syntheticOnly -ne $true -or $state.sessionId -cne $sessionId -or
      $state.pairingRunId -notmatch '^[a-f0-9]{32}$' -or $state.instanceId -notmatch '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' -or
      $state.phase -notin @('starting','ready','stopping','stopped','failed')) { throw 'Invalid manual session record' }
  foreach ($executable in @($state.codeExe,$state.zoteroExe)) { if (-not [IO.Path]::IsPathRooted($executable)) { throw 'Invalid executable record' } }
  return $state
}
function Set-ManualState($state, $runPath) { Write-ManualJson (Join-Path $runPath 'manual-session.json') $state }
function Get-ManualEditorProcessRecord($process, $stage) {
  $record = [pscustomobject]@{stage=$stage;observedAt=[DateTime]::UtcNow.ToString('o');processId=$null;hasExited=$null;
    exitCode=$null;exitCodeState='unavailable';observationError=$null}
  try {
    $record.processId = $process.Id
    $process.Refresh()
    $record.hasExited = $process.get_HasExited()
    if (-not $record.hasExited) { $record.exitCodeState = 'not_exited' }
    else {
      # Invoke the getter explicitly: PS 5.1 property access can swallow its
      # exception and return null when the process handle was not retained.
      $record.exitCode = $process.get_ExitCode()
      if ($null -ne $record.exitCode) { $record.exitCodeState = 'known' }
    }
  } catch { $record.observationError = $_.Exception.GetType().Name }
  return $record
}
function Get-ManualEditorExitReason($record) {
  if ($record.hasExited -ne $true -or $record.exitCodeState -ne 'known' -or $null -eq $record.exitCode) {
    throw 'Plain VS Code exit status unavailable; see manual-editor/process.json'
  }
  if ($record.exitCode -ne 0) { throw ('Plain VS Code exited with code ' + $record.exitCode + '; see manual-editor/process.json and logs') }
  return 'client_closed'
}
function Complete-ManualEditorTracking($tracking, $reason) {
  if (-not $tracking) { return }
  try {
    $tracking.report.final = Get-ManualEditorProcessRecord $tracking.process 'after_process_cleanup'
    $tracking.report.sessionReason = $reason
    Write-ManualJson $tracking.path $tracking.report
  } finally { $tracking.process.Dispose() }
}
function Get-ManualOwnedProcesses($state, $runPath) {
  $projectRoot = Split-Path -Parent $PSScriptRoot
  $profilePath = Join-Path $runPath 'profile'
  $cliPath = Join-Path $projectRoot 'dist/src/cli.js'
  $preparerPath = Join-Path $projectRoot 'dist/tests/manual-session.js'
  return @(Get-CimInstance Win32_Process | Where-Object {
    $_.CommandLine -and (
      ($_.Name -ieq 'Code.exe' -and $_.ExecutablePath -eq $state.codeExe -and $_.CommandLine.Contains((Join-Path $runPath 'manual-editor/user-data'))) -or
      ($_.Name -ieq 'zotero.exe' -and $_.ExecutablePath -eq $state.zoteroExe -and $_.CommandLine.Contains($profilePath)) -or
      ($_.Name -ieq 'node.exe' -and $_.CommandLine.Contains($cliPath) -and $_.CommandLine.Contains($state.pairingRunId)) -or
      ($_.Name -ieq 'node.exe' -and $_.CommandLine.Contains($preparerPath) -and $_.CommandLine.Contains($state.sessionId))
    )
  })
}
function Stop-ManualPreparation($state) {
  $preparer = Join-Path (Split-Path -Parent $PSScriptRoot) 'dist/tests/manual-session.js'
  $workers = @(Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object {
    $_.CommandLine -and $_.CommandLine.Contains($preparer) -and $_.CommandLine.Contains($state.sessionId)
  })
  foreach ($worker in $workers) { & taskkill.exe /PID $worker.ProcessId /T /F 2>$null | Out-Null; Wait-Process -Id $worker.ProcessId -Timeout 5 -ErrorAction SilentlyContinue }
}
function Invoke-ManualOnlineSession($state, $runPath, $nodePath, $showWindows, [ref]$zoteroProcess, [ref]$editorTracking) {
  $projectRoot = Split-Path -Parent $PSScriptRoot
  $config = @{sessionId=$state.sessionId;instanceId=$state.instanceId;pairingRunId=$state.pairingRunId;port=$state.port} | ConvertTo-Json -Compress
  $config | & $nodePath (Join-Path $projectRoot 'dist/tests/manual-session.js') --manual-session $state.sessionId
  if ($LASTEXITCODE -ne 0) { throw 'Manual synthetic setup failed' }
  $launch = Read-ManualJson (Join-Path $runPath 'manual-launch.json') 16384
  if (-not (Test-Path -LiteralPath (Join-Path $runPath 'manual-editor/workspace/MANUAL_ACCEPTANCE.md') -PathType Leaf)) { throw 'Manual guide missing' }
  # These values were generated locally, contain no credentials, and only affect
  # this owner process and its children. They never modify the user's environment.
  foreach ($entry in @(Get-ChildItem Env: | Where-Object { $_.Name.StartsWith('VSCODE_') -or $_.Name -in $launch.removeEnvironment })) {
    [Environment]::SetEnvironmentVariable($entry.Name, $null, 'Process')
  }
  [Environment]::SetEnvironmentVariable('COPILOT_HOME', $launch.environment.COPILOT_HOME, 'Process')
  $windowStyle = if ($showWindows) { 'Normal' } else { 'Hidden' }
  $arguments = @($launch.args | ForEach-Object { '"' + $_ + '"' })
  $editor = Start-Process -FilePath $state.codeExe -ArgumentList $arguments -WindowStyle $windowStyle -PassThru -RedirectStandardOutput (Join-Path $runPath 'manual-editor/stdout.log') -RedirectStandardError (Join-Path $runPath 'manual-editor/stderr.log')
  $processReportPath = Join-Path $runPath 'manual-editor/process.json'
  $processReport = [ordered]@{schemaVersion=1;processId=$editor.Id;handleRetained=$false;startup=$null;observedExit=$null;teardown=$null;final=$null;sessionReason='starting'}
  $editorTracking.Value = @{process=$editor;report=$processReport;path=$processReportPath}
  try {
    # Start-Process with redirected streams loses ExitCode on Windows PS 5.1
    # unless its Process object acquires a handle before exit. Keep this object
    # alive until the final observation; never infer an exit code from a PID.
    # https://github.com/PowerShell/PowerShell/issues/5421
    $null = $editor.get_Handle()
    $processReport.handleRetained = $true
    Start-Sleep -Milliseconds 600
    $processReport.startup = Get-ManualEditorProcessRecord $editor 'startup'
    Write-ManualJson $processReportPath $processReport
    if ($processReport.startup.hasExited -ne $false) {
      $processReport.observedExit = $processReport.startup
      $null = Get-ManualEditorExitReason $processReport.startup
      throw 'Plain VS Code exited during startup with code 0; see manual-editor/process.json and logs'
    }
    $state.codePid = $editor.Id; $state.phase = 'ready'; Set-ManualState $state $runPath
    Write-Output ('Manual session ready: ' + $state.sessionId)
    Write-Output ('Guide: ' + (Join-Path $runPath 'manual-editor/workspace/MANUAL_ACCEPTANCE.md'))
    $requestPath = Join-Path $runPath 'manual-control.json'
    while ([DateTime]::UtcNow -lt [DateTime]::Parse($state.expiresAt).ToUniversalTime()) {
      $observation = Get-ManualEditorProcessRecord $editor 'running'
      if ($observation.hasExited -ne $false) {
        $processReport.observedExit = $observation
        Write-ManualJson $processReportPath $processReport
        $state.reason = Get-ManualEditorExitReason $observation; break
      }
      if (Test-Path -LiteralPath $requestPath) {
        $request = Read-ManualJson $requestPath 1024
        Remove-Item -LiteralPath $requestPath
        if ($request.sessionId -cne $state.sessionId -or $request.requestId -notmatch '^[a-f0-9]{32}$' -or $request.operation -notin @('Stop','RestartHost')) { throw 'Invalid manual control' }
        if ($request.operation -eq 'Stop') { $state.reason = 'requested_stop'; break }
        Stop-OwnedZotero
        $profilePath = Join-Path $runPath 'profile'
        foreach ($marker in @('probe-ready.json','probe-stopped.json')) { Remove-Item -LiteralPath (Join-Path $profilePath $marker) -ErrorAction SilentlyContinue }
        $state.restarts++; $logSuffix = '-manual-' + $state.restarts
        $zoteroProcess.Value = Start-Process -FilePath $state.zoteroExe -ArgumentList @('-no-remote','-ZoteroDebugText','-profile',('"' + $profilePath + '"')) -WindowStyle $windowStyle -PassThru -RedirectStandardOutput (Join-Path $runPath ('stdout' + $logSuffix + '.log')) -RedirectStandardError (Join-Path $runPath ('stderr' + $logSuffix + '.log'))
        $end = [DateTime]::UtcNow.AddSeconds(35)
        $readyPath = Join-Path $profilePath 'probe-ready.json'
        while (-not (Test-Path -LiteralPath $readyPath) -and [DateTime]::UtcNow -lt $end) { Start-Sleep -Milliseconds 100 }
        if (-not (Test-Path -LiteralPath $readyPath) -or (Read-ManualJson $readyPath 4096).ready -ne $true) { throw 'Manual host restart failed' }
        Set-ManualState $state $runPath
        Write-ManualJson (Join-Path $runPath 'manual-response.json') @{requestId=$request.requestId;passed=$true;operation='RestartHost';restarts=$state.restarts;codePid=$state.codePid}
      }
      Start-Sleep -Milliseconds 150
    }
    if ($state.reason -eq 'running') { $state.reason = 'expired' }
  } catch { $state.reason = 'session_failed'; throw }
  finally {
    try { $state.phase = 'stopping'; Set-ManualState $state $runPath }
    finally {
      try {
        $editor.Refresh()
        if (-not $editor.get_HasExited()) { $null = $editor.CloseMainWindow(); $null = $editor.WaitForExit(3000) }
      } finally {
        $processReport.teardown = Get-ManualEditorProcessRecord $editor 'teardown'
        $processReport.sessionReason = $state.reason
        Write-ManualJson $processReportPath $processReport
        # The outer runner still owns forced cleanup. Retain this exact Process
        # until Complete-ManualEditorTracking observes its final exit afterward.
      }
    }
  }
}
function Invoke-OrphanManualCleanup($state, $runPath, $nodePath) {
  # Call only while holding this session's OS mutex. No PID/age-based takeover.
  $projectRoot = Split-Path -Parent $PSScriptRoot
  Stop-ManualPreparation $state
  $owned = @(Get-ManualOwnedProcesses $state $runPath)
  foreach ($ownedProcess in $owned) { Stop-Process -Id $ownedProcess.ProcessId -ErrorAction SilentlyContinue; Wait-Process -Id $ownedProcess.ProcessId -Timeout 5 -ErrorAction SilentlyContinue }
  $remaining = @(Get-ManualOwnedProcesses $state $runPath)
  (@{instanceId=$state.instanceId;pairingRunId=$state.pairingRunId} | ConvertTo-Json -Compress) | & $nodePath (Join-Path $projectRoot 'dist/tests/host-pairing-cleanup.js')
  $state.cleanupPassed = ($LASTEXITCODE -eq 0 -and $remaining.Count -eq 0); $state.phase = if ($state.cleanupPassed) { 'stopped' } else { 'failed' }; $state.reason = 'orphan_cleanup'
  Set-ManualState $state $runPath
  if (-not $state.cleanupPassed) { throw 'Orphan bridge credential cleanup failed' }
}
