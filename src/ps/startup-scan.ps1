# Lista lo que arranca con Windows y si está activado, igual que el Administrador de tareas. Solo lee; devuelve JSON.
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$items = New-Object System.Collections.ArrayList
$EXP = 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved'

# Ruta del ejecutable dentro de un comando: "C:\x\a.exe" --flag  /  C:\x\a.exe -b  /  rundll32 x.dll,Func
function Get-ExePath([string]$cmd) {
  $c = [Environment]::ExpandEnvironmentVariables($cmd).Trim()
  if ($c -match '^"([^"]+)"') { return $Matches[1] }
  if ($c -match '^(.+?\.(exe|cmd|bat|com|lnk|vbs|js|ps1))(\s|$)') { return $Matches[1] }
  return ($c -split '\s+')[0]
}
function Get-Info([string]$file) {
  $r = @{ description = $null; company = $null; exists = $false }
  if ($file -and (Test-Path -LiteralPath $file)) {
    $r.exists = $true
    $v = (Get-Item -LiteralPath $file).VersionInfo
    $r.description = $v.FileDescription; $r.company = $v.CompanyName
  } elseif ($file -and $file -notmatch '\\') {
    $w = (Get-Command $file -ErrorAction SilentlyContinue).Source
    if ($w) { $r.exists = $true; $v = (Get-Item -LiteralPath $w).VersionInfo; $r.description = $v.FileDescription; $r.company = $v.CompanyName }
  }
  return $r
}
# StartupApproved: primer byte par = activado, impar (03) = desactivado. Si no hay valor, está activado.
function Get-Approved($hive, [string]$sub, [string]$name) {
  $k = $hive.OpenSubKey("$EXP\$sub")
  if (-not $k) { return $true }
  $v = $k.GetValue($name); $k.Close()
  if ($v -is [byte[]] -and $v.Length -gt 0) { return (($v[0] -band 1) -eq 0) }
  return $true
}

$HKCU = [Microsoft.Win32.RegistryKey]::OpenBaseKey('CurrentUser', 'Registry64')
$HKLM = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine', 'Registry64')
$runs = @(
  @{ hive = $HKCU; hiveName = 'HKCU'; key = 'Software\Microsoft\Windows\CurrentVersion\Run'; approved = 'Run'; scope = 'Usuario'; label = 'Registry: HKCU Run' },
  @{ hive = $HKLM; hiveName = 'HKLM'; key = 'Software\Microsoft\Windows\CurrentVersion\Run'; approved = 'Run'; scope = 'Todos'; label = 'Registry: HKLM Run' },
  @{ hive = $HKLM; hiveName = 'HKLM'; key = 'Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run'; approved = 'Run32'; scope = 'Todos'; label = 'Registry: HKLM Run (32 bits)' }
)
foreach ($r in $runs) {
  $k = $r.hive.OpenSubKey($r.key)
  if (-not $k) { continue }
  foreach ($n in $k.GetValueNames()) {
    if (-not $n) { continue }
    $cmd = [string]$k.GetValue($n, '', 'DoNotExpandEnvironmentNames')
    $exe = Get-ExePath $cmd; $info = Get-Info $exe
    [void]$items.Add([ordered]@{ source = 'run'; group = $r.label; scope = $r.scope; name = $n; command = $cmd; path = $exe
      exists = $info.exists; description = $info.description; company = $info.company
      enabled = (Get-Approved $r.hive $r.approved $n); hive = $r.hiveName; approvedKey = "$EXP\$($r.approved)"; valueName = $n })
  }
  $k.Close()
}

# Carpetas de Inicio (acceso directo .lnk)
$shell = New-Object -ComObject WScript.Shell
foreach ($f in @(@{ dir = [Environment]::GetFolderPath('Startup'); hive = $HKCU; hiveName = 'HKCU'; scope = 'Usuario'; label = 'Carpeta Inicio (usuario)' },
                 @{ dir = [Environment]::GetFolderPath('CommonStartup'); hive = $HKLM; hiveName = 'HKLM'; scope = 'Todos'; label = 'Carpeta Inicio (todos)' })) {
  foreach ($file in @(Get-ChildItem -LiteralPath $f.dir -File | Where-Object Name -ne 'desktop.ini')) {
    $target = $file.FullName; $cmd = $file.FullName
    if ($file.Extension -eq '.lnk') { $l = $shell.CreateShortcut($file.FullName); if ($l.TargetPath) { $target = $l.TargetPath; $cmd = ('"' + $l.TargetPath + '" ' + $l.Arguments).Trim() } }
    $info = Get-Info $target
    [void]$items.Add([ordered]@{ source = 'folder'; group = $f.label; scope = $f.scope; name = $file.BaseName; command = $cmd; path = $target
      exists = $info.exists; description = $info.description; company = $info.company; file = $file.FullName
      enabled = (Get-Approved $f.hive 'StartupFolder' $file.Name); hive = $f.hiveName; approvedKey = "$EXP\StartupFolder"; valueName = $file.Name })
  }
}

