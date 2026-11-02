param([string]$ZoteroExe = 'C:\Program Files\Zotero\zotero.exe', [string]$NodeExe = 'node',
  [string]$TrackerRoot = 'D:\GitHub\zotero-citation-tracker', [int]$Port = 24129, [switch]$UpgradeV2, [switch]$ClientCLI, [switch]$ServiceRestart,
  [switch]$PreferencesUI, [switch]$RecoveryUI, [switch]$UIAudit, [ValidateSet('en-US','zh-CN')][string]$UILocale = 'en-US')
$ErrorActionPreference = 'Stop'
$utf8 = New-Object Text.UTF8Encoding($false)
$run = $null
$checks = [Collections.Generic.List[object]]::new()
function Save-Text($path, $text) { [IO.File]::WriteAllText($path, $text, $utf8) }
function Check($name, $passed) { $checks.Add(@{name=$name;passed=[bool]$passed}); if (-not $passed) { throw "Check failed: $name" } }
function Owned-Hosts { @(Get-CimInstance Win32_Process -Filter "name='zotero.exe'" | Where-Object { $_.ExecutablePath -eq $ZoteroExe -and $_.CommandLine -and $_.CommandLine.Contains($profile) }) }
try {
  if ($UIAudit -and ($ServiceRestart -or $UpgradeV2 -or $ClientCLI -or $PreferencesUI -or $RecoveryUI)) { throw 'UIAudit is a separate generated acceptance probe' }
  if ($RecoveryUI -and ($ServiceRestart -or $UpgradeV2 -or $ClientCLI -or $PreferencesUI)) { throw 'RecoveryUI is a separate five-process UI/recovery probe' }
  if ($ServiceRestart -and ($UpgradeV2 -or $ClientCLI -or $PreferencesUI)) { throw 'ServiceRestart is a separate three-process probe' }
  if ($PreferencesUI -and ($UpgradeV2 -or $ClientCLI)) { throw 'PreferencesUI is a separate native generated probe' }
  $prepareArgs = @((Join-Path $PSScriptRoot 'prepare-tracker-native.mjs'), '--tracker-root', $TrackerRoot, '--socket')
  if ($UpgradeV2) { $prepareArgs += '--upgrade-v2' }
  if ($ClientCLI) { $prepareArgs += '--client-cli' }
  if ($ServiceRestart) { $prepareArgs += '--service-restart' }
  if ($PreferencesUI) { $prepareArgs += '--preferences-ui' }
  if ($RecoveryUI) { $prepareArgs += '--recovery-ui'; $PreferencesUI = $true }
  if ($UIAudit) { $prepareArgs += '--ui-audit'; $PreferencesUI = $true }
  $context = (& $NodeExe @prepareArgs) | ConvertFrom-Json
  if ($LASTEXITCODE -ne 0 -or $context.syntheticOnly -ne $true -or $context.trackerSocket -ne $true) { throw 'Native Socket preparation failed' }
  $run = $context.run; $profile = Join-Path $run 'profile'; $data = Join-Path $run 'data'; $extensions = Join-Path $profile 'extensions'
  foreach ($dir in @($profile,$data,$extensions)) { [IO.Directory]::CreateDirectory($dir) | Out-Null }
  foreach ($kind in @('source','center','driver')) { Save-Text (Join-Path $extensions $context.($kind + 'ID')) $context.folders.$kind }
  $prefs = [ordered]@{
    'extensions.zotero.useDataDir'=$true; 'extensions.zotero.dataDir'=$data
    'extensions.zotero.httpServer.enabled'=$false; 'extensions.zotero.httpServer.localAPI.enabled'=$false
    'extensions.zotero.sync.autoSync'=$false; 'extensions.zotero.automaticScraperUpdates'=$false
    'extensions.zotero.firstRun2'=$false; 'extensions.zotero.firstRunGuidance'=$false
    'extensions.zoteroWinWordIntegration.skipInstallation'=$true; 'extensions.zoteroOpenOfficeIntegration.skipInstallation'=$true
    'extensions.autoDisableScopes'=0; 'extensions.enabledScopes'=15; 'extensions.startupScanScopes'=15
    'extensions.update.enabled'=$false; 'app.update.enabled'=$false; 'browser.shell.checkDefaultBrowser'=$false
  }
  if ($PreferencesUI) { $prefs['intl.locale.requested'] = $UILocale; $prefs['browser.theme.toolbar-theme'] = 1 }
  $lines = foreach ($entry in $prefs.GetEnumerator()) { 'user_pref(' + (ConvertTo-Json -InputObject $entry.Key -Compress) + ', ' + (ConvertTo-Json -InputObject $entry.Value -Compress) + ');' }
  Save-Text (Join-Path $profile 'user.js') ($lines -join "`n")
  $context | Add-Member -NotePropertyName port -NotePropertyValue $Port
  Save-Text (Join-Path $profile 'tracker-native.json') ($context | ConvertTo-Json -Depth 8)
  if ($UpgradeV2 -or $RecoveryUI) {
    if ($context.upgradeV2 -ne $true) { throw 'Missing upgrade fixture marker' }
    Copy-Item -LiteralPath (Join-Path $run 'authority-v2-fixture.json') -Destination (Join-Path $profile 'tracker-socket-pairing.json')
  }
  if ($UIAudit) { Copy-Item -LiteralPath (Join-Path $run 'authority-ui-fixture.json') -Destination (Join-Path $profile 'tracker-socket-pairing.json') }
  if ($RecoveryUI) {
    Save-Text (Join-Path $profile 'synthetic-service.json') (@{schemaVersion=1;instanceId=$context.instanceId;enabled=$true} | ConvertTo-Json -Compress)
  }
  $phases = if ($RecoveryUI) { @('recovery-stale','recovery','first','disabled','enabled') } elseif ($ServiceRestart) { @('first','disabled','enabled') } else { @('socket') }
  $epochs = @(); $processes = @()
  foreach ($phase in $phases) {
    # Remove only known transient controls after the previous owned host exits.
    foreach ($name in @('socket-ready.json','socket-upgrade-ready.json','socket-host-result.json','socket-control.json','socket-control-result.json')) {
      $transient = Join-Path $profile $name
      if (Test-Path -LiteralPath $transient) { Remove-Item -LiteralPath $transient }
    }
    $child = Start-Process -FilePath $ZoteroExe -ArgumentList @('-no-remote','-ZoteroDebugText','-profile',('"' + $profile + '"')) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $run ('stdout-' + $phase + '.log')) -RedirectStandardError (Join-Path $run ('stderr-' + $phase + '.log'))
    $readyName = if ($UpgradeV2 -or $phase -like 'recovery*') { 'socket-upgrade-ready.json' } else { 'socket-ready.json' }
    $ready = Join-Path $profile $readyName; $hostResult = Join-Path $profile 'socket-host-result.json'
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    while (-not (Test-Path -LiteralPath $ready) -and -not (Test-Path -LiteralPath $hostResult) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 200 }
    Check ($phase + ':native-socket-host-ready') (Test-Path -LiteralPath $ready)
    $hosts = @(Owned-Hosts)
    if ($ServiceRestart -or $RecoveryUI) {
      Check ($phase + ':exact-owned-host-running') ($hosts.Count -eq 1)
      $processes += @{phase=$phase;pid=$hosts[0].ProcessId;created=$hosts[0].CreationDate.ToString('o');profile=$profile}
      if ($phase -like 'recovery*') { & $NodeExe (Join-Path (Split-Path -Parent $PSScriptRoot) 'dist/tests/probe-tracker-recovery-ui.js') $run $phase }
      else { & $NodeExe (Join-Path (Split-Path -Parent $PSScriptRoot) 'dist/tests/probe-tracker-service.js') $run $phase }
    } elseif ($UIAudit) { & $NodeExe (Join-Path (Split-Path -Parent $PSScriptRoot) 'dist/tests/probe-tracker-ui-audit.js') $run }
    elseif ($PreferencesUI) { & $NodeExe (Join-Path (Split-Path -Parent $PSScriptRoot) 'dist/tests/probe-tracker-settings.js') $run }
    else { & $NodeExe (Join-Path (Split-Path -Parent $PSScriptRoot) 'dist/tests/probe-tracker-socket.js') $run }
    Check ($phase + ':native-socket-client-probe-exit') ($LASTEXITCODE -eq 0)
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    while (-not (Test-Path -LiteralPath $hostResult) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 100 }
    Check ($phase + ':native-socket-host-result') (Test-Path -LiteralPath $hostResult)
    $native = Get-Content -LiteralPath $hostResult -Raw -Encoding UTF8 | ConvertFrom-Json
    Check ($phase + ':native-socket-cleanup-and-forbidden-io') ($native.passed -and $native.forbiddenIO -eq 0 -and $native.runID -eq $context.runID)
    $epochs += $native.sourceEpoch
    Copy-Item -LiteralPath $hostResult -Destination (Join-Path $run ('host-' + $phase + '-result.json'))
    $exited = $child.WaitForExit(15000)
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    while (@(Owned-Hosts).Count -gt 0 -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 100 }
    $remaining = @(Owned-Hosts)
    Save-Text (Join-Path $run ('process-' + $phase + '-exit.json')) (@{wrapperExited=$exited;remainingOwned=$remaining.Count} | ConvertTo-Json)
    Check ($phase + ':native-socket-normal-host-exit') ($exited -and $remaining.Count -eq 0)
  }
  if ($ServiceRestart -or $RecoveryUI) {
    Check 'independent-native-host-processes-and-source-epochs' (@($epochs | Select-Object -Unique).Count -eq $phases.Count -and @($processes | ForEach-Object { "$($_.pid):$($_.created)" } | Select-Object -Unique).Count -eq $phases.Count)
    Save-Text (Join-Path $run 'service-processes.json') (@{processes=$processes;epochs=$epochs} | ConvertTo-Json -Depth 5)
  }
} finally {
  if ($run) {
    foreach ($owned in (Owned-Hosts)) { Stop-Process -Id $owned.ProcessId -ErrorAction SilentlyContinue; Wait-Process -Id $owned.ProcessId -Timeout 5 -ErrorAction SilentlyContinue }
    $checks.Add(@{name='owned-host-processes-released';passed=((Owned-Hosts).Count -eq 0)})
    $cleanupProfileId = if ($ServiceRestart -or $RecoveryUI) { $context.serviceProfileId } elseif ($PreferencesUI) { $context.settingsProfileId } else { $null }
    if ($cleanupProfileId -match '^[a-f0-9]{32}$') {
      $directory = Join-Path (Split-Path -Parent $PSScriptRoot) ('.artifacts/pairing-' + $cleanupProfileId)
      if (Test-Path -LiteralPath $directory) {
        (@{instanceId=$context.instanceId;pairingRunId=$cleanupProfileId} | ConvertTo-Json -Compress) | & $NodeExe (Join-Path (Split-Path -Parent $PSScriptRoot) 'dist/tests/host-pairing-cleanup.js')
        $checks.Add(@{name='outer-owned-credential-cleanup';passed=($LASTEXITCODE -eq 0)})
      }
    }
    Save-Text (Join-Path $run 'result.json') ($checks | ConvertTo-Json -Depth 5)
    Write-Output ('Evidence: ' + $run)
  }
}
if (@($checks | Where-Object { -not $_.passed }).Count) { exit 1 }
