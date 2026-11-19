# Explicit developer/package build, never invoked by the runtime credential adapter.
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\build-environment.ps1"
$projectRoot = Split-Path -Parent $PSScriptRoot
$compilerRoot = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319'
$compiler = Join-Path $compilerRoot 'csc.exe'
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) { throw 'Windows .NET Framework 4.x C# compiler is required; no download fallback.' }
$source = Join-Path $projectRoot 'native\windows-credential-helper.cs'
$output = Join-Path $projectRoot 'dist\native'
[IO.Directory]::CreateDirectory($output) | Out-Null
$stage = Join-Path $output ('.build-' + [Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($stage) | Out-Null
$executable = Join-Path $stage 'credential-helper-v1.exe'
& $compiler /nologo /noconfig /nostdlib+ /target:exe /platform:anycpu /optimize+ /warn:4 /warnaserror+ /langversion:5 `
  (('/reference:' + (Join-Path $compilerRoot 'mscorlib.dll'))) (('/reference:' + (Join-Path $compilerRoot 'System.dll'))) `
  ('/out:' + $executable) $source
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $executable -PathType Leaf)) { throw 'Credential helper compilation failed.' }
$manifest = [ordered]@{
  version = 1; protocol = 'ZMC1'; executable = 'credential-helper-v1.exe'
  sha256 = (Get-FileHash -LiteralPath $executable -Algorithm SHA256).Hash.ToLowerInvariant()
  sourceSha256 = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant()
  runtime = 'net-framework-4'; platform = 'anycpu'
}
$manifestPath = Join-Path $stage 'credential-helper-v1.json'
[IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding($false)))
# A concurrent runtime sees either matching files or a closed failure; no compile fallback.
[IO.File]::Copy($executable, (Join-Path $output $manifest.executable), $true)
[IO.File]::Copy($manifestPath, (Join-Path $output 'credential-helper-v1.json'), $true)
Write-Output ('Built dist/native/credential-helper-v1.exe; ZMC1; SHA256=' + $manifest.sha256)
