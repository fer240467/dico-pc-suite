# Quita entradas de dispositivos fantasma con pnputil (sin /force y sin tocar el DriverStore).
# Antes guarda la clave Enum de cada uno en BackupDir (si Windows lo permite) y la lista en elementos.json.
param([Parameter(Mandatory)][string]$ItemsFile, [Parameter(Mandatory)][string]$BackupDir)
$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$items = Get-Content -LiteralPath $ItemsFile -Raw -Encoding UTF8 | ConvertFrom-Json
New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
$items | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $BackupDir 'elementos.json') -Encoding UTF8
$results = New-Object System.Collections.ArrayList
$i = 0
foreach ($it in $items) {
  $i++
  $r = [ordered]@{ id = $it.id; ok = $false; error = $null }
  # justo antes de quitarlo: si volvió a conectarse (o es una instantánea activa), no se toca
  $now = Get-PnpDevice -InstanceId $it.instanceId -ErrorAction SilentlyContinue
  $iid = [string]$it.instanceId
  if ($iid -like 'PCI\*' -or $iid -like 'ACPI\*' -or $iid -like 'HDAUDIO\*' -or $iid -like 'USB\VID_8087*' -or ($now.Class -in 'Bluetooth','Net' -and $iid -like 'USB\*')) {
    $r.error = 'Hardware interno del PC; no se quita'; [void]$results.Add($r); continue }
  if (-not $now -or $now.Present) { $r.error = if ($now) { 'Está conectado ahora; no se quitó' } else { 'Ya no existe' }; [void]$results.Add($r); continue }
  & reg.exe export "HKLM\SYSTEM\CurrentControlSet\Enum\$($it.instanceId)" (Join-Path $BackupDir ('{0:D3}.reg' -f $i)) /y 2>&1 | Out-Null
  $out = & pnputil.exe /remove-device "$($it.instanceId)" 2>&1 | Out-String
  if ($LASTEXITCODE -eq 0) { $r.ok = $true } else { $r.error = ($out.Trim() -split "`n")[-1] }
  [void]$results.Add($r)
}
ConvertTo-Json -InputObject @($results) -Depth 3 -Compress
