param([string]$ZoteroExe = 'C:\Program Files\Zotero\zotero.exe',
  [string]$NodeExe = 'node', [string]$TrackerRoot = 'D:\GitHub\zotero-citation-tracker')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$utf8 = New-Object Text.UTF8Encoding($false)
$child = $null
$checks = [Collections.Generic.List[object]]::new()
$run = $null
function Save-Text($path, $text) { [IO.File]::WriteAllText($path, $text, $utf8) }
function Check($name, $passed) { $checks.Add(@{name=$name;passed=[bool]$passed}); if (-not $passed) { throw "Check failed: $name" } }
function Owned-Hosts {
  @(Get-CimInstance Win32_Process -Filter "name='zotero.exe'" | Where-Object { $_.ExecutablePath -eq $ZoteroExe -and $_.CommandLine -and $_.CommandLine.Contains($profile) })
}
try {
  $context = (& $NodeExe (Join-Path $PSScriptRoot 'prepare-tracker-native.mjs') --tracker-root $TrackerRoot) | ConvertFrom-Json
  if ($LASTEXITCODE -ne 0 -or -not $context.run -or $context.syntheticOnly -ne $true) { throw 'Native fixture preparation failed' }
  $run = $context.run
  $profile = Join-Path $run 'profile'
  $data = Join-Path $run 'data'
  $extensions = Join-Path $profile 'extensions'
  foreach ($dir in @($profile,$data,$extensions)) { [IO.Directory]::CreateDirectory($dir) | Out-Null }
  Save-Text (Join-Path $extensions $context.sourceID) $context.folders.source
  Save-Text (Join-Path $extensions $context.centerID) $context.folders.center
  Save-Text (Join-Path $extensions $context.driverID) $context.folders.driver
  $prefs = [ordered]@{
    'extensions.zotero.useDataDir'=$true; 'extensions.zotero.dataDir'=$data
    'extensions.zotero.httpServer.enabled'=$false; 'extensions.zotero.httpServer.localAPI.enabled'=$false
    'extensions.zotero.sync.autoSync'=$false; 'extensions.zotero.automaticScraperUpdates'=$false
    'extensions.zotero.firstRun2'=$false; 'extensions.zotero.firstRunGuidance'=$false
    'extensions.zoteroWinWordIntegration.skipInstallation'=$true; 'extensions.zoteroOpenOfficeIntegration.skipInstallation'=$true
    'extensions.autoDisableScopes'=0; 'extensions.enabledScopes'=15; 'extensions.startupScanScopes'=15
    'extensions.update.enabled'=$false; 'app.update.enabled'=$false; 'browser.shell.checkDefaultBrowser'=$false
  }
  $lines = foreach ($entry in $prefs.GetEnumerator()) { 'user_pref(' + (ConvertTo-Json -InputObject $entry.Key -Compress) + ', ' + (ConvertTo-Json -InputObject $entry.Value -Compress) + ');' }
  Save-Text (Join-Path $profile 'user.js') ($lines -join "`n")
  $epochs = @()
  for ($round=1; $round -le 2; $round++) {
    $config = $context | Select-Object * -ExcludeProperty round
    $config | Add-Member -NotePropertyName round -NotePropertyValue $round
    Save-Text (Join-Path $profile 'tracker-native.json') ($config | ConvertTo-Json -Depth 8)
    $resultPath = Join-Path $profile ('native-result-' + $round + '.json')
    $child = Start-Process -FilePath $ZoteroExe -ArgumentList @('-no-remote','-ZoteroDebugText','-profile',('"' + $profile + '"')) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $run ('stdout-' + $round + '.log')) -RedirectStandardError (Join-Path $run ('stderr-' + $round + '.log'))
    $deadline = [DateTime]::UtcNow.AddSeconds(100)
    while (-not (Test-Path -LiteralPath $resultPath) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 200 }
    Check ('native-result-round-' + $round) (Test-Path -LiteralPath $resultPath)
    $result = Get-Content -LiteralPath $resultPath -Raw -Encoding UTF8 | ConvertFrom-Json
    Check ('native-run-identity-round-' + $round) ($result.runID -eq $context.runID -and $result.round -eq $round)
    foreach ($check in $result.checks) { $checks.Add(@{name=('round-' + $round + ':' + $check.name);passed=$check.passed}) }
    Check ('native-checks-round-' + $round) $result.passed
    $epochs += $result.firstEpoch
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    while ((Owned-Hosts).Count -gt 0 -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 100 }
    Check ('native-normal-host-exit-round-' + $round) ((Owned-Hosts).Count -eq 0)
  }
  Check 'native-host-restart-new-runtime-epoch' ($epochs.Count -eq 2 -and $epochs[0] -ne $epochs[1])
} finally {
  if ($run) {
    foreach ($owned in (Owned-Hosts)) { Stop-Process -Id $owned.ProcessId -ErrorAction SilentlyContinue; Wait-Process -Id $owned.ProcessId -Timeout 5 -ErrorAction SilentlyContinue }
    $checks.Add(@{name='owned-host-processes-released';passed=((Owned-Hosts).Count -eq 0)})
    Save-Text (Join-Path $run 'result.json') ($checks | ConvertTo-Json -Depth 5)
    Write-Output ('Evidence: ' + $run)
  }
}
$failed = @($checks | Where-Object { -not $_.passed })
[pscustomobject]@{checks=$checks.Count;passed=($checks.Count-$failed.Count);failed=$failed.Count} | Format-Table -AutoSize
if ($failed.Count) { exit 1 }
