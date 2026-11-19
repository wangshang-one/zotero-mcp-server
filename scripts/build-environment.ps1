# Build-only prerequisites. Never changes persistent environment or starts Zotero.
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSEdition -ne 'Desktop' -or $PSVersionTable.PSVersion.Major -ne 5) {
  throw 'Windows PowerShell 5.1 is required for the native build.'
}
# Import by trusted host-relative path, independent of inherited PSModulePath.
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Management\Microsoft.PowerShell.Management.psd1" -ErrorAction Stop
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1" -ErrorAction Stop
Get-Command Get-FileHash -ErrorAction Stop | Out-Null
