# Only dot-sourced by the explicit isolated VSCodeHostRestart probe mode.
function Test-RestartArgument([string]$commandLine, [string]$argument) {
  if (-not $commandLine -or -not $argument -or $argument.Contains('"')) { return $false }
  $escaped = [Regex]::Escape($argument)
  $token = if ($argument -match '\s') { '"' + $escaped + '"' } else { '(?:"' + $escaped + '"|' + $escaped + ')' }
  return [Regex]::IsMatch($commandLine, '(?:^|\s)' + $token + '(?=\s|$)', [Text.RegularExpressions.RegexOptions]::IgnoreCase)
}
function Test-OwnedRestartMcpProcess($process) {
  # These paths come from the outer runner's verified context, never requests.
  if (-not (Test-RestartArgument $process.CommandLine $probeCliPath) -or
      -not (Test-RestartArgument $process.CommandLine '--synthetic-profile') -or
      -not (Test-RestartArgument $process.CommandLine $pairingRunId)) { return $false }
  if ($candidateContext -and (-not (Test-RestartArgument $process.CommandLine '--synthetic-state-root') -or
      -not (Test-RestartArgument $process.CommandLine $candidateContext.stateRoot))) { return $false }
  return $true
}
function Invoke-ChainWithHostRestart([string]$configuration, [string]$chainScript) {
  $runner = [Diagnostics.Process]::new()
  $runner.StartInfo = [Diagnostics.ProcessStartInfo]::new()
  $runner.StartInfo.FileName = $NodeExe
  $runner.StartInfo.Arguments = '"' + (Join-Path $root $chainScript) + '"'
  $runner.StartInfo.WorkingDirectory = $root
  $runner.StartInfo.UseShellExecute = $false
  $runner.StartInfo.CreateNoWindow = $true
  $runner.StartInfo.RedirectStandardInput = $true
  $runner.StartInfo.RedirectStandardOutput = $true
  $runner.StartInfo.RedirectStandardError = $true
  try {
    if (-not $runner.Start()) { throw 'Isolated restart chain did not start' }
    $stdout = $runner.StandardOutput.ReadToEndAsync(); $stderr = $runner.StandardError.ReadToEndAsync()
    # Secrets use stdin, never a configuration file or command-line argument.
    $runner.StandardInput.WriteLine($configuration); $runner.StandardInput.Close(); $configuration = $null
    $handled = $false; $prepared = $false; $deadline = [DateTime]::UtcNow.AddSeconds(360)
    while (-not $runner.WaitForExit(50)) {
      if ([DateTime]::UtcNow -ge $deadline) { throw 'Isolated restart chain expired' }
      $requestPath = Join-Path $run 'host-restart-request.json'
      if (-not $handled -and (Test-Path -LiteralPath $requestPath)) {
        $request = Get-Content -LiteralPath $requestPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if (($request.PSObject.Properties.Name | Sort-Object) -join ',' -ne 'driverPid,editorPid,instanceId,operation' -or
            $request.instanceId -ne $instanceId -or $request.operation -notin @('prepare','restart') -or
            $request.editorPid -isnot [int] -or $request.editorPid -le 0 -or $request.driverPid -isnot [int] -or $request.driverPid -le 0) { throw 'Invalid owned restart request' }
        if ($request.operation -eq 'prepare') {
          if ($prepared) { continue }
          $editorProcess = @(Get-CimInstance Win32_Process -Filter "name='Code.exe'" | Where-Object {
            $_.ProcessId -eq $request.editorPid -and $_.ExecutablePath -eq $CodeExe -and $_.CommandLine -and $_.CommandLine.Contains($run)
          })
          Check 'same-window-owned-editor-running-before-host-kill' ($editorProcess.Count -eq 1)
          $mcpBefore = @(Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object {
            Test-OwnedRestartMcpProcess $_
          })
          Check 'same-window-single-mcp-child-before-host-kill' ($mcpBefore.Count -eq 1)
          $hostsBefore = @(Get-CimInstance Win32_Process -Filter "name='zotero.exe'" | Where-Object {
            $_.ExecutablePath -eq $ZoteroExe -and $_.CommandLine -and $_.CommandLine.Contains($profile)
          })
          Check 'same-window-exact-owned-host-running-before-kill' ($hostsBefore.Count -gt 0)
          $identityRequest = $request; $prepared = $true
          Save-Text (Join-Path $run 'host-restart-prepared.tmp') (@{instanceId=$instanceId;prepared=$true} | ConvertTo-Json -Compress)
          Move-Item -LiteralPath (Join-Path $run 'host-restart-prepared.tmp') -Destination (Join-Path $run 'host-restart-prepared.json')
          continue
        }
        if (-not $prepared -or $request.editorPid -ne $identityRequest.editorPid -or $request.driverPid -ne $identityRequest.driverPid) { throw 'Unprepared owned restart request' }
        $handled = $true
        # All CIM identity checks precede the in-flight read. Kill promptly once
        # the host confirms that read started, before its 1000ms read deadline.
        Stop-OwnedZotero
        foreach ($marker in @('probe-ready.json','probe-stopped.json','lifecycle-request.json','lifecycle-result.json')) {
          Remove-Item -LiteralPath (Join-Path $profile $marker) -ErrorAction SilentlyContinue
        }
        $portDeadline = [DateTime]::UtcNow.AddSeconds(5)
        do {
          $listeners = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -eq $Port -or ($ConnectorPort -ne 0 -and $_.LocalPort -eq $ConnectorPort) })
          if ($listeners.Count) { Start-Sleep -Milliseconds 100 }
        } while ($listeners.Count -and [DateTime]::UtcNow -lt $portDeadline)
        Check 'same-window-host-listeners-released-before-restart' ($listeners.Count -eq 0)
        $script:child = Start-Process -FilePath $ZoteroExe -ArgumentList @('-no-remote','-ZoteroDebugText','-profile',('"' + $profile + '"')) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $run 'stdout-hostrestart.log') -RedirectStandardError (Join-Path $run 'stderr-hostrestart.log')
        $readyPath = Join-Path $profile 'probe-ready.json'; $readyDeadline = [DateTime]::UtcNow.AddSeconds(35)
        while (-not (Test-Path -LiteralPath $readyPath) -and [DateTime]::UtcNow -lt $readyDeadline) { Start-Sleep -Milliseconds 100 }
        Check 'same-window-restarted-host-ready' ((Test-Path -LiteralPath $readyPath) -and (Get-Content -LiteralPath $readyPath -Raw -Encoding UTF8 | ConvertFrom-Json).ready)
        $mcpAfter = @(Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object {
          $_.ProcessId -eq $mcpBefore[0].ProcessId -and $_.CreationDate -eq $mcpBefore[0].CreationDate -and (Test-OwnedRestartMcpProcess $_)
        })
        Check 'same-window-original-mcp-child-still-running' ($mcpAfter.Count -eq 1)
        $editorAfter = @(Get-CimInstance Win32_Process -Filter "name='Code.exe'" | Where-Object {
          $_.ProcessId -eq $editorProcess[0].ProcessId -and $_.CreationDate -eq $editorProcess[0].CreationDate -and $_.ExecutablePath -eq $CodeExe
        })
        Check 'same-window-original-editor-still-running' ($editorAfter.Count -eq 1)
        Save-Text (Join-Path $run 'host-restart-processes.json') (@{instanceId=$instanceId;editorPid=$request.editorPid;driverPid=$request.driverPid;
          hostBeforePids=@($hostsBefore | ForEach-Object ProcessId);mcpBeforePid=$mcpBefore[0].ProcessId;mcpAfterPid=$mcpAfter[0].ProcessId;
          originalEditorPreserved=$true;originalMcpPreserved=$true;cliPath=$probeCliPath;
          syntheticStateRoot=$(if ($candidateContext) { $candidateContext.stateRoot } else { $null })} | ConvertTo-Json)
        Save-Text (Join-Path $run 'host-restart-response.tmp') (@{instanceId=$instanceId;passed=$true} | ConvertTo-Json -Compress)
        Move-Item -LiteralPath (Join-Path $run 'host-restart-response.tmp') -Destination (Join-Path $run 'host-restart-response.json')
      }
    }
    $runner.WaitForExit(); $outText = $stdout.GetAwaiter().GetResult(); $errText = $stderr.GetAwaiter().GetResult()
    Check 'same-window-restart-chain-output-no-bootstrap-secret' (-not $outText.Contains($token) -and -not $errText.Contains($token))
    Save-Text (Join-Path $run 'restart-chain-stdout.log') $outText; Save-Text (Join-Path $run 'restart-chain-stderr.log') $errText
    Check 'same-window-restart-request-was-handled' $handled
    return $runner.ExitCode
  } finally {
    if ($runner.Id -and -not $runner.HasExited) { $runner.Kill(); $runner.WaitForExit() }
    $runner.Dispose()
  }
}
