# Apps de la Microsoft Store y preinstaladas, con la ruta de su logo. Las del sistema no aparecen.
param([switch]$AllUsers)
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Import-Module Appx
$protect = @('Microsoft.WindowsStore', 'Microsoft.StorePurchaseApp', 'Microsoft.DesktopAppInstaller', 'Microsoft.SecHealthUI',
  'Microsoft.Windows.ShellExperienceHost', 'Microsoft.Windows.StartMenuExperienceHost', 'Microsoft.AAD.BrokerPlugin',
  'Microsoft.AccountsControl', 'Microsoft.Windows.CloudExperienceHost', 'Microsoft.LockApp', 'Microsoft.UI.Xaml',
  'Microsoft.VCLibs', 'Microsoft.NET.Native', 'Microsoft.WindowsAppRuntime', 'Microsoft.Services.Store.Engagement',
  'MicrosoftWindows.Client', 'Microsoft.Windows.Search', 'Microsoft.WindowsTerminal')
$pk = if ($AllUsers) { @(Get-AppxPackage -AllUsers) } else { @(Get-AppxPackage) }
$seen = @{}
$out = foreach ($p in $pk) {
  if ($p.IsFramework -or $p.IsResourcePackage -or $p.NonRemovable -or [string]$p.SignatureKind -eq 'System') { continue }
  $skip = $false
  foreach ($x in $protect) { if ($p.Name -like "$x*") { $skip = $true; break } }
  if ($skip -or $seen.ContainsKey($p.PackageFullName)) { continue }
  $seen[$p.PackageFullName] = 1
  $dn = $null; $file = $null
  $m = Get-AppxPackageManifest -Package $p
  if ($m) {
    $dn = [string]$m.Package.Properties.DisplayName
    $cands = @()
    foreach ($app in @($m.Package.Applications.Application)) { $ve = $app.VisualElements; if ($ve -and $ve.Square44x44Logo) { $cands += [string]$ve.Square44x44Logo; break } }
    if ($m.Package.Properties.Logo) { $cands += [string]$m.Package.Properties.Logo }
    foreach ($lp in $cands) {
      if (-not $lp -or -not $p.InstallLocation) { continue }
      $full = Join-Path $p.InstallLocation $lp
      if (Test-Path -LiteralPath $full -PathType Leaf) { $file = $full; break }
      $dir = Split-Path -Parent $full
      $base = [IO.Path]::GetFileNameWithoutExtension($full)
      if (-not (Test-Path -LiteralPath $dir)) { continue }
      $f = Get-ChildItem -LiteralPath $dir -Filter "$base*.png" -File -Recurse -Depth 2 | Where-Object { $_.Name -notmatch '(?i)contrast-' } |
        Sort-Object @{ Expression = { $n = $_.Name
          if ($n -match 'targetsize-32_altform-unplated') { 0 } elseif ($n -match 'targetsize-48_altform-unplated') { 1 }
          elseif ($n -match 'targetsize-(24|32)\b') { 2 } elseif ($n -match 'scale-100') { 3 } elseif ($n -match 'targetsize-48') { 4 }
          elseif ($n -match 'scale-(125|150|200)') { 5 } else { 6 } } } | Select-Object -First 1
      if ($f) { $file = $f.FullName; break }
    }
  }
  if (-not $dn -or $dn -like 'ms-resource*') { $dn = (($p.Name -replace '^[^.]+\.', '') -creplace '([a-z])([A-Z])', '$1 $2') }
  [ordered]@{ name = $p.Name; fullName = $p.PackageFullName; display = $dn; version = [string]$p.Version
    publisher = ([string]$p.Publisher -replace '^CN="?([^,"]+).*$', '$1'); logo = $file }
}
ConvertTo-Json -InputObject @($out) -Depth 3 -Compress
