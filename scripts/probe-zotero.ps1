param([string]$ZoteroExe = 'C:\Program Files\Zotero\zotero.exe', [int]$Port = 24119,
  [string]$NodeExe = 'node',
  [int]$ConnectorPort = 0,
  [switch]$Conflict,
  [switch]$Restart,
  [switch]$Lifecycle,
  [switch]$Pairing,
  [switch]$PairingAbortAfterFirstRound,
  [switch]$PreferencesUI,
  [switch]$ServiceControl,
  [switch]$LegacyRecovery,
  [switch]$HistoryMaintenance,
  [ValidateSet('','archive-published','target-published')][string]$MaintenanceCrashPoint = '',
  [ValidateSet('legacy','future','foreign','corrupt')][string]$LegacyFixture = 'legacy',
  [switch]$VSCode,
  [switch]$VSCodeHostRestart,
  [ValidatePattern('^[a-f0-9]{32}$')][string]$CandidateId = '',
  [ValidatePattern('^[a-f0-9]{64}$')][string]$CandidateSha256 = '',
  [ValidatePattern('^[a-f0-9]{32}$')][string]$CandidateSwitchId = '',
  [ValidatePattern('^[a-f0-9]{64}$')][string]$CandidateSwitchSha256 = '',
  [switch]$ManualAcceptance,
  [ValidateRange(15,7200)][int]$ManualSeconds = 1800,
  [switch]$ShowWindows,
  [string]$CodeExe = 'C:\Users\<user>\AppData\Local\Programs\Microsoft VS Code\Code.exe',
  [ValidateSet('en-US','zh-CN')][string]$UILocale = 'en-US',
  [ValidateRange(1,200)][int]$ReadSamples = 1,
  [ValidateSet('http','bounded-socket')][string]$Transport = 'bounded-socket')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$run = Join-Path $root ('.artifacts\listener-' + [Guid]::NewGuid().ToString('N'))
