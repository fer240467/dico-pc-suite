# Programas instalados (como "Aplicaciones instaladas" de Windows), con la ruta de un archivo del que sacar el icono.
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Clean-Name([string]$s) {
  if (-not $s) { return '' }
  $s = $s -replace '\(.*?\)', ' ' -replace '\[.*?\]', ' '
  $s = $s -replace '(?i)\b(x64|x86|amd64|arm64|64-bit|32-bit|64 bit|32 bit|64bit|32bit)\b', ' '
  $s = $s -replace '(?i)\bv?\d+(\.\d+)+\S*', ' '
  return ($s -replace '\s+', ' ').Trim(" -_.,:".ToCharArray())
}
function Exe-From([string]$s) {
  if (-not $s) { return $null }
  $s = $s.Trim()
  if ($s -match '^"([^"]+)"') { $p = $matches[1] } elseif ($s -match '^([^,]+?\.(exe|ico|dll))') { $p = $matches[1] } else { $p = ($s -replace ',\s*-?\d+\s*$', '') }
  $p = [Environment]::ExpandEnvironmentVariables($p.Trim().Trim('"'))
  if ($p -match '(?i)msiexec') { return $null }
  if (Test-Path -LiteralPath $p -PathType Leaf) { return $p }
  return $null
}
function Main-Exe([string]$d) {
  if (-not $d -or -not (Test-Path -LiteralPath $d -PathType Container)) { return $null }
  $skip = '(?i)unins|uninst|setup|update|crash|helper|report|elevat|install|repair|service|notif'
  $exe = Get-ChildItem -LiteralPath $d -Filter *.exe -File | Where-Object { $_.Name -notmatch $skip } | Sort-Object Length -Descending | Select-Object -First 1
  if ($exe) { return $exe.FullName }
  return $null
}

$roots = @(
  @('HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall', 'Equipo'),
  @('HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall', 'Equipo (32 bits)'),
  @('HKEY_CURRENT_USER\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall', 'Usuario actual'))
$seen = @{}
$out = foreach ($r in $roots) {
  foreach ($k in (Get-ChildItem -LiteralPath ('Registry::' + $r[0]))) {
    $name = [string]$k.GetValue('DisplayName')
    if ([string]::IsNullOrWhiteSpace($name)) { continue }
    if ($k.GetValue('SystemComponent') -eq 1 -or $k.GetValue('ParentKeyName')) { continue }
    if ([string]$k.GetValue('ReleaseType') -match 'Update|Hotfix|Security') { continue }
    $un = [string]$k.GetValue('UninstallString'); $qun = [string]$k.GetValue('QuietUninstallString')
    if (-not $un -and -not $qun) { continue }
    $ver = [string]$k.GetValue('DisplayVersion')
    $id = ($name + '|' + $ver + '|' + $r[1]).ToLowerInvariant()
    if ($seen.ContainsKey($id)) { continue }
    $seen[$id] = 1
    $loc = [string]$k.GetValue('InstallLocation')
    $di = [string]$k.GetValue('DisplayIcon')
    $icon = Exe-From $di
    if (-not $icon -and $loc) { $icon = Main-Exe ([Environment]::ExpandEnvironmentVariables($loc.Trim().Trim('"'))) }
    if (-not $icon) { $icon = Exe-From $un }
    $date = [string]$k.GetValue('InstallDate')
    if ($date -match '^(\d{4})(\d{2})(\d{2})$') { $date = "$($matches[3])/$($matches[2])/$($matches[1])" } else { $date = '' }
    $sz = $k.GetValue('EstimatedSize')
    [ordered]@{
      key = $k.Name; name = $name.Trim(); clean = (Clean-Name $name); publisher = ([string]$k.GetValue('Publisher')).Trim(); version = $ver
      date = $date; size = if ($sz) { [double]$sz * 1024 } else { 0 }; location = $loc; displayIcon = $di
      uninstall = $un; quiet = $qun; scope = $r[1]; icon = $icon
    }
  }
}
ConvertTo-Json -InputObject @($out) -Depth 3 -Compress
