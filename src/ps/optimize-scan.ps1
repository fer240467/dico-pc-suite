# Diagnostico de hardware, estabilidad y software. Solo lee; devuelve JSON (las recomendaciones las arma optimize.js).
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$since = (Get-Date).AddDays(-30)
$r = [ordered]@{}

# ---------- Equipo ----------
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$os = Get-CimInstance Win32_OperatingSystem
$cs = Get-CimInstance Win32_ComputerSystem
$bb = Get-CimInstance Win32_BaseBoard
$r.cpu = @{ name = "$($cpu.Name)".Trim(); cores = $cpu.NumberOfCores; threads = $cpu.NumberOfLogicalProcessors; load = $cpu.LoadPercentage; maxMhz = $cpu.MaxClockSpeed }
$r.board = "$($bb.Manufacturer) $($bb.Product)".Trim()
$r.os = @{ name = $os.Caption; build = $os.BuildNumber; uptimeH = [math]::Round(((Get-Date) - $os.LastBootUpTime).TotalHours, 1) }
$r.ram = @{
  totalGB = [math]::Round($os.TotalVisibleMemorySize / 1MB, 1)
  freeGB  = [math]::Round($os.FreePhysicalMemory / 1MB, 1)
  modules = @(Get-CimInstance Win32_PhysicalMemory | ForEach-Object {
    @{ slot = $_.DeviceLocator; gb = [int]($_.Capacity / 1GB); maker = "$($_.Manufacturer)".Trim(); part = "$($_.PartNumber)".Trim(); rated = $_.Speed; configured = $_.ConfiguredClockSpeed; voltage = $_.ConfiguredVoltage }
  })
}

# ---------- Graficas y pantalla ----------
$r.gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object {
  @{ name = $_.Name; driver = $_.DriverVersion; driverDate = $(if ($_.DriverDate) { $_.DriverDate.ToString('yyyy-MM-dd') } else { $null }); active = [bool]$_.CurrentHorizontalResolution
     res = $(if ($_.CurrentHorizontalResolution) { "$($_.CurrentHorizontalResolution)x$($_.CurrentVerticalResolution)" } else { $null }); hz = $_.CurrentRefreshRate }
})
$r.nvidia = $null
$smi = "$env:WINDIR\System32\nvidia-smi.exe"
if (Test-Path $smi) {
  $q = (& $smi --query-gpu=temperature.gpu,fan.speed,utilization.gpu --format=csv,noheader,nounits) | Select-Object -First 1
  # Ejemplo: "43.43, 0, 3" (temperatura con decimales, ventilador puede ser [N/A])
  $parts = @("$q" -split ',' | ForEach-Object { $_.Trim() })
  if ($parts.Count -ge 3 -and $parts[0] -match '^[\d.]+$') {
    $inv = [Globalization.CultureInfo]::InvariantCulture
    $r.nvidia = @{ temp = [int][math]::Round([double]::Parse($parts[0], $inv)); fan = $(if ($parts[1] -match '^[\d.]+$') { [int][double]::Parse($parts[1], $inv) } else { $null }); load = $(if ($parts[2] -match '^\d+$') { [int]$parts[2] } else { $null }) }
  }
}
$conn = @{}
Get-CimInstance -Namespace root\wmi WmiMonitorConnectionParams | ForEach-Object { $conn[$_.InstanceName] = $_.VideoOutputTechnology }
$modes = @{}
Get-CimInstance -Namespace root\wmi WmiMonitorListedSupportedSourceModes | ForEach-Object {
  $m = $_.MonitorSourceModes | Sort-Object { [int]$_.HorizontalActivePixels * [int]$_.VerticalActivePixels } -Descending | Select-Object -First 1
  if ($m) { $modes[$_.InstanceName] = "$($m.HorizontalActivePixels)x$($m.VerticalActivePixels)" }
}
$r.monitors = @(Get-CimInstance -Namespace root\wmi WmiMonitorID | ForEach-Object {
  $n = ($_.UserFriendlyName | Where-Object { $_ -ne 0 } | ForEach-Object { [char]$_ }) -join ''
  $mk = ($_.ManufacturerName | Where-Object { $_ -ne 0 } | ForEach-Object { [char]$_ }) -join ''
  @{ name = $n; maker = $mk; output = $conn[$_.InstanceName]; maxMode = $modes[$_.InstanceName] }
})

