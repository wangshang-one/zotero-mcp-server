param([ValidateSet('Test','Reader')][string]$Mode = 'Test', [string]$RunId)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'manual-session-functions.ps1')
$projectRoot = Split-Path -Parent $PSScriptRoot
if ($Mode -eq 'Test') { if ($RunId) { throw 'Test creates its own run ID' }; $RunId = [Guid]::NewGuid().ToString('N') }
if ($RunId -notmatch '^[a-f0-9]{32}$') { throw 'Invalid IO test ID' }
$testRoot = Join-Path $projectRoot ('.artifacts/manual-io-' + $RunId)
$path = Join-Path $testRoot 'state.json'
if ($Mode -eq 'Reader') {
  $count = 0; $minimum = 100; $maximum = 0
  try {
    Write-ManualJson (Join-Path $testRoot 'reader-ready.json') @{ready=$true}
    for ($index = 0; $index -lt 500; $index++) {
      $snapshot = Read-ManualJson $path 4096
      if ($snapshot.sequence -ne $snapshot.copy -or $snapshot.sequence -lt 0 -or $snapshot.sequence -gt 100 -or $snapshot.padding -ne ('x' * 128)) { throw 'Invalid concurrent snapshot' }
      $minimum = [Math]::Min($minimum,$snapshot.sequence); $maximum = [Math]::Max($maximum,$snapshot.sequence)
      $count++; Start-Sleep -Milliseconds 2
    }
  } finally { Write-ManualJson (Join-Path $testRoot 'reader-result.json') @{reads=$count;minimum=$minimum;maximum=$maximum} }
  exit 0
}
New-Item -ItemType Directory -Path $testRoot | Out-Null
$checks = [Collections.Generic.List[object]]::new()
function Check-Io($name, $condition) {
  $checks.Add([pscustomobject]@{name=$name;passed=[bool]$condition})
  if (-not $condition) { throw ('Failed: ' + $name) }
}
try {
  $sentinel = 'synthetic-private-payload-must-not-appear-in-diagnostics'
  Write-ManualJson $path @{value=1;payload=$sentinel}
  $locked = [IO.File]::Open($path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite)
  $errorRecord = $null
  try { try { Write-ManualJson $path @{value=2;payload=$sentinel} } catch { $errorRecord = $_ } }
  finally { $locked.Dispose() }
  $diagnostic = if ($errorRecord) { $errorRecord.Exception.Data['ManualIoDiagnostic'] } else { $null }
  Check-Io 'locked-replace-fails-with-target-stage-and-code' ($diagnostic -and $diagnostic.targetFile -eq 'state.json' -and $diagnostic.stage -eq 'replace' -and $diagnostic.hresult -match '^0x8007[0-9A-F]{4}$' -and $diagnostic.win32Error -in @(32,33,1175) -and $diagnostic.attempts -eq 8 -and $diagnostic.outcome -eq 'failed')
  Check-Io 'locked-replace-preserves-old-json' ((Read-ManualJson $path).value -eq 1)
  $evidenceFiles = @(Get-ChildItem -LiteralPath $testRoot -Filter 'state.json.write-error-*.json')
  Check-Io 'write-error-evidence-saved' ($evidenceFiles.Count -eq 1 -and $diagnostic.diagnosticWritten -and (Read-ManualJson $evidenceFiles[0].FullName).hresult -eq $diagnostic.hresult)
  $evidenceText = [IO.File]::ReadAllText($evidenceFiles[0].FullName)
  Check-Io 'write-error-does-not-copy-payload' (-not $evidenceText.Contains($sentinel) -and -not $errorRecord.Exception.Message.Contains($sentinel))
  Check-Io 'failed-write-removes-own-temporary-file' (@(Get-ChildItem -LiteralPath $testRoot -Filter '*.tmp-*').Count -eq 0)
  Write-ManualJson $path @{value=2}
  Check-Io 'released-reader-allows-next-write' ((Read-ManualJson $path).value -eq 2)

  $shared = [IO.File]::Open($path,[IO.FileMode]::Open,[IO.FileAccess]::Read,([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
  try {
    Write-ManualJson $path @{value=3}
    $reader = [IO.StreamReader]::new($shared,[Text.UTF8Encoding]::new($false,$true))
    try { $old = $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
  } finally { $shared.Dispose() }
  Check-Io 'delete-sharing-retains-complete-old-snapshot' ($old.value -eq 2 -and (Read-ManualJson $path).value -eq 3)
  $collision = $null
  try { Write-ManualJson $path @{value=4} -CreateOnly } catch { $collision = $_.Exception.Data['ManualIoDiagnostic'] }
  Check-Io 'create-only-refuses-overwrite-with-diagnostic' ($collision -and $collision.stage -eq 'create_only' -and $collision.attempts -eq 1 -and (Read-ManualJson $path).value -eq 3)

  [IO.File]::WriteAllText($path, ('{"value":"' + ('x' * 32) + '"}'))
  $refused = $false; try { $null = Read-ManualJson $path 16 } catch { $refused = $_.Exception.Message -eq 'Manual JSON exceeds byte limit' }
  Check-Io 'reader-enforces-byte-limit' $refused
  [IO.File]::WriteAllBytes($path,[byte[]]@(255))
  $refused = $false; try { $null = Read-ManualJson $path } catch { $refused = $true }
  Check-Io 'reader-rejects-invalid-utf8' $refused
  [IO.File]::WriteAllText($path,'{"value":5}',[Text.UTF8Encoding]::new($true))
  Check-Io 'reader-accepts-utf8-bom' ((Read-ManualJson $path).value -eq 5)
  $fallback = $null
  try { Write-ManualJson (Join-Path $testRoot 'missing-parent/state.json') @{payload=$sentinel} } catch { $fallback = $_.Exception.Data['ManualIoDiagnostic'] }
  Check-Io 'diagnostic-save-failure-does-not-hide-write-error' ($fallback -and $fallback.stage -eq 'write_temporary' -and -not $fallback.diagnosticWritten -and $fallback.win32Error -eq 3)

  Write-ManualJson $path @{sequence=0;copy=0;padding=('x' * 128)}
  $child = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',('"' + $PSCommandPath + '"'),'-Mode','Reader','-RunId',$RunId) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $testRoot 'reader.stdout.log') -RedirectStandardError (Join-Path $testRoot 'reader.stderr.log')
  try {
    $null = $child.get_Handle()
    $deadline = [DateTime]::UtcNow.AddSeconds(5)
    while (-not (Test-Path -LiteralPath (Join-Path $testRoot 'reader-ready.json')) -and -not $child.HasExited -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 10 }
    Check-Io 'independent-reader-started' (Test-Path -LiteralPath (Join-Path $testRoot 'reader-ready.json'))
    for ($sequence = 1; $sequence -le 100; $sequence++) { Write-ManualJson $path @{sequence=$sequence;copy=$sequence;padding=('x' * 128)}; Start-Sleep -Milliseconds 2 }
    Check-Io 'independent-reader-completes-without-sharing-or-parse-errors' ($child.WaitForExit(10000) -and $child.get_ExitCode() -eq 0)
    $concurrent = Read-ManualJson (Join-Path $testRoot 'reader-result.json')
    Check-Io 'reader-observed-replacements-during-500-valid-reads' ($concurrent.reads -eq 500 -and $concurrent.minimum -lt $concurrent.maximum -and $concurrent.maximum -gt 0)
    Check-Io 'all-100-atomic-writes-finish' ((Read-ManualJson $path).sequence -eq 100 -and @(Get-ChildItem -LiteralPath $testRoot -Filter '*.tmp-*').Count -eq 0)
  } finally { if (-not $child.HasExited) { $child.Kill(); $null = $child.WaitForExit(5000) }; $child.Dispose() }
} finally { Write-ManualJson (Join-Path $testRoot 'result.json') @{checks=@($checks.ToArray())} }
Write-Output ('Manual IO ' + $checks.Count + '/' + $checks.Count + ': ' + $testRoot)
