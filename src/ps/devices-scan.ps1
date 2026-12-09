# Lista los dispositivos fantasma (Windows los recuerda pero no están conectados). Solo lee; devuelve JSON.
param([string]$SettingsFile)
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$cfg = $null
if ($SettingsFile -and (Test-Path -LiteralPath $SettingsFile)) { $cfg = Get-Content -LiteralPath $SettingsFile -Raw -Encoding UTF8 | ConvertFrom-Json }
$excludeClasses = @($cfg.excludeClasses)
$ignore = @($cfg.ignore | ForEach-Object { ([string]$_).ToUpperInvariant() })
$now = Get-Date
$items = New-Object System.Collections.ArrayList
$n = 0

foreach ($d in @(Get-PnpDevice | Where-Object { -not $_.Present })) {
  $id = [string]$d.InstanceId
  $class = [string]$d.Class
  $reason = $null
  if ($excludeClasses -contains $class) { $reason = 'clase protegida' }
  elseif ($id -like 'SWD\MSRRAS*') { $reason = 'adaptador de red virtual de Windows' }
  # Instantáneas de volumen (puntos de restauración, copias del sistema): nunca se ofrecen para borrar.
  elseif ($id -like 'STORAGE\VOLUMESNAPSHOT*') { $reason = 'instantánea de volumen' }
  # Hardware interno del PC (placas PCI, radios Bluetooth y Wi-Fi integradas): puede figurar como desconectado
  # solo porque está apagado o en ahorro de energía; quitarlo lo deja sin Bluetooth hasta volver a detectarlo.
  elseif ($id -like 'PCI\*' -or $id -like 'ACPI\*' -or $id -like 'HDAUDIO\*' -or $id -like 'USB\VID_8087*') { $reason = 'hardware interno' }
  elseif ($class -in 'Bluetooth', 'Net' -and $id -like 'USB\*') { $reason = 'adaptador Bluetooth o de red' }
  elseif ($ignore -contains $id.ToUpperInvariant()) { $reason = 'ignorado' }
  if ($reason) { continue }

  $last = $null
  foreach ($k in 'DEVPKEY_Device_LastArrivalDate', 'DEVPKEY_Device_LastRemovalDate') {
    $p = Get-PnpDeviceProperty -InstanceId $id -KeyName $k
    if ($p -and $p.Data) { $dt = [datetime]$p.Data; if (-not $last -or $dt -gt $last) { $last = $dt } }
  }
  $days = if ($last) { [int]($now - $last).TotalDays } else { $null }
  $n++
  [void]$items.Add([ordered]@{
    id = "d$n"; instanceId = $id; class = $class
    name = if ($d.FriendlyName) { [string]$d.FriendlyName } else { [string]$d.Description }
    lastSeen = if ($last) { $last.ToString('dd/MM/yyyy') } else { $null }; days = $days
  })
}
ConvertTo-Json -InputObject @($items) -Depth 3 -Compress