# ---------- Discos ----------
$r.disks = @(Get-PhysicalDisk | ForEach-Object {
  $rel = $_ | Get-StorageReliabilityCounter
  @{ number = [int]$_.DeviceId; name = "$($_.FriendlyName)".Trim(); media = "$($_.MediaType)"; bus = "$($_.BusType)"; health = "$($_.HealthStatus)"; gb = [int]($_.Size / 1GB)
     wear = $rel.Wear; temp = $rel.Temperature; readErr = $rel.ReadErrorsTotal; writeErr = $rel.WriteErrorsTotal }
})
$r.volumes = @(Get-Volume | Where-Object { $_.DriveLetter -and $_.DriveType -eq 'Fixed' } | ForEach-Object {
  @{ letter = "$($_.DriveLetter):"; label = $_.FileSystemLabel; freeGB = [math]::Round($_.SizeRemaining / 1GB, 1); totalGB = [math]::Round($_.Size / 1GB, 1) }
})
$trim = (fsutil behavior query DisableDeleteNotify) -join ' '
$r.trimOn = ($trim -match 'NTFS DisableDeleteNotify = 0')

# ---------- Estabilidad (30 dias) ----------
$r.bugchecks = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-WER-SystemErrorReporting'; Id = 1001; StartTime = $since } | ForEach-Object {
  $code = $null
  foreach ($p in $_.Properties) { if ("$($p.Value)" -match '0x[0-9a-fA-F]{8}') { $code = $Matches[0].ToLower(); break } }
  @{ time = $_.TimeCreated.ToString('s'); code = $code }
})
$r.unexpected = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; Id = 41; ProviderName = 'Microsoft-Kernel-Power'; StartTime = $since } | ForEach-Object { $_.TimeCreated.ToString('s') })
$r.whea = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-WHEA-Logger'; Level = 1, 2, 3; StartTime = $since }).Count

$diskNow = @{}
Get-Disk | ForEach-Object { $diskNow[[int]$_.Number] = @{ name = "$($_.FriendlyName)".Trim(); bus = "$($_.BusType)" } }
$byDisk = @{}
Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'disk'; Id = 7, 51, 153; StartTime = $since } | ForEach-Object {
  $n = -1
  if ($_.Message -match 'Harddisk(\d+)') { $n = [int]$Matches[1] }
  if (-not $byDisk.ContainsKey($n)) { $byDisk[$n] = @{ count = 0; last = $null; first = $_.TimeCreated } }
  $byDisk[$n].count++
  if (-not $byDisk[$n].last) { $byDisk[$n].last = $_.TimeCreated }
  $byDisk[$n].first = $_.TimeCreated
}
$r.diskErrors = @($byDisk.Keys | ForEach-Object {
  $d = $diskNow[$_]
  @{ disk = $_; count = $byDisk[$_].count; first = $byDisk[$_].first.ToString('s'); last = $byDisk[$_].last.ToString('s')
     name = $(if ($d) { $d.name } else { $null }); bus = $(if ($d) { $d.bus } else { $null }); connected = [bool]$d }
})
$r.ntfsLost = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Ntfs'; Id = 50; StartTime = $since }).Count

$r.serviceCrashes = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Service Control Manager'; Id = 7031, 7034; StartTime = $since } |
  ForEach-Object { "$($_.Properties[0].Value)" } | Group-Object | Sort-Object Count -Descending | Select-Object -First 8 | ForEach-Object { @{ name = $_.Name; count = $_.Count } })
$r.appCrashes = @(Get-WinEvent -FilterHashtable @{ LogName = 'Application'; ProviderName = 'Application Error', 'Application Hang'; StartTime = $since } |
  ForEach-Object { "$($_.Properties[0].Value)" } | Where-Object { $_ -match '\.exe' } | Group-Object | Sort-Object Count -Descending | Select-Object -First 8 | ForEach-Object { @{ name = $_.Name; count = $_.Count } })

$st = Get-CimInstance Win32_ReliabilityStabilityMetrics | Sort-Object TimeGenerated -Descending | Select-Object -First 1
$r.stability = $(if ($st) { [math]::Round($st.SystemStabilityIndex, 2) } else { $null })

$md = Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-MemoryDiagnostics-Results' } -MaxEvents 1
$r.memDiag = $(if ($md) { @{ time = $md.TimeCreated.ToString('s'); id = $md.Id } } else { $null })
$cc = Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\CrashControl'
$r.crashDump = [int]$cc.CrashDumpEnabled
$r.minidumps = @(Get-ChildItem "$env:WINDIR\Minidump" -Filter *.dmp).Count