$profile = Join-Path $run 'profile'
$data = Join-Path $run 'data'
$addon = Join-Path $run 'addon'
$extensions = Join-Path $profile 'extensions'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$checks = [Collections.Generic.List[object]]::new()
$child = $null
$blocker = $null
$pendingClients = @()
$instanceId = [Guid]::NewGuid().ToString()
$pairingRunId = [Guid]::NewGuid().ToString('N')
$manualLease = $null
$manualState = $null
$manualEditorTracking = $null
$candidateContext = $null
$candidateVerified = $false
$candidateSwitchVerified = $false
$initialCandidateContext = $null
$alternateCandidateContext = $null
$probeCliPath = Join-Path $root 'dist\src\cli.js'
if ($ManualAcceptance) { . (Join-Path $PSScriptRoot 'manual-session-functions.ps1') }
if ($VSCodeHostRestart) { . (Join-Path $PSScriptRoot 'vscode-restart-functions.ps1') }
function Save-Text($path, $text) { [IO.File]::WriteAllText($path, $text, $utf8) }
function Check($name, $condition) {
  $checks.Add([pscustomobject]@{name=$name;passed=[bool]$condition})
  if (-not $condition) { throw "Check failed: $name" }
}
function Invoke-MaintenanceInterruption([string]$phase) {
  $interruptionOptions = @{controlDir=$profile;instanceId=$instanceId;stage=$MaintenanceCrashPoint;phase=$phase}
  if ($HistoryMaintenance) { $interruptionOptions['pairingRunId']=$pairingRunId; $interruptionOptions['port']=$Port; $interruptionOptions['token']=$token }
  $interruptionConfig = $interruptionOptions | ConvertTo-Json -Compress
  $interruptionScript = if ($HistoryMaintenance) { 'dist\tests\host-history-interruption.js' } else { 'dist\tests\host-maintenance-interruption.js' }
  $interruptionConfig | & $NodeExe (Join-Path $root $interruptionScript)
  $interruptionConfig = $null; $interruptionOptions = $null
  $interruptionExit = $LASTEXITCODE
  foreach ($entry in (Get-Content -LiteralPath (Join-Path $run ('interruption-' + $phase + '-result.json')) -Raw -Encoding UTF8 | ConvertFrom-Json)) { $checks.Add($entry) }
  Check ('maintenance-interruption-' + $phase) ($interruptionExit -eq 0)
}
function Stop-OwnedZotero {
  if ($child) { $child.Refresh(); if (-not $child.HasExited) { Stop-Process -Id $child.Id -ErrorAction SilentlyContinue }; $child.WaitForExit() }
  # Match only the unique test profile, including Windows launcher replacements.
  $owned = @(Get-CimInstance Win32_Process -Filter "name='zotero.exe'" | Where-Object {
    $_.ExecutablePath -eq $ZoteroExe -and $_.CommandLine -and $_.CommandLine.Contains($profile)
  })
  foreach ($process in $owned) {
    Stop-Process -Id $process.ProcessId -ErrorAction SilentlyContinue
    Wait-Process -Id $process.ProcessId -Timeout 10 -ErrorAction SilentlyContinue
  }
}
function Stop-OwnedVSCode {
  if (-not ($VSCode -or $ManualAcceptance)) { return }
  # Only this runner's random user-data/test paths, never the daily editor.
  $ownedEditors = @(Get-CimInstance Win32_Process -Filter "name='Code.exe'" | Where-Object {
    $_.ExecutablePath -eq $CodeExe -and $_.CommandLine -and $_.CommandLine.Contains($run) -and
      (-not $ManualAcceptance -or $_.CommandLine.Contains((Join-Path $run 'manual-editor/user-data')))
  })
  foreach ($editorProcess in $ownedEditors) { Stop-Process -Id $editorProcess.ProcessId -ErrorAction SilentlyContinue }
  foreach ($editorProcess in $ownedEditors) { Wait-Process -Id $editorProcess.ProcessId -Timeout 5 -ErrorAction SilentlyContinue }
  $mcpDeadline = [DateTime]::UtcNow.AddSeconds(3)
  do {
  $leftoverMcp = @(Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object {
    $_.CommandLine -and $_.CommandLine.Contains($probeCliPath) -and $_.CommandLine.Contains($pairingRunId)
  })
  if ($leftoverMcp.Count) { Start-Sleep -Milliseconds 100 }
  } while ($leftoverMcp.Count -and [DateTime]::UtcNow -lt $mcpDeadline)
  $checks.Add([pscustomobject]@{name='isolated-vscode-mcp-processes-released';passed=($leftoverMcp.Count -eq 0)})
  foreach ($mcpProcess in $leftoverMcp) { Stop-Process -Id $mcpProcess.ProcessId -ErrorAction SilentlyContinue; Wait-Process -Id $mcpProcess.ProcessId -Timeout 5 -ErrorAction SilentlyContinue }
}
function Connector-Responds {
  $request = [Net.HttpWebRequest]::Create("http://127.0.0.1:$ConnectorPort/connector/ping")
  $request.Proxy = $null; $request.AllowAutoRedirect = $false; $request.Timeout = 3000
  try {
    $response = $request.GetResponse()
    try { return ([int]$response.StatusCode -eq 200) } finally { $response.Dispose() }
  } catch { return $false }
}
function Invoke-Lifecycle($operation) {
  $resultPath = Join-Path $profile 'lifecycle-result.json'
  if (Test-Path -LiteralPath $resultPath) { Remove-Item -LiteralPath $resultPath }
  Save-Text (Join-Path $profile 'lifecycle-request.json') (@{operation=$operation} | ConvertTo-Json)
  $deadline = [DateTime]::UtcNow.AddSeconds(10)
  while (-not (Test-Path -LiteralPath $resultPath) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 100 }
  Check ('addon-manager-' + $operation + '-completed') (Test-Path -LiteralPath $resultPath)
  $result = Get-Content -Raw $resultPath | ConvertFrom-Json
  Check ('addon-manager-' + $operation + '-state') ($result.passed -and $result.operation -eq $operation)
}
function Request($path, $authorized = $true, $origin = $false, $method = 'GET') {
  $request = [Net.HttpWebRequest]::Create("http://127.0.0.1:$Port$path")
  $request.Proxy = $null; $request.AllowAutoRedirect = $false; $request.Timeout = 5000
  $request.Method = $method
  if ($authorized) { $request.Headers.Add('Authorization', 'Bearer ' + $token) }
  if ($origin) { $request.Headers.Add('Origin', 'https://example.invalid') }
  try { $response = $request.GetResponse() }
  catch [Net.WebException] { if ($_.Exception.Response) { $response = $_.Exception.Response } else { throw } }
  try {
    $reader = [IO.StreamReader]::new($response.GetResponseStream())
    try { $body = $reader.ReadToEnd() } finally { $reader.Dispose() }
    return @{ status = [int]$response.StatusCode; body = $body }
  } finally { $response.Dispose() }
}
try {
  $nodeInfo = (& $NodeExe -p 'JSON.stringify({node:process.versions.node,uv:process.versions.uv,arch:process.arch})') | ConvertFrom-Json
  if ($LASTEXITCODE -ne 0 -or $nodeInfo.node -notmatch '^24\.(\d+)\.\d+$' -or [int]$Matches[1] -lt 19) { throw 'Use Node 24.19+ within 24.x, or pass -NodeExe with its absolute path' }
  if ($Restart -and ($Conflict -or $Transport -ne 'bounded-socket')) { throw 'Restart requires bounded-socket without Conflict' }
  if ($Lifecycle -and ($Conflict -or $Transport -ne 'bounded-socket')) { throw 'Lifecycle requires bounded-socket without Conflict' }
  if ($Pairing -and ((-not $Restart -and -not $ManualAcceptance) -or -not $Lifecycle -or $Conflict -or $Transport -ne 'bounded-socket')) { throw 'Pairing requires Restart or ManualAcceptance, and Lifecycle with bounded-socket, without Conflict' }
  if ($PairingAbortAfterFirstRound -and -not $Pairing) { throw 'PairingAbortAfterFirstRound requires Pairing' }
  if ($PreferencesUI -and -not $Pairing) { throw 'PreferencesUI requires Pairing' }
  if ($ServiceControl -and (-not $PreferencesUI -or -not $Restart -or $LegacyRecovery -or $HistoryMaintenance -or $VSCode -or $ManualAcceptance -or $CandidateId -or $PairingAbortAfterFirstRound)) { throw 'ServiceControl requires isolated PreferencesUI/Pairing/Restart without candidate/editor/maintenance/abort modes' }
  if ($LegacyRecovery -and (-not $PreferencesUI -or -not $Restart -or $VSCode -or $ManualAcceptance -or $PairingAbortAfterFirstRound)) { throw 'LegacyRecovery requires isolated PreferencesUI/Pairing/Restart without editor or abort modes' }
  if ($HistoryMaintenance -and (-not $PreferencesUI -or -not $Restart -or -not $MaintenanceCrashPoint -or $LegacyRecovery -or $VSCode -or $ManualAcceptance -or $PairingAbortAfterFirstRound)) { throw 'HistoryMaintenance requires isolated PreferencesUI/Pairing/Restart and a crash point without recovery/editor/abort modes' }
  if ($MaintenanceCrashPoint -and -not ($LegacyRecovery -or $HistoryMaintenance)) { throw 'MaintenanceCrashPoint requires explicit LegacyRecovery or HistoryMaintenance' }
  if ($LegacyFixture -ne 'legacy' -and (-not $LegacyRecovery -or $MaintenanceCrashPoint)) { throw 'Invalid-format fixtures require LegacyRecovery without a crash point' }
  if (($VSCode -or $ManualAcceptance) -and (-not $PreferencesUI -or -not (Test-Path -LiteralPath $CodeExe -PathType Leaf))) { throw 'Editor modes require PreferencesUI and an installed Code.exe' }
  if ($VSCodeHostRestart -and (-not $VSCode -or -not $Restart -or $LegacyRecovery -or $HistoryMaintenance -or $MaintenanceCrashPoint -or $ManualAcceptance -or $PairingAbortAfterFirstRound)) { throw 'VSCodeHostRestart requires isolated VSCode/Restart without maintenance/manual/abort modes' }
  if ($ManualAcceptance -and (-not $Pairing -or $Restart -or $VSCode -or $PairingAbortAfterFirstRound)) { throw 'ManualAcceptance requires Pairing, without Restart/VSCode/abort injection' }
  if ($ShowWindows -and -not $ManualAcceptance) { throw 'ShowWindows is only for explicit manual sessions' }
  if ($CandidateId -or $CandidateSha256) {
    if (-not ($CandidateId -and $CandidateSha256 -and $VSCode -and $Pairing -and $Restart -and $PreferencesUI -and $Lifecycle) -or
        $LegacyRecovery -or $HistoryMaintenance -or $MaintenanceCrashPoint -or $ManualAcceptance -or $PairingAbortAfterFirstRound) {
      throw 'Candidate mode requires ID/digest and isolated VSCode/Pairing/Restart/PreferencesUI/Lifecycle without maintenance/manual/abort modes'
    }
  }
  if (($CandidateSwitchId -or $CandidateSwitchSha256) -and
      (-not ($CandidateId -and $CandidateSha256 -and $CandidateSwitchId -and $CandidateSwitchSha256) -or $CandidateSwitchId -eq $CandidateId -or $VSCodeHostRestart)) {
    throw 'Candidate path switch requires two distinct verified candidates without same-window restart mode'
  }
  if ($VSCode -or $ManualAcceptance) { $CodeExe = (Resolve-Path -LiteralPath $CodeExe).Path }
  if ($ManualAcceptance -and (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $CodeExe) 'data'))) { throw 'Portable data directory would override isolated editor paths' }
  if (-not (Test-Path (Join-Path $root 'dist\plugin\bootstrap.js'))) { throw 'Run npm.cmd run build first' }
  # Refuse occupied ports; never terminate an unrelated listener.
  $occupied = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalPort -eq $Port)
  if ($occupied.Count) { throw 'Probe port occupied' }
  if ($ConnectorPort -ne 0) {
    if ($ConnectorPort -lt 1024 -or $ConnectorPort -gt 65535 -or $ConnectorPort -eq $Port) { throw 'Invalid separate Connector port' }
    if (@(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalPort -eq $ConnectorPort).Count) { throw 'Connector probe port occupied' }
  }
  if ($CandidateId) {
    $verified = (& $NodeExe (Join-Path $root 'dist\tests\candidate-package.js') verify $CandidateId $CandidateSha256) | ConvertFrom-Json
    Check 'candidate-complete-inventory-verified-before-host-load' ($LASTEXITCODE -eq 0 -and $verified.verified)
    $candidateVerified = $true
    if ($CandidateSwitchId) {
      $alternateVerified = (& $NodeExe (Join-Path $root 'dist\tests\candidate-package.js') verify $CandidateSwitchId $CandidateSwitchSha256) | ConvertFrom-Json
      Check 'alternate-candidate-complete-inventory-verified-before-host-load' ($LASTEXITCODE -eq 0 -and $alternateVerified.verified)
      $candidateSwitchVerified = $true
    }
    $state = (& $NodeExe (Join-Path $root 'dist\tests\prepare-synthetic-state.js')) | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or -not $state.root -or -not $state.stateId) { throw 'Candidate state preparation failed' }
    $payload = Join-Path $root ('.artifacts\package-' + $CandidateId + '\payload')
    $addon = Join-Path $payload 'addon'
    $probeCliPath = Join-Path $payload 'bridge\dist\src\cli.js'
    $candidateContext = @{id=$CandidateId;manifestSha256=$CandidateSha256;stateRoot=$state.root}
    $initialCandidateContext = $candidateContext
    if ($CandidateSwitchId) { $alternateCandidateContext = @{id=$CandidateSwitchId;manifestSha256=$CandidateSwitchSha256;stateRoot=$state.root} }
  }
  foreach ($dir in @($profile,$data,$extensions)) { [IO.Directory]::CreateDirectory($dir) | Out-Null }
  if (-not $CandidateId) { [IO.Directory]::CreateDirectory($addon) | Out-Null }
  if ($candidateContext) {
    Save-Text (Join-Path $run 'candidate-context.json') (@{syntheticOnly=$true;candidate=$candidateContext;addonPath=$addon;cliPath=$probeCliPath;instanceId=$instanceId;pairingRunId=$pairingRunId} | ConvertTo-Json -Depth 4)
  }
  if ($ManualAcceptance) {
    $manualId = Split-Path -Leaf $run; $manualId = $manualId.Substring('listener-'.Length)
    $manualLease = Get-ManualLease $manualId
    if (-not $manualLease.owned) { throw 'Manual session already owned' }
    $manualState = [pscustomobject]@{schemaVersion=1;syntheticOnly=$true;sessionId=$manualId;instanceId=$instanceId;pairingRunId=$pairingRunId;
      phase='starting';reason='running';expiresAt=[DateTime]::UtcNow.AddSeconds($ManualSeconds).ToString('o');port=$Port;codeExe=$CodeExe;zoteroExe=$ZoteroExe;ownerPid=$PID;codePid=$null;restarts=0;cleanupPassed=$false}
    Set-ManualState $manualState $run
    Write-Output ('Preparing manual session: ' + $manualId)
  }
  Save-Text (Join-Path $run 'runtime.json') ($nodeInfo | ConvertTo-Json)
  # Candidate mode registers the verified package directory directly. No source
  # bootstrap/modules/UI are copied over it, and all mutable state stays outside.
  if (-not $CandidateId) {
  $bootstrap = if ($Transport -eq 'bounded-socket') { 'dist\socket-plugin\bootstrap.js' } else { 'dist\plugin\bootstrap.js' }
  Copy-Item -LiteralPath (Join-Path $root $bootstrap) -Destination $addon
  if ($Transport -eq 'bounded-socket') {
    Copy-Item -LiteralPath (Join-Path $root 'dist\shared\gateway-core.sys.mjs') -Destination $addon
    Copy-Item -LiteralPath (Join-Path $root 'dist\shared\provider-contract.sys.mjs') -Destination $addon
    foreach ($module in @('gateway-error','tracker-records-gateway','tracker-records-contract','tracker-registration-probe','tracker-read-probe','tracker-read-gateway','tracker-read-contract')) {
      Copy-Item -LiteralPath (Join-Path $root ('dist\shared\' + $module + '.sys.mjs')) -Destination $addon
    }
    if ($Pairing) {
      Copy-Item -LiteralPath (Join-Path $root 'dist\shared\bridge-protocol.sys.mjs') -Destination $addon
      Copy-Item -LiteralPath (Join-Path $root 'dist\shared\pairing-core.sys.mjs') -Destination $addon
      Copy-Item -LiteralPath (Join-Path $root 'dist\shared\authority-maintenance.sys.mjs') -Destination $addon
      Copy-Item -LiteralPath (Join-Path $root 'dist\shared\host-maintenance.sys.mjs') -Destination $addon
      Copy-Item -LiteralPath (Join-Path $root 'dist\shared\archive-recovery.sys.mjs') -Destination $addon
      Copy-Item -LiteralPath (Join-Path $root 'dist\shared\legacy-recovery.sys.mjs') -Destination $addon
      if ($MaintenanceCrashPoint) {
        $maintenanceModule = if ($HistoryMaintenance) { 'host-maintenance' } else { 'legacy-recovery' }
        $wrapperScript = if ($HistoryMaintenance) { 'history-pause-wrapper.js' } else { 'maintenance-pause-wrapper.js' }
        Copy-Item -LiteralPath (Join-Path $root ('dist\shared\' + $maintenanceModule + '.sys.mjs')) -Destination (Join-Path $addon ($maintenanceModule + '-base.sys.mjs'))
        $pauseWrapper = Get-Content -LiteralPath (Join-Path $PSScriptRoot $wrapperScript) -Raw -Encoding UTF8
        $pauseWrapper = $pauseWrapper.Replace('__OWNED_PROFILE__', (ConvertTo-Json -InputObject $profile -Compress))
        Save-Text (Join-Path $addon ($maintenanceModule + '.sys.mjs')) $pauseWrapper
      }
      Copy-Item -LiteralPath (Join-Path $root 'dist\shared\pairing-router.sys.mjs') -Destination $addon
      Copy-Item -LiteralPath (Join-Path $root 'dist\shared\settings-ui.sys.mjs') -Destination $addon
      Copy-Item -LiteralPath (Join-Path $root 'dist\shared\service-control.sys.mjs') -Destination $addon
      Copy-Item -LiteralPath (Join-Path $root 'plugin\ui') -Destination $addon -Recurse
      Copy-Item -LiteralPath (Join-Path $root 'plugin\locale') -Destination $addon -Recurse
    }
  }
  Copy-Item -LiteralPath (Join-Path $root 'plugin\manifest.json') -Destination $addon
  }
  Save-Text (Join-Path $extensions '{f4e9ddf1-6269-4d1b-a5fb-6ca7cb934a93}') $addon
  if ($CandidateId) { Check 'zotero-registers-package-addon-directly' ([IO.File]::ReadAllText((Join-Path $extensions '{f4e9ddf1-6269-4d1b-a5fb-6ca7cb934a93}')) -eq $addon) }
  if ($Lifecycle) {
    $driver = Join-Path $run 'lifecycle-driver'
    [IO.Directory]::CreateDirectory($driver) | Out-Null
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'lifecycle-driver.js') -Destination (Join-Path $driver 'bootstrap.js')
    if ($PreferencesUI) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'preferences-driver.js') -Destination $driver }
    $manifest = Get-Content -Raw (Join-Path $addon 'manifest.json') | ConvertFrom-Json
    $manifest.applications.zotero.id = '{ec3e2ee9-ac58-429c-9947-0bdb44650b87}'
    $manifest.name = 'Synthetic Lifecycle Test Driver'
    Save-Text (Join-Path $driver 'manifest.json') ($manifest | ConvertTo-Json -Depth 8)
    Save-Text (Join-Path $extensions $manifest.applications.zotero.id) $driver
  }
  $bytes = New-Object byte[] 32
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  $token = -join ($bytes | ForEach-Object { $_.ToString('x2') })
  $sha = [Security.Cryptography.SHA256]::Create()
  try { $digest = -join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($token)) | ForEach-Object { $_.ToString('x2') }) }
  finally { $sha.Dispose() }
  $driverURI = if ($PreferencesUI) { ([Uri](Join-Path $driver 'preferences-driver.js')).AbsoluteUri } else { $null }
  Save-Text (Join-Path $profile 'synthetic-probe.json') (@{syntheticOnly=$true;port=$Port;tokenHash=$digest;transport=$Transport;lifecycle=[bool]$Lifecycle;pairing=[bool]$Pairing;instanceId=$instanceId;preferencesUI=[bool]$PreferencesUI;preferencesDriverURI=$driverURI} | ConvertTo-Json)
  # Existing communication probes explicitly opt in inside their generated
  # profile. ServiceControl instead exercises fresh default-off consent.
  if ($Pairing -and -not $ServiceControl) { Save-Text (Join-Path $profile 'synthetic-service.json') (@{schemaVersion=1;instanceId=$instanceId;enabled=$true} | ConvertTo-Json -Compress) }
  $prefs = [ordered]@{
    'extensions.zotero.useDataDir'=$true; 'extensions.zotero.dataDir'=$data
    'extensions.zotero.httpServer.enabled'=($ConnectorPort -ne 0); 'extensions.zotero.httpServer.localAPI.enabled'=$false
    'extensions.zotero.sync.autoSync'=$false; 'extensions.zotero.automaticScraperUpdates'=$false
    'extensions.zotero.firstRun2'=$false; 'extensions.zotero.firstRunGuidance'=$false
    'extensions.zoteroWinWordIntegration.skipInstallation'=$true
    'extensions.zoteroOpenOfficeIntegration.skipInstallation'=$true
    'extensions.autoDisableScopes'=0; 'extensions.enabledScopes'=15; 'extensions.startupScanScopes'=15
    'extensions.update.enabled'=$false; 'app.update.enabled'=$false
    'browser.shell.checkDefaultBrowser'=$false
  }
  if ($ConnectorPort -ne 0) { $prefs['extensions.zotero.httpServer.port'] = $ConnectorPort }
  if ($PreferencesUI) { $prefs['intl.locale.requested'] = $UILocale; $prefs['browser.theme.toolbar-theme'] = 1 }
  $lines = foreach ($entry in $prefs.GetEnumerator()) {
    'user_pref(' + (ConvertTo-Json -InputObject $entry.Key -Compress) + ', ' + (ConvertTo-Json -InputObject $entry.Value -Compress) + ');'
  }
  Save-Text (Join-Path $profile 'user.js') ($lines -join "`n")
  if ($Conflict) {
    $blocker = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $Port)
    $blocker.Server.ExclusiveAddressUse = $true
    $blocker.Start()
  }
  $rounds = if ($CandidateSwitchId) { 3 } elseif ($VSCodeHostRestart) { 1 } elseif ($MaintenanceCrashPoint) { 3 } elseif ($Restart) { 2 } else { 1 }
  for ($round = 1; $round -le $rounds; $round++) {
  if ($round -gt 1) {
    if ($CandidateSwitchId) { Stop-OwnedVSCode }
    if ($MaintenanceCrashPoint -and $round -eq 3) {
      $paused = Get-Content -LiteralPath (Join-Path $profile 'maintenance-paused.json') -Raw -Encoding UTF8 | ConvertFrom-Json
      Check 'maintenance-pause-instance-and-stage' ($paused.instanceId -eq $instanceId -and $paused.stage -eq $MaintenanceCrashPoint)
      $hostsBeforeKill = @(Get-CimInstance Win32_Process -Filter "name='zotero.exe'" | Where-Object {
        $_.ExecutablePath -eq $ZoteroExe -and $_.CommandLine -and $_.CommandLine.Contains($profile)
      })
      Check 'maintenance-owned-host-was-running' ($hostsBeforeKill.Count -gt 0)
    }
    Stop-OwnedZotero
    if ($MaintenanceCrashPoint -and $round -eq 3) {
      $hostsAfterKill = @(Get-CimInstance Win32_Process -Filter "name='zotero.exe'" | Where-Object {
        $_.ExecutablePath -eq $ZoteroExe -and $_.CommandLine -and $_.CommandLine.Contains($profile)
      })
      Check 'maintenance-exact-owned-host-killed' ($hostsAfterKill.Count -eq 0)
      Save-Text (Join-Path $run 'maintenance-kill.json') (@{instanceId=$instanceId;stage=$MaintenanceCrashPoint;ownedPids=@($hostsBeforeKill | ForEach-Object ProcessId);remainingOwned=$hostsAfterKill.Count} | ConvertTo-Json)
      Invoke-MaintenanceInterruption 'after-stop'
      foreach ($marker in @('maintenance-pause.json','maintenance-paused.json','lifecycle-request.json','lifecycle-result.json')) {
        Remove-Item -LiteralPath (Join-Path $profile $marker) -ErrorAction SilentlyContinue
      }
    }
    # Process exit and Windows TCP table updates need not become visible together.
    # Wait finitely; never bypass a remaining listener or change the requested port.
    $deadline = [DateTime]::UtcNow.AddSeconds(5)
    do {
      $remaining = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -eq $Port -or ($ConnectorPort -ne 0 -and $_.LocalPort -eq $ConnectorPort) })
      if ($remaining.Count) { Start-Sleep -Milliseconds 100 }
    } while ($remaining.Count -and [DateTime]::UtcNow -lt $deadline)
    Check 'restart-old-listeners-released' ($remaining.Count -eq 0)
    # Remove only known probe markers; preserve this same profile and its data.
    foreach ($marker in @('probe-ready.json','probe-stopped.json')) {
      Remove-Item -LiteralPath (Join-Path $profile $marker) -ErrorAction SilentlyContinue
    }
  }
  $suffix = if ($round -eq 1) { '' } elseif ($round -eq 2) { '-restart' } else { '-recovered' }
  if ($CandidateSwitchId) {
    # Only after the old editor/MCP and host have stopped; preserve profile/data/state.
    $candidateContext = if ($round -eq 2) { $alternateCandidateContext } else { $initialCandidateContext }
    $phase = @('initial','forward','rollback')[$round - 1]
    $selected = (& $NodeExe (Join-Path $root 'dist\tests\candidate-package.js') verify $candidateContext.id $candidateContext.manifestSha256) | ConvertFrom-Json
    Check ('selected-candidate-verified-' + $phase) ($LASTEXITCODE -eq 0 -and $selected.verified)
    $payload = Join-Path $root ('.artifacts\package-' + $candidateContext.id + '\payload')
    $addon = Join-Path $payload 'addon'; $probeCliPath = Join-Path $payload 'bridge\dist\src\cli.js'
    Save-Text (Join-Path $extensions '{f4e9ddf1-6269-4d1b-a5fb-6ca7cb934a93}') $addon
    Save-Text (Join-Path $run ('candidate-path-' + $phase + '.json')) (@{phase=$phase;candidate=$candidateContext;addonPath=$addon;cliPath=$probeCliPath;pairingRunId=$pairingRunId;instanceId=$instanceId} | ConvertTo-Json -Depth 4)
  }
  if ($LegacyRecovery -and $round -eq 2) {
    # Only this generated, stopped profile: deliberately construct the legacy
    # fixture from its own synthetic snapshot; never touch an installed library.
    $authorityPath = Join-Path $profile 'synthetic-pairing.json'
    $legacySnapshot = Get-Content -LiteralPath $authorityPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($legacySnapshot.schemaVersion -ne 2 -or $legacySnapshot.instanceId -ne $instanceId) { throw 'Unexpected synthetic recovery fixture' }
    $legacySnapshot.schemaVersion = 1
    foreach ($record in $legacySnapshot.clients) { $record.PSObject.Properties.Remove('bindings') }
    if ($LegacyFixture -eq 'future') { $legacySnapshot.schemaVersion = 99 }
    if ($LegacyFixture -eq 'foreign') { $legacySnapshot.instanceId = [Guid]::NewGuid().ToString() }
    if ($LegacyFixture -eq 'corrupt') { Save-Text $authorityPath '{"schemaVersion":' }
    else { Save-Text $authorityPath ($legacySnapshot | ConvertTo-Json -Depth 12 -Compress) }
    $fixtureHash = (Get-FileHash -LiteralPath $authorityPath -Algorithm SHA256).Hash
  }
  $hostWindowStyle = if ($ManualAcceptance -and $ShowWindows) { 'Normal' } else { 'Hidden' }
  $child = Start-Process -FilePath $ZoteroExe -ArgumentList @('-no-remote','-ZoteroDebugText','-profile',('"' + $profile + '"')) -WindowStyle $hostWindowStyle -PassThru -RedirectStandardOutput (Join-Path $run ('stdout' + $suffix + '.log')) -RedirectStandardError (Join-Path $run ('stderr' + $suffix + '.log'))
  $readyFile = Join-Path $profile 'probe-ready.json'
  $deadline = [DateTime]::UtcNow.AddSeconds(35)
  while (-not (Test-Path -LiteralPath $readyFile) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 250 }
  Check 'plugin-started' (Test-Path -LiteralPath $readyFile)
  $ready = Get-Content -Raw $readyFile | ConvertFrom-Json
  if ($Conflict) {
    Check 'occupied-port-startup-rejected' ($ready.ready -eq $false)
    $owner = @(Get-NetTCPConnection -State Listen | Where-Object LocalPort -eq $Port)
    Check 'original-listener-preserved' ($owner.Count -eq 1 -and $owner[0].OwningProcess -eq $PID)
    if ($ConnectorPort -ne 0) { Check 'connector-survives-bridge-bind-failure' (Connector-Responds) }
  } elseif ($LegacyRecovery -and $LegacyFixture -ne 'legacy' -and $round -eq 2) {
    Check 'invalid-state-startup-refused-without-recovery' ($ready.ready -eq $false -and -not $ready.recovery)
    Check 'invalid-state-reader-port-closed' (@(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalPort -eq $Port).Count -eq 0)
    Check 'invalid-state-source-byte-hash-unchanged' ((Get-FileHash -LiteralPath (Join-Path $profile 'synthetic-pairing.json') -Algorithm SHA256).Hash -eq $fixtureHash)
    Check 'invalid-state-no-archive-created' (@(Get-ChildItem -LiteralPath $profile -Filter 'synthetic-pairing.archive-*.json' -File).Count -eq 0)
    Invoke-Lifecycle 'settings-absent'
    if ($ConnectorPort -ne 0) { Check 'connector-survives-invalid-state-refusal' (Connector-Responds) }
  } elseif ($HistoryMaintenance -and $round -ge 2) {
    Check 'history-maintenance-normal-host-ready' ($ready.ready -eq $true)
    if ($round -eq 2) { Invoke-MaintenanceInterruption 'pause'; continue }
    Invoke-MaintenanceInterruption 'after-restart'
    Check 'history-maintenance-reader-port-released' (@(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalPort -eq $Port).Count -eq 0)
    if ($ConnectorPort -ne 0) { Check 'connector-survives-history-maintenance' (Connector-Responds) }
  } elseif ($LegacyRecovery -and $round -ge 2) {
    $targetResumed = ($MaintenanceCrashPoint -eq 'target-published' -and $round -eq 3)
    if ($targetResumed) { Check 'maintenance-committed-target-starts-normal-host' ($ready.ready -eq $true) }
    else {
      Check 'legacy-recovery-without-reader' ($ready.ready -eq $false -and $ready.recovery -eq $true)
      Check 'legacy-bridge-port-closed' (@(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalPort -eq $Port).Count -eq 0)
    }
    if ($MaintenanceCrashPoint -and $round -eq 2) { Invoke-MaintenanceInterruption 'pause'; continue }
    if ($MaintenanceCrashPoint -and $round -eq 3) { Invoke-MaintenanceInterruption 'after-restart' }
    $chainPath = Join-Path $run 'legacy-result.json'
    $chainConfig = @{port=$Port;token=$token;output=$chainPath;controlDir=$profile;instanceId=$instanceId;pairingRunId=$pairingRunId;resumedAfterTarget=[bool]$targetResumed} | ConvertTo-Json -Compress
    $chainConfig | & $NodeExe (Join-Path $root 'dist\tests\host-legacy-chain.js')
    $chainConfig = $null
    $legacyExitCode = $LASTEXITCODE
    foreach ($entry in (Get-Content -Raw $chainPath | ConvertFrom-Json)) { $checks.Add($entry) }
    Check 'legacy-recovery-chain' ($legacyExitCode -eq 0)
  } else {
  Check 'listener-ready' $ready.ready
  if ($ServiceControl) {
    Check 'persistent-service-starts-without-listener' ($ready.listening -eq $false)
    Check 'persistent-service-port-stays-closed' (@(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalPort -eq $Port).Count -eq 0)
    $serviceConfig = Get-Content -LiteralPath (Join-Path $profile 'synthetic-service.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    Check 'persistent-service-saved-off-for-same-instance' ($serviceConfig.schemaVersion -eq 1 -and $serviceConfig.instanceId -eq $instanceId -and $serviceConfig.enabled -eq $false)
    if ($ConnectorPort -ne 0) { Check 'connector-works-while-service-off' (Connector-Responds) }
    Invoke-Lifecycle 'ui-open'
    Invoke-Lifecycle 'ui-service-on'
    Check 'explicit-native-service-enable-binds' (@(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalPort -eq $Port).Count -eq 1)
  }
  if ($Lifecycle) {
    # Keep both idle and partial-frame connections open during actual disable.
    $pendingClients = @([Net.Sockets.TcpClient]::new(), [Net.Sockets.TcpClient]::new())
    foreach ($pendingClient in $pendingClients) { $pendingClient.Connect('127.0.0.1', $Port) }
    $partial = [Text.Encoding]::ASCII.GetBytes('ZMP1')
    $pendingClients[1].GetStream().Write($partial, 0, $partial.Length)
    $elapsed = [Diagnostics.Stopwatch]::StartNew()
    Start-Sleep -Milliseconds 100
    Invoke-Lifecycle 'disable'
    foreach ($pendingClient in $pendingClients) {
      $pendingClient.ReceiveTimeout = 500
      $closed = $false
      try { $closed = ($pendingClient.GetStream().ReadByte() -eq -1) }
      catch [IO.IOException] {
        # A reset is closure; a local read timeout is not evidence of closure.
        $socketError = $_.Exception.InnerException
        $closed = ($socketError -is [Net.Sockets.SocketException] -and $socketError.SocketErrorCode -in @([Net.Sockets.SocketError]::ConnectionReset, [Net.Sockets.SocketError]::ConnectionAborted))
      }
      Check 'disabled-addon-closes-inflight-connection' ($closed -and $elapsed.ElapsedMilliseconds -lt 1200)
      $pendingClient.Dispose()
    }
    $pendingClients = @()
    $deadline = [DateTime]::UtcNow.AddSeconds(5)
    do {
      $listening = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalPort -eq $Port).Count -gt 0
      if ($listening) { Start-Sleep -Milliseconds 100 }
    } while ($listening -and [DateTime]::UtcNow -lt $deadline)
    Check 'disabled-addon-port-released' (-not $listening)
    if ($ConnectorPort -ne 0) { Check 'connector-survives-addon-disable' (Connector-Responds) }
    Remove-Item -LiteralPath $readyFile
    Invoke-Lifecycle 'enable'
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    while (-not (Test-Path -LiteralPath $readyFile) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 100 }
    Check 'enabled-addon-fresh-startup' ((Test-Path -LiteralPath $readyFile) -and (Get-Content -Raw $readyFile | ConvertFrom-Json).ready)
  }
  if ($ConnectorPort -ne 0) {
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    while (-not (Connector-Responds) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 200 }
    Check 'connector-responds-alongside-bridge' (Connector-Responds)
  }
  $sockets = @(Get-NetTCPConnection -State Listen | Where-Object LocalPort -eq $Port)
  Check 'only-ipv4-loopback' ($sockets.Count -gt 0 -and @($sockets | Where-Object LocalAddress -ne '127.0.0.1').Count -eq 0)
  if ($ManualAcceptance) {
    $manualState.expiresAt = [DateTime]::UtcNow.AddSeconds($ManualSeconds).ToString('o')
    Invoke-ManualOnlineSession $manualState $run $NodeExe ([bool]$ShowWindows) ([ref]$child) ([ref]$manualEditorTracking)
    Check 'manual-online-session-finished' $true
    continue
  }
  if ($Transport -eq 'http') {
  Check 'no-token-rejected' ((Request '/synthetic/alpha' $false).status -eq 401)
  Check 'origin-rejected' ((Request '/synthetic/alpha' $true $true).status -eq 403)
  Check 'method-rejected' ((Request '/synthetic/alpha' $true $false 'POST').status -eq 400)
  Check 'unauthorized-source-rejected' ((Request '/synthetic/beta').status -eq 403)
  $result = Request '/synthetic/alpha'
  Check 'synthetic-read' ($result.status -eq 200 -and ($result.body | ConvertFrom-Json).synthetic)
  $chainConfig = @{port=$Port;token=$token;output=(Join-Path $run 'chain-result.json')} | ConvertTo-Json -Compress
  $chainConfig | & $NodeExe (Join-Path $root 'dist\tests\probe-chain.js')
  $chainConfig = $null
  Check 'mcp-chain-and-http-checks' ($LASTEXITCODE -eq 0)
  # Preserve measured limitations in the top-level result and final exit status.
  # Continue teardown checks even when a required boundary is not yet satisfied.
  foreach ($entry in (Get-Content -Raw (Join-Path $run 'chain-result.json') | ConvertFrom-Json)) {
    $checks.Add($entry)
  }
  Check 'authenticated-stop' ((Request '/probe/stop').status -eq 200)
  } else {
    $chainPath = Join-Path $run ('chain-result' + $suffix + '.json')
    $chainOptions = @{port=$Port;token=$token;output=$chainPath;readSamples=$ReadSamples}
    if ($Lifecycle) { $chainOptions['controlDir'] = $profile }
    if ($Pairing) {
      $chainOptions = @{port=$Port;token=$token;output=$chainPath;controlDir=$profile;instanceId=$instanceId;pairingRunId=$pairingRunId;restart=($round -gt 1);leaveRunning=($round -eq 1 -and -not $VSCodeHostRestart)}
      if ($PreferencesUI) { $chainOptions['preferencesUI'] = $true }
      if ($ServiceControl) { $chainOptions['serviceControl'] = $true }
      if ($VSCode) { $chainOptions['vscodeExe'] = $CodeExe }
      if ($VSCodeHostRestart) { $chainOptions['vscodeHostRestart'] = $true }
      if ($candidateContext) { $chainOptions['candidate'] = $candidateContext }
      if ($CandidateSwitchId) { $chainOptions = @{port=$Port;token=$token;output=$chainPath;controlDir=$profile;instanceId=$instanceId;pairingRunId=$pairingRunId;vscodeExe=$CodeExe;phase=$phase;candidate=$candidateContext} }
    }
    $chainConfig = $chainOptions | ConvertTo-Json -Compress
    $chainScript = if ($CandidateSwitchId) { 'dist\tests\host-candidate-path-chain.js' } elseif ($Pairing) { 'dist\tests\host-pairing-chain.js' } else { 'dist\tests\socket-chain.js' }
    if ($VSCodeHostRestart) { $chainExitCode = Invoke-ChainWithHostRestart $chainConfig $chainScript }
    else { $chainConfig | & $NodeExe (Join-Path $root $chainScript); $chainExitCode = $LASTEXITCODE }
    $chainConfig = $null
    foreach ($entry in (Get-Content -Raw $chainPath | ConvertFrom-Json)) { $entry.name += $suffix; $checks.Add($entry) }
    Check 'bounded-socket-chain' ($chainExitCode -eq 0)
    if ($PairingAbortAfterFirstRound -and $round -eq 1) { throw 'Simulated interruption after first pairing round' }
  }
  if ($CandidateSwitchId -or $VSCodeHostRestart -or -not ($Pairing -and $round -eq 1)) {
  $deadline = [DateTime]::UtcNow.AddSeconds(5)
  while (-not (Test-Path (Join-Path $profile 'probe-stopped.json')) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 100 }
  Check 'stop-completed' (Test-Path (Join-Path $profile 'probe-stopped.json'))
  Check 'port-released' (@(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalPort -eq $Port).Count -eq 0)
  if ($ConnectorPort -ne 0) { Check 'connector-survives-bridge-stop' (Connector-Responds) }
  }
  if ($round -gt 1) { Check 'same-profile-restart-chain-completed' $true }
  }
  }
} catch { if ($manualState) { $manualState.reason = 'session_failed' }; $checks.Add([pscustomobject]@{name='probe-error';passed=$false;detail=$_.Exception.Message}) }
finally {
  foreach ($pendingClient in $pendingClients) { $pendingClient.Dispose() }
  if ($blocker) { $blocker.Stop() }
  if ($manualState) { try { Stop-ManualPreparation $manualState } catch { $checks.Add([pscustomobject]@{name='manual-preparation-teardown';passed=$false}) } }
  try { Stop-OwnedVSCode } catch { $checks.Add([pscustomobject]@{name='isolated-vscode-teardown';passed=$false}) }
  if ($manualEditorTracking) {
    try { Complete-ManualEditorTracking $manualEditorTracking $manualState.reason }
    catch { $checks.Add([pscustomobject]@{name='manual-process-diagnostic';passed=$false}) }
    $manualEditorTracking = $null
  }
  Stop-OwnedZotero
  if ($manualState) { $checks.Add([pscustomobject]@{name='manual-owned-processes-released';passed=(@(Get-ManualOwnedProcesses $manualState $run).Count -eq 0)}) }
  $pairingDirectory = Join-Path $root ('.artifacts\pairing-' + $pairingRunId)
  if ($candidateContext) { $pairingDirectory = Join-Path $candidateContext.stateRoot ('pairing-' + $pairingRunId) }
  if ($Pairing -and (Test-Path -LiteralPath $pairingDirectory)) {
    try {
      $cleanupOptions = @{instanceId=$instanceId;pairingRunId=$pairingRunId}
      if ($candidateContext) { $cleanupOptions['stateRoot'] = $candidateContext.stateRoot }
      ($cleanupOptions | ConvertTo-Json -Compress) | & $NodeExe (Join-Path $root 'dist\tests\host-pairing-cleanup.js')
      $checks.Add([pscustomobject]@{name='outer-owned-credential-cleanup';passed=($LASTEXITCODE -eq 0)})
    } catch { $checks.Add([pscustomobject]@{name='outer-owned-credential-cleanup';passed=$false}) }
  }
  if ($candidateVerified) {
    try {
      $verifiedAfter = (& $NodeExe (Join-Path $root 'dist\tests\candidate-package.js') verify $CandidateId $CandidateSha256) | ConvertFrom-Json
      $checks.Add([pscustomobject]@{name='candidate-complete-inventory-unchanged-after-teardown';passed=($LASTEXITCODE -eq 0 -and $verifiedAfter.verified)})
    } catch { $checks.Add([pscustomobject]@{name='candidate-complete-inventory-unchanged-after-teardown';passed=$false}) }
  }
  if ($candidateSwitchVerified) {
    try {
      $alternateAfter = (& $NodeExe (Join-Path $root 'dist\tests\candidate-package.js') verify $CandidateSwitchId $CandidateSwitchSha256) | ConvertFrom-Json
      $checks.Add([pscustomobject]@{name='alternate-candidate-complete-inventory-unchanged-after-teardown';passed=($LASTEXITCODE -eq 0 -and $alternateAfter.verified)})
    } catch { $checks.Add([pscustomobject]@{name='alternate-candidate-complete-inventory-unchanged-after-teardown';passed=$false}) }
  }
  if (Test-Path -LiteralPath $run) {
    $leak = $false
    foreach ($log in @('stdout.log','stderr.log','stdout-restart.log','stderr-restart.log','stdout-recovered.log','stderr-recovered.log','stdout-hostrestart.log','stderr-hostrestart.log','restart-chain-stdout.log','restart-chain-stderr.log')) {
      $path = Join-Path $run $log
      if ((Test-Path $path) -and $token) {
        $stream = [IO.File]::Open($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
        $reader = [IO.StreamReader]::new($stream)
        try { $leak = $leak -or $reader.ReadToEnd().Contains($token) } finally { $reader.Dispose() }
      }
    }
    $checks.Add([pscustomobject]@{name='captured-logs-no-token';passed=(-not $leak)})
    Save-Text (Join-Path $run 'result.json') ($checks | ConvertTo-Json -Depth 4)
  }
  try { if ($manualState) {
    $manualState.cleanupPassed = (@($checks | Where-Object { $_.name -eq 'outer-owned-credential-cleanup' -and $_.passed }).Count -eq 1 -and
      @($checks | Where-Object { $_.name -match 'teardown|released' -and -not $_.passed }).Count -eq 0)
    $manualState.phase = if ($manualState.cleanupPassed) { 'stopped' } else { 'failed' }
    Set-ManualState $manualState $run
  } } catch {
    $checks.Add([pscustomobject]@{name='manual-state-record';passed=$false})
    Save-Text (Join-Path $run 'result.json') ($checks | ConvertTo-Json -Depth 4)
  } finally { if ($manualLease) { Close-ManualLease $manualLease; $manualLease = $null } }
  $token = $null
}
$failedChecks = @($checks | Where-Object { -not $_.passed })
if ($ReadSamples -gt 1 -or $Pairing) {
  [pscustomobject]@{checks=$checks.Count;passed=($checks.Count - $failedChecks.Count);failed=$failedChecks.Count} | Format-Table -AutoSize
  if ($failedChecks.Count) { $failedChecks | Format-Table -AutoSize }
} else { $checks | Format-Table -AutoSize }
Write-Output ('Evidence: ' + $run)
if ($failedChecks.Count) { exit 1 }
