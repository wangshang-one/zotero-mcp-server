$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'vscode-restart-functions.ps1')
$pairingRunId = 'a' * 32
$sourceCli = 'D:\Synthetic Test\dist\src\cli.js'
$candidateCli = 'D:\Synthetic Test\package-111\payload\bridge\dist\src\cli.js'
$stateRoot = 'D:\Synthetic Test\state-222'
$probeCliPath = $candidateCli
$candidateContext = @{stateRoot=$stateRoot}
$count = 0
function Assert-Match([string]$commandLine, [bool]$expected) {
  if ((Test-OwnedRestartMcpProcess ([pscustomobject]@{CommandLine=$commandLine})) -ne $expected) { throw 'Owned restart process matching failed' }
  $script:count++
}
$command = 'node.exe "' + $candidateCli + '" serve --synthetic-profile ' + $pairingRunId + ' --synthetic-state-root "' + $stateRoot + '"'
Assert-Match $command $true
Assert-Match ($command.ToUpperInvariant()) $true
Assert-Match ($command.Replace($candidateCli, $sourceCli)) $false
Assert-Match ($command.Replace($candidateCli, $candidateCli + '.other')) $false
Assert-Match ($command.Replace($pairingRunId, 'b' * 32)) $false
Assert-Match ($command.Replace($pairingRunId, $pairingRunId + '0')) $false
Assert-Match ($command.Replace($stateRoot, $stateRoot + '-other')) $false
Assert-Match ($command.Replace($stateRoot, 'D:\Other Test\state-222')) $false
Assert-Match ($command.Replace(' --synthetic-state-root "' + $stateRoot + '"', '')) $false
Assert-Match ($command.Replace('"' + $stateRoot + '"', $stateRoot)) $false
Assert-Match '' $false
$candidateContext = $null; $probeCliPath = $sourceCli
Assert-Match ('node.exe "' + $sourceCli + '" serve --synthetic-profile ' + $pairingRunId) $true
Assert-Match $command $false
[pscustomobject]@{checks=$count;passed=$count;syntheticOnly=$true} | ConvertTo-Json -Compress
