# Busca drivers nuevos SOLO en Windows Update y decide cuáles son seguros. Solo lee; devuelve JSON.
# Reglas: mismo proveedor que el driver actual (o genérico de Microsoft con Hardware ID exacto), nunca más viejo,
# y clases delicadas marcadas como riesgo.
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$riskClasses = @('Monitor', 'System', 'HDC', 'SCSIAdapter', 'Firmware', 'Net')
function Norm([string]$s) { if ($s) { ($s.ToLowerInvariant() -replace '\b(inc|corp|corporation|ltd|co|semiconductor|technologies|technology)\b', '') -replace '[^a-z0-9]', '' } else { '' } }

# Dispositivos presentes con sus Hardware ID y driver actual
$signed = @{}
foreach ($s in Get-CimInstance Win32_PnPSignedDriver) { if ($s.DeviceID) { $signed[$s.DeviceID.ToUpperInvariant()] = $s } }
$devices = @()
foreach ($d in Get-PnpDevice -PresentOnly) {
  $hw = (Get-PnpDeviceProperty -InstanceId $d.InstanceId -KeyName 'DEVPKEY_Device_HardwareIds').Data
  if ($hw) { $devices += [pscustomobject]@{ dev = $d; hwids = @($hw) } }
}

$session = New-Object -ComObject Microsoft.Update.Session
$searcher = $session.CreateUpdateSearcher()
$result = $searcher.Search("IsInstalled=0 and Type='Driver' and IsHidden=0")
$items = New-Object System.Collections.ArrayList
$n = 0
foreach ($u in $result.Updates) {
  $n++
  $hwid = [string]$u.DriverHardwareID
  $match = $devices | Where-Object { $_.hwids -contains $hwid } | Select-Object -First 1
  $item = [ordered]@{
    id = "u$n"; updateId = $u.Identity.UpdateID; title = $u.Title; provider = $u.DriverProvider; manufacturer = $u.DriverManufacturer
    class = $u.DriverClass; newDate = $u.DriverVerDate.ToString('yyyy-MM-dd'); hardwareId = $hwid
    device = $null; instanceId = $null; currentProvider = $null; currentVersion = $null; currentDate = $null; inf = $null
    safe = $false; risk = $false; reason = $null
  }
  if (-not $match) { $item.reason = 'No se encontró el dispositivo conectado'; [void]$items.Add($item); continue }
  $cur = $signed[$match.dev.InstanceId.ToUpperInvariant()]
  $item.device = [string]$match.dev.FriendlyName; $item.instanceId = $match.dev.InstanceId
  if (-not $item.class) { $item.class = [string]$match.dev.Class }
  if ($cur) {
    $item.currentProvider = $cur.DriverProviderName; $item.currentVersion = $cur.DriverVersion; $item.inf = $cur.InfName
    if ($cur.DriverDate) { $item.currentDate = ([datetime]$cur.DriverDate).ToString('yyyy-MM-dd') }
  }
  $sameVendor = (Norm $item.currentProvider) -eq (Norm $item.provider) -or (Norm $item.currentProvider).Contains((Norm $item.provider)) -or (Norm $item.provider).Contains((Norm $item.currentProvider))
  $genericExact = ((Norm $item.currentProvider) -eq 'microsoft') -and ($match.hwids[0] -eq $hwid)
  if (-not $item.currentProvider) { $item.reason = 'No se pudo leer el driver actual' }
  elseif ((Norm $item.provider) -eq '' ) { $item.reason = 'Windows Update no indica el fabricante' }
  elseif (-not ($sameVendor -or $genericExact)) { $item.reason = "Es de otro fabricante ($($item.provider)) que el actual ($($item.currentProvider))" }
  elseif ($item.currentDate -and $item.newDate -le $item.currentDate) { $item.reason = "No es más nuevo que el actual ($($item.currentDate))" }
  else { $item.safe = $true; $item.risk = $riskClasses -contains $item.class }
  [void]$items.Add($item)
}
ConvertTo-Json -InputObject @($items) -Depth 3 -Compress
