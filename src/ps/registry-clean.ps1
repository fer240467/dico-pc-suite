# Borra los elementos elegidos, exportando antes cada clave a un .reg dentro de BackupDir.
param([Parameter(Mandatory)][string]$ItemsFile, [Parameter(Mandatory)][string]$BackupDir, [string]$NeverTouchFile)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$forbidden = 'SystemCertificates|\\input(\\|$)|InputMethod|\\IME(\\|$)|Installer\\UserData|SharedAccess|\\CLSID(\\|$)'
$neverTouch = @()
if ($NeverTouchFile -and (Test-Path -LiteralPath $NeverTouchFile)) {
  $list = Get-Content -LiteralPath $NeverTouchFile -Raw -Encoding UTF8 | ConvertFrom-Json
  $neverTouch = @($list | ForEach-Object { '^' + ([regex]::Escape([string]$_) -replace '\\\*', '.*') + '(\\|$)' })
}

$items = Get-Content -LiteralPath $ItemsFile -Raw -Encoding UTF8 | ConvertFrom-Json
New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
$exported = @{}
$results = New-Object System.Collections.ArrayList
$i = 0

function Open-Base([string]$key) {
  $hive, $sub = $key.Split('\', 2)
  $base = switch ($hive) { 'HKLM' { [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine', 'Registry64') } 'HKCU' { [Microsoft.Win32.RegistryKey]::OpenBaseKey('CurrentUser', 'Registry64') } }
  return @($base, $sub)
}

foreach ($it in $items) {
  $r = [ordered]@{ id = $it.id; ok = $false; error = $null }
  try {
    if ($it.key -match $forbidden) { throw 'Zona protegida' }
    foreach ($re in $neverTouch) { if ($it.key -match $re) { throw 'Zona protegida' } }
    if (-not $exported.ContainsKey($it.key)) {
      $i++
      $file = Join-Path $BackupDir ('{0:D3}.reg' -f $i)
      & reg.exe export $it.key $file /y | Out-Null
      if ($LASTEXITCODE -ne 0) { throw 'No se pudo respaldar la clave' }
      $exported[$it.key] = $file
    }
    $base, $sub = Open-Base $it.key
    if ($it.value) {
      $k = $base.OpenSubKey($sub, $true); if (-not $k) { throw 'La clave ya no existe' }
      $k.DeleteValue($it.value, $false); $k.Close()
    } else {
      $base.DeleteSubKeyTree($sub, $false)
    }
    $r.ok = $true
  } catch { $r.error = $_.Exception.Message }
  [void]$results.Add($r)
}

# Script de deshacer con doble clic
$lines = @('@echo off', 'echo Restaurando claves del registro...') + ($exported.Values | Sort-Object | ForEach-Object { "reg import `"$_`"" }) + @('echo Listo.', 'pause')
Set-Content -LiteralPath (Join-Path $BackupDir 'restaurar.cmd') -Value $lines -Encoding Default
$items | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $BackupDir 'elementos.json') -Encoding UTF8

ConvertTo-Json -InputObject @($results) -Depth 3 -Compress
