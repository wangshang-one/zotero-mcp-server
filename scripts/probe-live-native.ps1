param([Parameter(Mandatory=$true)][string]$NodeExe,[Parameter(Mandatory=$true)][string]$Delivery,[Parameter(Mandatory=$true)][string]$TrackerXpi,[int]$Port=24159,[ValidateSet('en-US','zh-CN')][string]$UILocale='en-US',[string]$McpXpi)
$ErrorActionPreference='Stop';$root=Split-Path -Parent $PSScriptRoot;$run=Join-Path $root ('.artifacts\live-native-'+[guid]::NewGuid().ToString('N'));$profile=Join-Path $run 'profile';$zotero='C:\Program Files\Zotero\zotero.exe';$checks=[Collections.Generic.List[object]]::new();$utf8=[Text.UTF8Encoding]::new($false)
# Accept dated exports and existing frozen deliveries; never pick an arbitrary XPI.
$candidates=if($McpXpi){Get-Item -LiteralPath $McpXpi}else{Get-ChildItem -LiteralPath $Delivery -File}
$deliveryXpis=@($candidates | Where-Object{!$_.PSIsContainer -and !($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -and ($_.Name -match '^zotero-mcp-server_\d{8}\.xpi$' -or $_.Name -match '^zotero_mcp_server_\d{12}\.xpi$' -or $_.Name -eq 'zotero-mcp-server-local.xpi')})
if($deliveryXpis.Count -ne 1){throw 'Delivery must contain exactly one MCP XPI'}
function Save($path,$body){[IO.File]::WriteAllText($path,$body,$utf8)}
function Check($name,$passed){$checks.Add(@{name=$name;passed=[bool]$passed});if(-not $passed){throw "Check failed: $name"}}
function Owned { @(Get-CimInstance Win32_Process -Filter "name='zotero.exe'"|Where-Object{$_.ExecutablePath -eq $zotero -and $_.CommandLine -and $_.CommandLine.Contains($profile)}) }
foreach($directory in @($run,$profile,(Join-Path $profile 'extensions'),(Join-Path $run 'data'),(Join-Path $run 'driver'))){[IO.Directory]::CreateDirectory($directory)|Out-Null}
# The generated client directory may inherit a shared checkout ACL.
$stateRoot=Join-Path $run 'client-state'
[IO.Directory]::CreateDirectory($stateRoot)|Out-Null
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$icacls=Join-Path $env:SystemRoot 'System32\icacls.exe'
& $icacls $stateRoot /inheritance:r /grant:r ('*'+$sid+':(OI)(CI)F') '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F'|Out-Null
if($LASTEXITCODE -ne 0){throw 'Could not restrict generated client state ACL'}
$context=@{schemaVersion=1;generatedOnly=$true;run=$run;runID=[guid]::NewGuid().ToString();delivery=$Delivery;trackerXpi=$TrackerXpi;port=$Port;locale=$UILocale;session=1}
$context.deliveryManifestSha256=(Get-FileHash -LiteralPath (Join-Path $Delivery 'local-manifest.json') -Algorithm SHA256).Hash.ToLowerInvariant();$context.trackerXpiSha256=(Get-FileHash -LiteralPath $TrackerXpi -Algorithm SHA256).Hash.ToLowerInvariant();$context.driverSha256=(Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'live-native-driver.js') -Algorithm SHA256).Hash.ToLowerInvariant()
Save (Join-Path $run 'context.json') ($context|ConvertTo-Json)
Copy-Item -LiteralPath $deliveryXpis[0].FullName -Destination (Join-Path $profile 'extensions\zotero-mcp-server@wangshang-one.xpi')
Copy-Item -LiteralPath $TrackerXpi -Destination (Join-Path $profile 'extensions\zotero-citation-tracker@wangshang-one.xpi')
Save (Join-Path $run 'driver\manifest.json') (@{manifest_version=2;name='Generated local delivery acceptance';version='0.0.0';applications=@{zotero=@{id='live-delivery-driver@mcp.invalid';update_url='https://example.invalid/generated-test/updates.json';strict_min_version='10.0.7';strict_max_version='10.0.*'}}}|ConvertTo-Json -Depth 5)
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'live-native-driver.js') -Destination (Join-Path $run 'driver\bootstrap.js');Save (Join-Path $profile 'extensions\live-delivery-driver@mcp.invalid') (Join-Path $run 'driver')
$prefs=[ordered]@{'extensions.zotero.useDataDir'=$true;'extensions.zotero.dataDir'=(Join-Path $run 'data');'extensions.zotero.httpServer.enabled'=$false;'extensions.zotero.httpServer.localAPI.enabled'=$false;'extensions.zotero.sync.autoSync'=$false;'extensions.zotero.automaticScraperUpdates'=$false;'extensions.zotero.firstRun2'=$false;'extensions.zotero.firstRunGuidance'=$false;'extensions.zoteroWinWordIntegration.skipInstallation'=$true;'extensions.zoteroOpenOfficeIntegration.skipInstallation'=$true;'extensions.autoDisableScopes'=0;'extensions.enabledScopes'=15;'extensions.startupScanScopes'=15;'extensions.update.enabled'=$false;'app.update.enabled'=$false;'browser.shell.checkDefaultBrowser'=$false;'intl.locale.requested'=$UILocale;'browser.theme.toolbar-theme'=1;'extensions.zotero-mcp-server-wangshang-one.port'=$Port;'extensions.zotero.citationtracker.checkMode'='manual'}
Save (Join-Path $profile 'user.js') (($prefs.GetEnumerator()|ForEach-Object{'user_pref('+(ConvertTo-Json $_.Key -Compress)+', '+(ConvertTo-Json $_.Value -Compress)+');'}) -join "`n")
try{for($session=1;$session -le 2;$session++){$context.session=$session;Save (Join-Path $profile 'live-test.json') ($context|ConvertTo-Json)
  $child=Start-Process -FilePath $zotero -ArgumentList @('-no-remote','-ZoteroDebugText','-profile',('"'+$profile+'"')) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $run "stdout-$session.log") -RedirectStandardError (Join-Path $run "stderr-$session.log")
  $ready=Join-Path $profile "live-ready-$session.json";$deadline=[DateTime]::UtcNow.AddSeconds(100)
  while(-not(Test-Path -LiteralPath $ready) -and -not(Test-Path -LiteralPath (Join-Path $profile 'live-driver-result.json')) -and [DateTime]::UtcNow -lt $deadline){Start-Sleep -Milliseconds 200}
  Check "real-product-ready-$session" (Test-Path -LiteralPath $ready)
  & $NodeExe (Join-Path $PSScriptRoot 'probe-live-client.mjs') $run $session;Check "packaged-client-pass-$session" ($LASTEXITCODE -eq 0)
  Check "native-driver-pass-$session" ((Get-Content -LiteralPath (Join-Path $profile "live-driver-result-$session.json") -Raw -Encoding UTF8|ConvertFrom-Json).passed)
  $exited=$child.WaitForExit(20000);$deadline=[DateTime]::UtcNow.AddSeconds(10);while(@(Owned).Count -gt 0 -and [DateTime]::UtcNow -lt $deadline){Start-Sleep -Milliseconds 100};Check "host-exit-$session" ($exited -and @(Owned).Count -eq 0)
}}finally{foreach($owned in(Owned)){Stop-Process -Id $owned.ProcessId -ErrorAction SilentlyContinue;Wait-Process -Id $owned.ProcessId -Timeout 10 -ErrorAction SilentlyContinue}
  # Clean only exact credentials recorded by this generated run, even on failure.
  $stateRoot=Join-Path $run 'client-state';if(Test-Path -LiteralPath $stateRoot){foreach($entry in Get-ChildItem -LiteralPath $stateRoot -Directory){if($entry.Name -match '^client-([a-f0-9]{32})$' -and (Test-Path -LiteralPath (Join-Path $entry.FullName 'profile.json'))){& $NodeExe (Join-Path $Delivery 'bridge\dist\src\live-cli.js') forget --profile $Matches[1] --state-root $stateRoot|Out-Null}}}
  $checks.Add(@{name='owned-host-processes-released';passed=(@(Owned).Count -eq 0)});Save (Join-Path $run 'probe-result.json') (@{run=$run;locale=$UILocale;checks=$checks;passed=($checks.Count -ge 9 -and @($checks|Where-Object{-not $_.passed}).Count -eq 0)}|ConvertTo-Json -Depth 6);Write-Output $run
}