# ---------- Espacio que ocupa Windows ----------
$hib = Get-Item "$env:SystemDrive\hiberfil.sys" -Force
$r.hiberfilGB = $(if ($hib) { [math]::Round($hib.Length / 1GB, 1) } else { 0 })
$r.fastStartup = ((Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Power').HiberbootEnabled -eq 1)
$wo = "$env:SystemDrive\Windows.old"
$r.windowsOld = $null
if (Test-Path $wo) {
  $size = $null
  try { $size = (New-Object -ComObject Scripting.FileSystemObject).GetFolder($wo).Size } catch { }
  $r.windowsOld = @{ gb = $(if ($size) { [math]::Round($size / 1GB, 1) } else { $null }); date = (Get-Item $wo -Force).LastWriteTime.ToString('s') }
}

# ---------- Software ----------
$plan = (powercfg /getactivescheme) -join ' '
$r.powerPlan = $(if ($plan -match '\(([^)]+)\)') { $Matches[1] } else { $plan })
$r.apps = @{}
foreach ($p in 'Microsoft.YourPhone', 'MicrosoftWindows.CrossDevice', 'MicrosoftWindows.Client.WebExperience', 'Microsoft.StartExperiencesApp', 'Microsoft.BingSearch') {
  $r.apps[$p] = [bool](Get-AppxPackage -Name $p)
}
$sb = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Search'
$pol = Get-ItemProperty 'HKCU:\Software\Policies\Microsoft\Windows\Explorer'
$r.webSearchOff = (($sb.BingSearchEnabled -eq 0) -and ($pol.DisableSearchBoxSuggestions -eq 1))
$r.services = @(foreach ($s in 'IntelGraphicsSoftwareService', 'igccservice') {
  $svc = Get-CimInstance Win32_Service -Filter "Name='$s'"
  if ($svc) { @{ name = $svc.Name; display = $svc.DisplayName; state = $svc.State; start = $svc.StartMode } }
})
$r.topProcesses = @(Get-Process | Group-Object ProcessName | ForEach-Object {
  @{ name = $_.Name; count = $_.Count; mb = [int](($_.Group | Measure-Object WorkingSet64 -Sum).Sum / 1MB) }
} | Sort-Object { $_.mb } -Descending | Select-Object -First 10)

# Procesador: uso ahora (muestra de 3 s, en % del total como el Administrador de tareas) y tiempo acumulado.
$threads = [math]::Max(1, [int]$cpu.NumberOfLogicalProcessors)
$p1 = @{}
Get-Process | Where-Object { $_.Id -ne $PID -and $_.Id -ne 0 } | ForEach-Object { $p1[$_.Id] = $_.TotalProcessorTime.TotalSeconds }
Start-Sleep -Seconds 3
$cpuRows = Get-Process | Where-Object { $_.Id -ne $PID -and $_.Id -ne 0 } | ForEach-Object {
  $now = $_.TotalProcessorTime.TotalSeconds
  $before = $(if ($p1.ContainsKey($_.Id)) { $p1[$_.Id] } else { $now })
  [pscustomobject]@{ name = $_.ProcessName; delta = [math]::Max(0, $now - $before); total = $now }
}
$r.topCpu = @($cpuRows | Group-Object name | ForEach-Object {
  $d = ($_.Group | Measure-Object delta -Sum).Sum; $t = ($_.Group | Measure-Object total -Sum).Sum
  [pscustomobject]@{ name = $_.Name; count = $_.Count; nowPct = [math]::Round($d / 3 / $threads * 100, 1); cpuMin = [math]::Round($t / 60, 1) }
} | Sort-Object @{ e = { $_.nowPct }; Descending = $true }, @{ e = { $_.cpuMin }; Descending = $true } | Select-Object -First 10)

# ---------- Graficos y puntos de restauracion ----------
# Programacion de GPU acelerada por hardware: 2 = activada, 1 = desactivada, null = Windows decide (desactivada)
$gd = Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\GraphicsDrivers'
$r.hags = $(if ($gd.HwSchMode) { [int]$gd.HwSchMode } else { $null })
# Espacio para puntos de restauracion en C: y avisos de Windows borrandolos por falta de espacio (Volsnap 36)
$sysVol = Get-CimInstance Win32_Volume -Filter "DriveLetter='$env:SystemDrive'"
$ss = $null
if ($sysVol) { $ss = Get-CimInstance Win32_ShadowStorage | Where-Object { $_.Volume.DeviceID -eq $sysVol.DeviceID } | Select-Object -First 1 }
$r.restore = @{
  configured = [bool]$ss
  maxGB  = $(if ($ss) { [math]::Round($ss.MaxSpace / 1GB, 1) } else { $null })
  usedGB = $(if ($ss) { [math]::Round($ss.UsedSpace / 1GB, 1) } else { $null })
  volGB  = $(if ($sysVol) { [math]::Round($sysVol.Capacity / 1GB, 1) } else { $null })
  points = @(Get-ComputerRestorePoint).Count
  pruned = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'volsnap'; Id = 36; StartTime = $since } | Where-Object { $_.Message -match [regex]::Escape($env:SystemDrive) }).Count
}

$r | ConvertTo-Json -Depth 6 -Compress
