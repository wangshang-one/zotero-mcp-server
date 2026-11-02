param([string]$NodeExe)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'manual-session-functions.ps1')
$projectRoot = Split-Path -Parent $PSScriptRoot
if (-not $NodeExe) { $NodeExe = Join-Path $projectRoot '.artifacts/runtimes/node-v24.19.0-win-x64/node.exe' }
$testRoot = Join-Path $projectRoot ('.artifacts/manual-exit-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $testRoot | Out-Null
$checks = [Collections.Generic.List[object]]::new()
function Check-Exit($name, $condition) {
  $checks.Add([pscustomobject]@{name=$name;passed=[bool]$condition})
  if (-not $condition) { throw ('Failed: ' + $name) }
}
try {
  foreach ($case in @(@{name='normal';code=0;kill=$false},@{name='nonzero';code=17;kill=$false},@{name='forced';code=$null;kill=$true})) {
    $name = $case.name
    $script = if ($case.kill) { 'setInterval(()=>{},1000)' } else { 'setTimeout(()=>process.exit(' + $case.code + '),500)' }
    $child = Start-Process -FilePath $NodeExe -ArgumentList @('-e',('"' + $script + '"')) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $testRoot ($name + '.stdout.log')) -RedirectStandardError (Join-Path $testRoot ($name + '.stderr.log'))
    $disposed = $false
    try {
      $null = $child.get_Handle()
      $running = Get-ManualEditorProcessRecord $child 'running'
      Check-Exit ($name + '-running-has-no-exit-code') ($running.hasExited -eq $false -and $running.exitCodeState -eq 'not_exited' -and $null -eq $running.exitCode)
      if ($case.kill) { $child.Kill() }
      Check-Exit ($name + '-bounded-exit') ($child.WaitForExit(5000))
      $record = Get-ManualEditorProcessRecord $child 'running'
      Write-ManualJson (Join-Path $testRoot ($name + '.json')) $record
      $saved = Get-Content -Raw -LiteralPath (Join-Path $testRoot ($name + '.json')) | ConvertFrom-Json
      Check-Exit ($name + '-exit-code-recorded') ($saved.hasExited -eq $true -and $saved.exitCodeState -eq 'known' -and $null -ne $saved.exitCode -and ($case.kill -or $saved.exitCode -eq $case.code))
      if ($name -eq 'normal') { Check-Exit 'zero-is-normal-client-close' ((Get-ManualEditorExitReason $record) -eq 'client_closed') }
      else {
        $refused = $false
        try { $null = Get-ManualEditorExitReason $record } catch { $refused = $_.Exception.Message.Contains(('code ' + $saved.exitCode + ';')) }
        Check-Exit ($name + '-not-normal-client-close') ($saved.exitCode -ne 0 -and $refused)
      }
      $tracking = @{process=$child;path=(Join-Path $testRoot ($name + '-final.json'));report=[ordered]@{final=$null;sessionReason=$null}}
      try { Complete-ManualEditorTracking $tracking ('test-' + $name) } finally { $disposed = $true }
      $final = Get-Content -Raw -LiteralPath $tracking.path | ConvertFrom-Json
      Check-Exit ($name + '-final-code-before-dispose') ($final.final.stage -eq 'after_process_cleanup' -and $final.final.exitCode -eq $saved.exitCode -and $final.final.exitCodeState -eq 'known')
    } finally { if (-not $disposed) { if (-not $child.get_HasExited()) { $child.Kill(); $null = $child.WaitForExit(5000) }; $child.Dispose() } }
  }
  # A real Process with no associated child exercises the unavailable branch,
  # including the explicit getter exception rather than a fabricated zero.
  $missing = [Diagnostics.Process]::new()
  try { $unknown = Get-ManualEditorProcessRecord $missing 'startup' } finally { $missing.Dispose() }
  Write-ManualJson (Join-Path $testRoot 'unavailable.json') $unknown
  $refused = $false
  try { $null = Get-ManualEditorExitReason $unknown } catch { $refused = $_.Exception.Message.Contains('exit status unavailable') }
  Check-Exit 'unavailable-status-not-coerced-to-zero' ($unknown.exitCodeState -eq 'unavailable' -and $null -eq $unknown.exitCode -and $refused)
} finally { Write-ManualJson (Join-Path $testRoot 'result.json') @($checks.ToArray()) }
Write-Output ('Manual exit ' + $checks.Count + '/' + $checks.Count + ': ' + $testRoot)