# Aplicaciones de la Tienda con tarea de inicio (Claude, WhatsApp, Xbox, Enlace Móvil...). Estado: 0/1/3 desactivado, 2/4 activado.
$names = @{}
foreach ($a in @(Get-StartApps)) { $pfn = ($a.AppID -split '!')[0]; if (-not $names[$pfn]) { $names[$pfn] = $a.Name } }
$pkgs = @{}
foreach ($p in @(Get-AppxPackage -PackageTypeFilter Main)) { $pkgs[$p.PackageFamilyName] = $p }
# Logo de la app (el icono de 44x44 del manifiesto). En disco tiene sufijos: Logo.targetsize-32.png, Logo.scale-200.png...
function Get-AppLogo($pkg) {
  $dir = $pkg.InstallLocation
  $m = Get-Content -LiteralPath (Join-Path $dir 'AppxManifest.xml') -Raw
  if ($m -match 'Square44x44Logo="([^"]+)"') { $rel = $Matches[1] } elseif ($m -match '<Logo>([^<]+)</Logo>') { $rel = $Matches[1] } else { return $null }
  $full = Join-Path $dir $rel
  if (Test-Path -LiteralPath $full) { return $full }
  $base = [IO.Path]::GetFileNameWithoutExtension($full); $ext = [IO.Path]::GetExtension($full)
  $files = @(Get-ChildItem -LiteralPath (Split-Path $full) -File -Filter "$base.*$ext")
  foreach ($pref in 'targetsize-32_altform-unplated', 'targetsize-32', 'targetsize-48_altform-unplated', 'targetsize-48', 'scale-200', 'scale-100') {
    $hit = $files | Where-Object { $_.Name -like "*.$pref$ext" } | Select-Object -First 1
    if ($hit) { return $hit.FullName }
  }
  if ($files) { return $files[0].FullName }
  return $null
}
$sad = 'Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\SystemAppData'
$root = $HKCU.OpenSubKey($sad)
if ($root) {
  foreach ($pfn in $root.GetSubKeyNames()) {
    $pk = $root.OpenSubKey($pfn)
    foreach ($task in $pk.GetSubKeyNames()) {
      $tk = $pk.OpenSubKey($task)
      $state = $tk.GetValue('State')
      if ($null -ne $state -and ($task -notmatch '^(Helium|Schemas|PersistedStorageItemTable|PersistedPickerData)$')) {
        $pkg = $pkgs[$pfn]
        if ($pkg) {
          $nm = $names[$pfn]; if (-not $nm) { $nm = ($pkg.Name -replace '^[^.]*\.', '') }
          [void]$items.Add([ordered]@{ source = 'app'; group = 'Aplicaciones de Windows'; scope = 'Usuario'; name = $nm; command = "$pfn ($task)"
            path = $pkg.InstallLocation; exists = $true; description = $null; company = ($pkg.Publisher -replace '^CN=([^,]+).*', '$1')
            enabled = ($state -eq 2 -or $state -eq 4); locked = ($state -eq 3 -or $state -eq 4); stateKey = "$sad\$pfn\$task"; task = $task; package = $pfn; logo = (Get-AppLogo $pkg) })
        }
      }
      $tk.Close()
    }
    $pk.Close()
  }
  $root.Close()
}

# Servicios de otros fabricantes que arrancan solos (los de Windows y Microsoft no se listan)
foreach ($sv in @(Get-CimInstance Win32_Service | Where-Object { $_.StartMode -in 'Auto', 'Manual', 'Disabled' -and $_.PathName })) {
  $exe = Get-ExePath $sv.PathName
  if ($exe -like "$env:windir\*" -and $exe -notlike "$env:windir\Temp\*") { continue }
  $info = Get-Info $exe
  if ($info.company -match 'Microsoft') { continue }
  # solo los automáticos, o los que este programa desactivó antes (quedaron en Manual con la marca)
  $mark = (Get-ItemProperty "HKLM:\SYSTEM\CurrentControlSet\Services\$($sv.Name)" -Name 'LimpiadorDicoStart' -ErrorAction SilentlyContinue).LimpiadorDicoStart
  if ($sv.StartMode -ne 'Auto' -and -not $mark) { continue }
  [void]$items.Add([ordered]@{ source = 'service'; group = 'Servicios'; scope = 'Todos'; name = $sv.DisplayName; command = $sv.PathName; path = $exe
    exists = $info.exists; description = $info.description; company = $info.company; enabled = ($sv.StartMode -eq 'Auto'); serviceName = $sv.Name })
}

# Tareas programadas que arrancan al iniciar sesión (sin las de Microsoft)
foreach ($t in @(Get-ScheduledTask | Where-Object { $_.TaskPath -notlike '\Microsoft\*' -and ($_.Triggers | Where-Object { $_.CimClass.CimClassName -in 'MSFT_TaskLogonTrigger', 'MSFT_TaskBootTrigger' }) })) {
  $a = $t.Actions | Where-Object { $_.Execute } | Select-Object -First 1
  $exe = if ($a) { [Environment]::ExpandEnvironmentVariables($a.Execute.Trim('"')) } else { $null }
  $info = Get-Info $exe
  [void]$items.Add([ordered]@{ source = 'task'; group = 'Tareas programadas al iniciar'; scope = 'Todos'; name = $t.TaskName
    command = if ($a) { ('"' + $exe + '" ' + $a.Arguments).Trim() } else { '' }; path = $exe; exists = ($info.exists -or -not $exe)
    description = $info.description; company = $info.company; enabled = ($t.State -ne 'Disabled'); taskPath = $t.TaskPath; taskName = $t.TaskName })
}

$n = 0
foreach ($i in $items) { $n++; $i.id = "s$n" }
ConvertTo-Json -InputObject @($items) -Depth 3 -Compress
