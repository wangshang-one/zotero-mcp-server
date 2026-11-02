param([string]$ZoteroExe='C:\Program Files\Zotero\zotero.exe',[string]$NodeExe='node',[string]$TrackerRoot='D:\GitHub\zotero-citation-tracker',[int]$Port=24139,[ValidateSet('en-US','zh-CN')][string]$UILocale='en-US')
$ErrorActionPreference='Stop'
$run=$null
$checks=[Collections.Generic.List[object]]::new()
$utf8=[Text.UTF8Encoding]::new($false)
function Save-Text($path,$body){[IO.File]::WriteAllText($path,$body,$utf8)}
function Check($name,$passed){$checks.Add(@{name=$name;passed=[bool]$passed});if(-not $passed){throw "Check failed: $name"}}
function Owned-Hosts { @(Get-CimInstance Win32_Process -Filter "name='zotero.exe'" | Where-Object {$_.ExecutablePath -eq $ZoteroExe -and $_.CommandLine -and $_.CommandLine.Contains($profile)}) }
try{
  $context=(& $NodeExe (Join-Path $PSScriptRoot 'prepare-tracker-read-native.mjs') --tracker-root $TrackerRoot)|ConvertFrom-Json
  if($LASTEXITCODE -ne 0 -or $context.syntheticOnly -ne $true -or $context.readV4 -ne $true){throw 'Invalid preparation'}
  $run=$context.run;$profile=Join-Path $run 'profile';$data=Join-Path $run 'data';$extensions=Join-Path $profile 'extensions'
  foreach($directory in @($profile,$data,$extensions)){[IO.Directory]::CreateDirectory($directory)|Out-Null}
  foreach($kind in @('source','center','driver')){Save-Text (Join-Path $extensions $context.($kind+'ID')) $context.folders.$kind}
  $prefs=[ordered]@{'extensions.zotero.useDataDir'=$true;'extensions.zotero.dataDir'=$data;'extensions.zotero.httpServer.enabled'=$false;'extensions.zotero.httpServer.localAPI.enabled'=$false;'extensions.zotero.sync.autoSync'=$false;'extensions.zotero.automaticScraperUpdates'=$false;'extensions.zotero.firstRun2'=$false;'extensions.zotero.firstRunGuidance'=$false;'extensions.zoteroWinWordIntegration.skipInstallation'=$true;'extensions.zoteroOpenOfficeIntegration.skipInstallation'=$true;'extensions.autoDisableScopes'=0;'extensions.enabledScopes'=15;'extensions.startupScanScopes'=15;'extensions.update.enabled'=$false;'app.update.enabled'=$false;'browser.shell.checkDefaultBrowser'=$false;'intl.locale.requested'=$UILocale;'browser.theme.toolbar-theme'=1}
  $lines=foreach($entry in $prefs.GetEnumerator()){'user_pref('+(ConvertTo-Json -InputObject $entry.Key -Compress)+', '+(ConvertTo-Json -InputObject $entry.Value -Compress)+');'}
  Save-Text (Join-Path $profile 'user.js') ($lines -join "`n")
  $context|Add-Member -NotePropertyName port -NotePropertyValue $Port
  Save-Text (Join-Path $profile 'tracker-read-native.json') ($context|ConvertTo-Json -Depth 8)
  $child=Start-Process -FilePath $ZoteroExe -ArgumentList @('-no-remote','-ZoteroDebugText','-profile',('"'+$profile+'"')) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $run 'stdout.log') -RedirectStandardError (Join-Path $run 'stderr.log')
  $ready=Join-Path $profile 'read-ready.json';$result=Join-Path $profile 'read-host-result.json';$deadline=[DateTime]::UtcNow.AddSeconds(60)
  while(-not (Test-Path -LiteralPath $ready) -and -not (Test-Path -LiteralPath $result) -and [DateTime]::UtcNow -lt $deadline){Start-Sleep -Milliseconds 200}
  Check 'native-generated-host-ready' (Test-Path -LiteralPath $ready)
  & $NodeExe (Join-Path (Split-Path -Parent $PSScriptRoot) 'dist/tests/probe-tracker-read-native.js') $run
  Check 'native-client-acceptance' ($LASTEXITCODE -eq 0)
  $deadline=[DateTime]::UtcNow.AddSeconds(15)
  while(-not (Test-Path -LiteralPath $result) -and [DateTime]::UtcNow -lt $deadline){Start-Sleep -Milliseconds 100}
  Check 'native-host-acceptance' ((Get-Content -LiteralPath $result -Raw -Encoding UTF8|ConvertFrom-Json).passed)
  $exited=$child.WaitForExit(15000);$deadline=[DateTime]::UtcNow.AddSeconds(10)
  while(@(Owned-Hosts).Count -gt 0 -and [DateTime]::UtcNow -lt $deadline){Start-Sleep -Milliseconds 100}
  Check 'normal-owned-host-exit' ($exited -and @(Owned-Hosts).Count -eq 0)
  $bootstrapErrors=@(Select-String -LiteralPath (Join-Path $run 'stdout.log') -Pattern "Error running bootstrap method.*(zotero-citation-tracker@wangshang-one|zotero-mcp-server@wangshang-one)")
  Check 'owned-addons-no-bootstrap-errors' ($bootstrapErrors.Count -eq 0)
}finally{
  if($run){foreach($owned in (Owned-Hosts)){Stop-Process -Id $owned.ProcessId -ErrorAction SilentlyContinue;Wait-Process -Id $owned.ProcessId -Timeout 5 -ErrorAction SilentlyContinue}
    $checks.Add(@{name='owned-host-processes-released';passed=(@(Owned-Hosts).Count -eq 0)})
    Save-Text (Join-Path $run 'probe-result.json') (@{run=$run;locale=$UILocale;checks=$checks;passed=($checks.Count -ge 6 -and @($checks|Where-Object{-not $_.passed}).Count -eq 0)}|ConvertTo-Json -Depth 6)
    Write-Output $run
  }
}
