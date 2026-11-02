param([Parameter(Mandatory=$true)][string]$NodeExe)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$result=(& $NodeExe (Join-Path $PSScriptRoot 'package-local.mjs'))|ConvertFrom-Json
if($LASTEXITCODE -ne 0 -or -not $result.destination){throw 'Local package failed'}
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.IO.Compression
function Zip-Forward($source,$target){
  $sourcePath=[IO.Path]::GetFullPath($source).TrimEnd('\')+'\'
  $archive=[IO.Compression.ZipFile]::Open($target,[IO.Compression.ZipArchiveMode]::Create)
  try{foreach($file in Get-ChildItem -LiteralPath $sourcePath -File -Recurse){$name=$file.FullName.Substring($sourcePath.Length).Replace('\','/');[IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive,$file.FullName,$name,[IO.Compression.CompressionLevel]::Optimal)|Out-Null}}finally{$archive.Dispose()}
  $archive=[IO.Compression.ZipFile]::OpenRead($target)
  try{if(@($archive.Entries|Where-Object{$_.FullName.Contains('\') -or $_.FullName.Contains('..')}).Count){throw 'Invalid ZIP paths'}}finally{$archive.Dispose()}
}
$xpi=Join-Path $result.destination 'zotero-mcp-server-local.xpi'
Zip-Forward (Join-Path $result.destination 'addon') $xpi
$archive=Join-Path $result.destination 'zotero-mcp-local.zip'
$bundle=Join-Path $result.destination 'bundle';[IO.Directory]::CreateDirectory($bundle)|Out-Null
# Explicit delivery inputs only; never package the evidence/state parent.
Copy-Item -LiteralPath (Join-Path $result.destination 'bridge') -Destination $bundle -Recurse
Copy-Item -LiteralPath (Join-Path $result.destination 'addon') -Destination $bundle -Recurse
Copy-Item -LiteralPath (Join-Path $result.destination 'audit') -Destination $bundle -Recurse
Copy-Item -LiteralPath (Join-Path $result.destination 'licenses') -Destination $bundle -Recurse
foreach($name in @('LOCAL-INSTALL.md','LICENSE','NOTICE','THIRD_PARTY_NOTICES.md','local-manifest.json','manifest.sha256','zotero-mcp-server-local.xpi')){Copy-Item -LiteralPath (Join-Path $result.destination $name) -Destination $bundle}
Zip-Forward $bundle $archive
@{destination=$result.destination;manifestSha256=$result.manifestSha256;xpiSha256=(Get-FileHash -LiteralPath $xpi -Algorithm SHA256).Hash.ToLowerInvariant();zipSha256=(Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant();files=$result.files;totalBytes=$result.totalBytes}|ConvertTo-Json -Compress
