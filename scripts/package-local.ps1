param([Parameter(Mandatory=$true)][string]$NodeExe,[switch]$IncludeZip)
$ErrorActionPreference='Stop'
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Management\Microsoft.PowerShell.Management.psd1" -ErrorAction Stop
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1" -ErrorAction Stop
$root=Split-Path -Parent $PSScriptRoot
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.IO.Compression

function Get-LocalOutputDirectory($relativePath, [switch]$Create) {
  $directory = Get-Item -LiteralPath $root -Force
  if ($directory -isnot [IO.DirectoryInfo] -or ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw "Unsafe repository root: $root"
  }
  foreach ($name in $relativePath.Split('/')) {
    $path = Join-Path $directory.FullName $name
    $directory = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    if ($null -eq $directory) {
      if (!$Create) { return }
      $directory = [IO.Directory]::CreateDirectory($path)
    }
    if ($directory -isnot [IO.DirectoryInfo] -or ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw "Unsafe output directory: $path"
    }
  }
  return $directory
}

function Remove-LocalDelivery([IO.DirectoryInfo]$directory) {
  $directory.Refresh()
  if (!($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    foreach ($entry in $directory.GetFileSystemInfos()) {
      if ($entry -is [IO.DirectoryInfo]) { Remove-LocalDelivery $entry }
      else { [IO.File]::Delete($entry.FullName) }
    }
  }
  # Remove nested junctions as entries. Only ordinary directories are enumerated.
  [IO.Directory]::Delete($directory.FullName)
}

function Remove-OldLocalOutputs($relativePath, $pattern, $keep, [switch]$Directories) {
  $directory = Get-LocalOutputDirectory $relativePath
  if (!$directory) { return }
  foreach ($entry in $directory.GetFileSystemInfos()) {
    if ($entry.Name -cnotmatch $pattern -or $entry.Name -eq $keep) { continue }
    try {
      $entry.Refresh()
      if (!$entry.Exists -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
      if (($entry -is [IO.DirectoryInfo]) -ne $Directories.IsPresent) { continue }
      $target = (Resolve-Path -LiteralPath $entry.FullName).ProviderPath
      if ((Split-Path -Parent $target) -ne $directory.FullName) { throw "Unsafe cleanup target: $target" }
      if ($Directories) { Remove-LocalDelivery ([IO.DirectoryInfo]::new($target)) }
      else { [IO.File]::Delete($target) }
    } catch {
      [Console]::Error.WriteLine("Could not remove old output $($entry.FullName): $_")
    }
  }
}

function Write-VerifiedZip($source, $target) {
  $sourcePath = [IO.Path]::GetFullPath($source).TrimEnd('\') + '\'
  $expected = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
  $archive = [IO.Compression.ZipFile]::Open($target, [IO.Compression.ZipArchiveMode]::Create)
  try {
    foreach ($file in Get-ChildItem -LiteralPath $sourcePath -File -Recurse) {
      $name = $file.FullName.Substring($sourcePath.Length).Replace('\', '/')
      if ($name.Contains('..')) { throw "Invalid ZIP entry: $name" }
      $expected.Add($name, (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash)
      [IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
        $archive, $file.FullName, $name, [IO.Compression.CompressionLevel]::Optimal) | Out-Null
    }
  } finally { $archive.Dispose() }
  $archive = [IO.Compression.ZipFile]::OpenRead($target)
  try {
    foreach ($entry in $archive.Entries) {
      $name = $entry.FullName
      if (!$expected.ContainsKey($name)) { throw "Unexpected ZIP entry: $name" }
      $stream = $entry.Open()
      try { $actual = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash }
      finally { $stream.Dispose() }
      if ($actual -ne $expected[$name]) { throw "ZIP entry hash mismatch: $name" }
      $null = $expected.Remove($name)
    }
    if ($expected.Count -ne 0) { throw 'Missing ZIP entries' }
  } finally { $archive.Dispose() }
}

# Resolve parent junctions so the verifier and mutex use the physical checkout path.
$null = Get-LocalOutputDirectory '.'
$root = & $NodeExe -p "require('node:fs').realpathSync.native(process.argv[1])" $root
if ($LASTEXITCODE -ne 0 -or !$root) { throw 'Could not resolve repository root' }
$scripts = Join-Path $root 'scripts'

# Serialize packaging and pruning for this checkout, including across Windows sessions.
$rootHash = [BitConverter]::ToString(([Security.Cryptography.SHA256]::Create()).ComputeHash(
  [Text.Encoding]::UTF8.GetBytes($root.ToUpperInvariant())))
$mutex = [Threading.Mutex]::new($false, "Global\ZoteroMcpLocalExport-$rootHash")
$stage = $null
try {
  try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
  if (!$locked) { throw 'Another local export is running' }
  $exportDirectory = (Get-LocalOutputDirectory '.scaffold/build' -Create).FullName
  $scaffold = Split-Path -Parent $exportDirectory
  $exportId = [Guid]::NewGuid().ToString('N')
  $stagePath = Join-Path $scaffold "local-export-$exportId"
  if (Test-Path -LiteralPath $stagePath) { throw 'Local staging directory already exists' }
  $stage = [IO.Directory]::CreateDirectory($stagePath)
  $delivery = Join-Path $stage.FullName 'delivery'
  $result = (& $NodeExe (Join-Path $scripts 'package-local.mjs') $stage.FullName) | ConvertFrom-Json
  if ($LASTEXITCODE -ne 0 -or $result.destination -ne $delivery) { throw 'Local package failed' }
  & $NodeExe (Join-Path $scripts 'verify-local.mjs') $delivery $result.manifestSha256 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Local package verification failed' }

  $xpiName = 'zotero-mcp-server_' + (Get-Date -Format 'MMddHHmm') + '.xpi'
  $stagedXpi = Join-Path $stage.FullName 'addon.tmp'
  Write-VerifiedZip (Join-Path $delivery 'addon') $stagedXpi
  $xpiSha256 = (Get-FileHash -LiteralPath $stagedXpi -Algorithm SHA256).Hash.ToLowerInvariant()
  $zipPath = $null
  $zipSha256 = $null
  $manifestSha256 = $null
  if ($IncludeZip) {
    $stagedZip = Join-Path $stage.FullName 'offline.tmp'
    Write-VerifiedZip $delivery $stagedZip
    $zipPath = Join-Path $scaffold "zotero-mcp-local-$exportId.zip"
    $zipSha256 = (Get-FileHash -LiteralPath $stagedZip -Algorithm SHA256).Hash.ToLowerInvariant()
    $manifestSha256 = $result.manifestSha256
  }
  $exportXpi = Join-Path $exportDirectory $xpiName
  $previousXpi = Get-Item -LiteralPath $exportXpi -Force -ErrorAction SilentlyContinue
  if ($previousXpi -and ($previousXpi.PSIsContainer -or $previousXpi.LinkType -or
    ($previousXpi.Attributes -band [IO.FileAttributes]::ReparsePoint))) { throw 'Unsafe XPI destination' }
  $report = @{
    destination = $exportDirectory
    xpiPath = $exportXpi
    zipPath = $zipPath
    manifestSha256 = $manifestSha256
    xpiSha256 = $xpiSha256
    zipSha256 = $zipSha256
  } | ConvertTo-Json -Compress
  $zipPublished = $false
  try {
    if ($zipPath) {
      [IO.File]::Move($stagedZip, $zipPath)
      $zipPublished = $true
    }
    # Publish the verified XPI atomically, including same-minute replacements.
    if ($previousXpi) { [IO.File]::Replace($stagedXpi, $exportXpi, [NullString]::Value) }
    else { [IO.File]::Move($stagedXpi, $exportXpi) }
  } catch {
    if ($zipPublished) {
      try { [IO.File]::Delete($zipPath) }
      catch { [Console]::Error.WriteLine("Offline ZIP rollback failed: $_") }
    }
    throw
  }

  # Pruning is post-export housekeeping. An inaccessible old entry does not invalidate the new delivery.
  try { Remove-OldLocalOutputs '.scaffold/build' '^zotero-mcp-server_[0-9]{8}\.xpi$' $xpiName }
  catch { [Console]::Error.WriteLine("XPI cleanup failed: $_") }
  if ($zipPath) {
    try { Remove-OldLocalOutputs '.scaffold' '^zotero-mcp-local-[0-9a-f]{32}\.zip$' (Split-Path -Leaf $zipPath) }
    catch { [Console]::Error.WriteLine("ZIP cleanup failed: $_") }
  }
  try { Remove-OldLocalOutputs '.artifacts' '^local-delivery-' -Directories }
  catch { [Console]::Error.WriteLine("Delivery cleanup failed: $_") }
  $report
} finally {
  if ($stage) {
    try {
      $stageParent = Get-LocalOutputDirectory '.scaffold'
      if ($stageParent -and $stage.Parent.FullName -eq $stageParent.FullName) { Remove-LocalDelivery $stage }
    } catch { [Console]::Error.WriteLine("Staging cleanup failed: $_") }
  }
  if ($locked) { $mutex.ReleaseMutex() }
  $mutex.Dispose()
}
