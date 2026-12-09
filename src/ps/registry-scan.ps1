# Busca restos de programas desinstalados. SOLO LECTURA: no borra ni cambia nada.
# Devuelve por la salida un JSON: [{ id, cat, key, value, title, detail, confidence, size }]
#   cat:        folder | uninstall | leftover | apppaths | startup | shareddlls | openwith | history | installer
#   confidence: alta (seguro) | media (probable) | baja (revisar, viene desmarcado)
#   -Explain (solo para probar-registro.ps1): agrega también las claves y carpetas omitidas, con el motivo (cat = 'omitida').
param([string]$NeverTouchFile, [switch]$Explain)
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

# Avance: se escribe en la salida de errores para que la app muestre la barra (no se mezcla con el JSON)
function Prog([int]$n) { [Console]::Error.WriteLine("PROG|$n"); [Console]::Error.Flush() }

$items = New-Object System.Collections.ArrayList
$seen = @{}
$forbidden = 'SystemCertificates|\\input(\\|$)|InputMethod|\\IME(\\|$)|Installer\\UserData|SharedAccess|\\CLSID(\\|$)'
$neverTouch = @()
if ($NeverTouchFile -and (Test-Path -LiteralPath $NeverTouchFile)) {
  $list = Get-Content -LiteralPath $NeverTouchFile -Raw -Encoding UTF8 | ConvertFrom-Json
  $neverTouch = @($list | ForEach-Object { '^' + ([regex]::Escape([string]$_) -replace '\\\*', '.*') + '(\\|$)' })
}

function Test-Protected([string]$key) {
  if ($key -match $forbidden) { return $true }
  foreach ($re in $neverTouch) { if ($key -match $re) { return $true } }
  return $false
}

function Add-Item([string]$cat, [string]$key, [string]$value, [string]$title, [string]$detail, [string]$confidence, [long]$size = 0) {
  if ($cat -ne 'folder' -and (Test-Protected $key)) { return }
  $id = "$cat|$key|$value"
  if ($seen.ContainsKey($id)) { return }
  $seen[$id] = $true
  [void]$items.Add([ordered]@{ id = $id; cat = $cat; key = $key; value = $value; title = $title; detail = $detail; confidence = $confidence; size = $size })
}
# Solo con -Explain: anota por qué no se marcó algo (la app nunca lo pide, así que no le llega)
function Add-Skip([string]$key, [string]$why) {
  if (-not $Explain) { return }
  [void]$items.Add([ordered]@{ id = "omitida|$key"; cat = 'omitida'; key = $key; value = ''; title = ($key -split '\\')[-1]; detail = $why; confidence = 'info'; size = 0 })
}

# ---------- Registro: abrir claves sin redirección de 32 bits ----------
$HKLM = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine', 'Registry64')
$HKCU = [Microsoft.Win32.RegistryKey]::OpenBaseKey('CurrentUser', 'Registry64')
function Open-Key([string]$full) {
  $hive, $sub = $full.Split('\', 2)
  $base = if ($hive -eq 'HKLM') { $HKLM } else { $HKCU }
  try { return $base.OpenSubKey($sub, $false) } catch { return $null }
}

# ---------- Rutas: sacar el archivo de una línea de comando ----------
function Get-PathFromCommand([string]$cmd) {
  if (-not $cmd) { return $null }
  $c = [Environment]::ExpandEnvironmentVariables($cmd.Trim())
  if ($c -match '^(?i)"?(%?\w*%?\\)?(msiexec|rundll32|regsvr32|cmd|powershell|wscript|cscript|explorer|mshta)(\.exe)?"?(\s|$)') {
    # Comandos que llaman a otro programa: se revisa el archivo que reciben, si lo hay
    if ($c -match '(?i)(rundll32|regsvr32)(\.exe)?"?\s+"?([a-z]:\\[^",]+?\.(dll|ocx|cpl))') { return $Matches[3] }
    return $null
  }
  if ($c.StartsWith('"')) { $end = $c.IndexOf('"', 1); if ($end -gt 1) { $p = $c.Substring(1, $end - 1) } else { return $null } }
  elseif ($c -match '^(?i)([a-z]:\\.+?\.(exe|dll|ico|cmd|bat|msc|cpl|ocx|lnk|com|scr|vbs|js|jar))(\s|,|$)') { $p = $Matches[1] }
  elseif ($c -match '^(?i)([a-z]:\\[^,]+?)(,-?\d+)?$') { $p = $Matches[1] }
  else { return $null }
  $p = $p.Trim()
  if ($p -match ',-?\d+$') { $p = $p -replace ',-?\d+$', '' }
  if ($p -notmatch '^(?i)[a-z]:\\') { return $null }
  return $p
}
function Test-Gone([string]$path) {
  if (-not $path) { return $false }
  if ($path -match '(?i)\\WindowsApps\\') { return $false }   # carpeta protegida de la Tienda: no se puede comprobar
  try {
    if ([IO.File]::Exists($path) -or [IO.Directory]::Exists($path)) { return $false }
    # Si no se puede mirar la carpeta que lo contiene (permisos), no se sabe: se deja tranquilo
    $parent = [IO.Path]::GetDirectoryName($path)
    while ($parent -and -not [IO.Directory]::Exists($parent)) { $parent = [IO.Path]::GetDirectoryName($parent) }
    if ($parent) { [void][IO.Directory]::GetFileSystemEntries($parent) }
    return $true
  } catch { return $false }
}
# Solo cuenta como "no existe" si la unidad existe (una unidad USB desconectada no es un resto)
function Test-GoneOnLiveDrive([string]$path) {
  if (-not $path -or $path.Length -lt 3) { return $false }
  if (-not (Test-Path -LiteralPath $path.Substring(0, 3))) { return $false }
  return (Test-Gone $path)
}

function Norm([string]$s) { if (-not $s) { return '' } return ($s.ToLowerInvariant() -replace '[^a-z0-9]', '') }

# ---------- Lo que está vivo: programas instalados, servicios, apps de la Tienda ----------
Prog 0
$uninstallRoots = @(
  'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall',
  'HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall',
  'HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall')
$aliveNames = New-Object System.Collections.Generic.HashSet[string]
$alivePaths = New-Object System.Collections.Generic.List[string]
$programs = New-Object System.Collections.ArrayList
foreach ($root in $uninstallRoots) {
  $rk = Open-Key $root; if (-not $rk) { continue }
  foreach ($n in $rk.GetSubKeyNames()) {
    $k = $rk.OpenSubKey($n); if (-not $k) { continue }
    $p = [ordered]@{ key = "$root\$n"; name = [string]$k.GetValue('DisplayName'); publisher = [string]$k.GetValue('Publisher')
      uninstall = [string]$k.GetValue('UninstallString'); location = [string]$k.GetValue('InstallLocation'); icon = [string]$k.GetValue('DisplayIcon') }
    $k.Close()
    [void]$programs.Add($p)
    # Un paquete de librerias (redist/runtime) no hace "vivo" al fabricante: MAGIX deja "MSVCRT Redists" oculto aunque ya no haya ningun programa suyo.
    $isLib = $p.name -match '(?i)redist|runtime|msvcr|vcredist|librer'
    foreach ($x in @($p.name, $(if (-not $isLib) { $p.publisher }), $n)) { $nx = Norm $x; if ($nx.Length -ge 4) { [void]$aliveNames.Add($nx) } }
    foreach ($x in @($p.location, (Get-PathFromCommand $p.uninstall), (Get-PathFromCommand $p.icon))) {
      if ($x) { $alivePaths.Add(([Environment]::ExpandEnvironmentVariables($x)).TrimEnd('\').ToLowerInvariant()) }
    }
  }
  $rk.Close()
}
$svc = Open-Key 'HKLM\SYSTEM\CurrentControlSet\Services'
if ($svc) {
  foreach ($n in $svc.GetSubKeyNames()) {
    $k = $svc.OpenSubKey($n); if (-not $k) { continue }
    $ip = Get-PathFromCommand ([string]$k.GetValue('ImagePath')); $k.Close()
    if ($ip) { $alivePaths.Add($ip.ToLowerInvariant()) }
    $nn = Norm $n; if ($nn.Length -ge 4) { [void]$aliveNames.Add($nn) }
  }
  $svc.Close()
}
try { foreach ($a in @(Get-AppxPackage -AllUsers)) { $nn = Norm $a.Name; if ($nn.Length -ge 4) { [void]$aliveNames.Add($nn) }; if ($a.InstallLocation) { $alivePaths.Add($a.InstallLocation.ToLowerInvariant()) } } } catch { }
foreach ($pr in @(Get-Process)) { try { if ($pr.Path) { $alivePaths.Add($pr.Path.ToLowerInvariant()) } } catch { } }

# Fabricantes de los drivers instalados (Samsung, Dolby, Realtek...): los drivers no figuran como programas,
# así que una clave de un fabricante con drivers instalados se considera en uso.
# Se lee directo del registro (Control\Class), que es casi instantáneo, y solo la primera vez que hace falta.
$driverVendors = $null
function Get-DriverVendors {
  if ($null -ne $script:driverVendors) { return $script:driverVendors }
  $set = New-Object System.Collections.Generic.HashSet[string]
  $cls = Open-Key 'HKLM\SYSTEM\CurrentControlSet\Control\Class'
  if ($cls) {
    foreach ($g in $cls.GetSubKeyNames()) {
      try {
        $gk = $cls.OpenSubKey($g); if (-not $gk) { continue }
        foreach ($i in $gk.GetSubKeyNames()) {
          if ($i -notmatch '^\d{4}$') { continue }
          try {
            $ik = $gk.OpenSubKey($i); if (-not $ik) { continue }
            foreach ($x in @([string]$ik.GetValue('ProviderName'), [string]$ik.GetValue('DriverDesc'))) { $nx = Norm $x; if ($nx.Length -ge 3) { [void]$set.Add($nx) } }
            $ik.Close()
          } catch { }
        }
        $gk.Close()
      } catch { }
    }
    $cls.Close()
  }
  $script:driverVendors = $set
  return $set
}
function Test-DriverVendor([string]$nn) {
  foreach ($v in (Get-DriverVendors)) { if ($v.Contains($nn) -or ($v.Length -ge 4 -and $nn.Contains($v))) { return $v } }
  return $null
}

# Carpetas genéricas: que existan no prueba que un programa siga instalado (C:\, Windows, Program Files, Documentos...).
$genericDirs = New-Object System.Collections.Generic.HashSet[string]
foreach ($x in @($env:SystemDrive + '\', $env:windir, "$env:windir\System32", "$env:windir\SysWOW64", $env:ProgramFiles, ${env:ProgramFiles(x86)},
    $env:ProgramData, $env:CommonProgramFiles, ${env:CommonProgramFiles(x86)}, $env:USERPROFILE, $env:PUBLIC, $env:APPDATA, $env:LOCALAPPDATA,
    $env:TEMP, "$env:SystemDrive\Users", "$env:LOCALAPPDATA\Temp", "$env:windir\Temp",
    [Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('MyDocuments'), [Environment]::GetFolderPath('MyMusic'),
    [Environment]::GetFolderPath('MyPictures'), [Environment]::GetFolderPath('MyVideos'), "$env:USERPROFILE\Downloads",
    [Environment]::GetFolderPath('CommonDocuments'), [Environment]::GetFolderPath('CommonMusic'), [Environment]::GetFolderPath('CommonVideos'))) {
  if ($x) { [void]$genericDirs.Add($x.TrimEnd('\').ToLowerInvariant()) }
}
foreach ($dr in [IO.DriveInfo]::GetDrives()) { [void]$genericDirs.Add($dr.Name.TrimEnd('\').ToLowerInvariant()) }
function Test-GenericDir([string]$p) { return $genericDirs.Contains($p.TrimEnd('\').ToLowerInvariant()) }

# Devuelve el nombre vivo que coincide (o $null). $min = letras mínimas para una coincidencia parcial.
function Get-AliveMatch([string]$name, [int]$min = 4) {
  $n = Norm $name
  if ($n.Length -lt 3) { return '(nombre muy corto)' }   # nombres muy cortos: no se arriesga
  if ($aliveNames.Contains($n)) { return $n }
  foreach ($a in $aliveNames) { if (($n.Length -ge $min -and $a.Contains($n)) -or ($a.Length -ge $min -and $n.Contains($a))) { return $a } }
  return $null
}
function Test-NameAlive([string]$name) { return [bool](Get-AliveMatch $name) }
function Test-PathAlive([string]$dir) {
  $d = $dir.TrimEnd('\').ToLowerInvariant()
  foreach ($p in $alivePaths) { if ($p -eq $d -or $p.StartsWith($d + '\') -or $d.StartsWith($p + '\')) { return $true } }
  return $false
}

# ---------- 1. Programas desinstalados que siguen en la lista ----------
Prog 1
foreach ($p in $programs) {
  if (-not $p.name -or -not $p.uninstall) { continue }
  $exe = Get-PathFromCommand $p.uninstall
  if (-not (Test-GoneOnLiveDrive $exe)) { continue }
  $loc = [Environment]::ExpandEnvironmentVariables($p.location)
  if ($p.location -and -not (Test-GoneOnLiveDrive $loc)) { continue }   # la carpeta del programa sigue: no se toca
  $conf = if ($p.location) { 'alta' } else { 'media' }
  Add-Item 'uninstall' $p.key '' $p.name "El desinstalador ya no existe: $exe" $conf
}

# ---------- 2. Rutas de aplicación rotas (App Paths) ----------
Prog 2
foreach ($root in 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths', 'HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths', 'HKCU\Software\Microsoft\Windows\CurrentVersion\App Paths') {
  $rk = Open-Key $root; if (-not $rk) { continue }
  foreach ($n in $rk.GetSubKeyNames()) {
    $k = $rk.OpenSubKey($n); if (-not $k) { continue }
    $exe = Get-PathFromCommand ([string]$k.GetValue('')); $k.Close()
    if (Test-GoneOnLiveDrive $exe) { Add-Item 'apppaths' "$root\$n" '' $n "Apunta a un programa que ya no existe: $exe" 'alta' }
  }
  $rk.Close()
}

# ---------- 3. Elementos de inicio rotos ----------
Prog 3
foreach ($root in 'HKCU\Software\Microsoft\Windows\CurrentVersion\Run', 'HKCU\Software\Microsoft\Windows\CurrentVersion\RunOnce',
                  'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Run', 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce',
                  'HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run', 'HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\RunOnce') {
  $k = Open-Key $root; if (-not $k) { continue }
  foreach ($v in $k.GetValueNames()) {
    if (-not $v) { continue }
    $exe = Get-PathFromCommand ([string]$k.GetValue($v))
    if (Test-GoneOnLiveDrive $exe) { Add-Item 'startup' $root $v $v "Se inicia con Windows pero el programa ya no existe: $exe" 'alta' }
  }
  $k.Close()
}

# ---------- 4. Archivos compartidos inexistentes (SharedDLLs) ----------
Prog 4
foreach ($root in 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\SharedDLLs', 'HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\SharedDLLs') {
  $k = Open-Key $root; if (-not $k) { continue }
  foreach ($v in $k.GetValueNames()) {
    if ($v -match '^(?i)[a-z]:\\' -and (Test-GoneOnLiveDrive $v)) { Add-Item 'shareddlls' $root $v ([IO.Path]::GetFileName($v)) "El archivo ya no existe: $v" 'media' }
  }
  $k.Close()
}

# ---------- 5. Entradas "Abrir con" rotas ----------
Prog 5
$apps = Open-Key 'HKCU\Software\Classes\Applications'
if ($apps) {
  foreach ($n in $apps.GetSubKeyNames()) {
    $cmdKey = $apps.OpenSubKey("$n\shell\open\command"); if (-not $cmdKey) { continue }
    $exe = Get-PathFromCommand ([string]$cmdKey.GetValue('')); $cmdKey.Close()
    if (Test-GoneOnLiveDrive $exe) { Add-Item 'openwith' "HKCU\Software\Classes\Applications\$n" '' $n "'Abrir con' apunta a un programa que ya no existe: $exe" 'media' }
  }
  $apps.Close()
}

# ---------- 6. Historial de programas eliminados (compatibilidad) ----------
Prog 6
foreach ($root in 'HKCU\Software\Microsoft\Windows NT\CurrentVersion\AppCompatFlags\Compatibility Assistant\Store',
                  'HKCU\Software\Microsoft\Windows NT\CurrentVersion\AppCompatFlags\Layers',
                  'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\AppCompatFlags\Layers') {
  $k = Open-Key $root; if (-not $k) { continue }
  foreach ($v in $k.GetValueNames()) {
    if ($v -match '^(?i)[a-z]:\\' -and (Test-GoneOnLiveDrive $v)) { Add-Item 'history' $root $v ([IO.Path]::GetFileName($v)) "Registro de un programa que ya no existe: $v" 'alta' }
  }
  $k.Close()
}

# ---------- 7. Carpetas de instalador inexistentes ----------
Prog 7
$k = Open-Key 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Installer\Folders'
if ($k) {
  foreach ($v in $k.GetValueNames()) {
    if ($v -match '^(?i)[a-z]:\\' -and (Test-GoneOnLiveDrive $v)) { Add-Item 'installer' 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Installer\Folders' $v $v 'La carpeta ya no existe' 'media' }
  }
  $k.Close()
}

# ---------- Ayudas comunes a 8 y 9: carpetas de programas ----------
$folderSafe = @('microsoft', 'windows', 'commonfiles', 'internetexplorer', 'modifiablewindowsapps', 'windowsapps', 'packagecache', 'packages',
  'narrator', 'magnifier', 'onscreenkeyboard', 'easeofaccess', 'speech', 'speech_onecore',
  'temp', 'tmp', 'windowsdefender', 'windowsdefenderadvancedthreatprotection', 'windowsmail', 'windowsmediaplayer', 'windowsnt',
  'windowsphotoviewer', 'windowspowershell', 'windowssidebar', 'msbuild', 'referenceassemblies', 'dotnet', 'uninstallinformation',
  'nvidia', 'nvidiacorporation', 'intel', 'amd', 'realtek', 'comms', 'connecteddevicesplatform', 'd3dscache', 'crashdumps', 'programs',
  'virtualstore', 'publisher', 'ssh', 'regid19910898microsoftcom', 'usoshared', 'usoprivate', 'softwaredistribution', 'desktop', 'documents',
  'start menu', 'startmenu', 'templates', 'applicationdata', 'history', 'cache', 'limpiadordico', 'deepclean', 'google', 'mozilla', 'chromium',
  'squirrel', 'squirreltemp', 'electron', 'npm', 'npmcache', 'pip', 'python', 'gradle', 'android', 'node', 'nodejs', 'git', 'claude', 'claudecode', 'anthropic',
  'installshieldinstallationinformation', 'peerdistrepub', 'peerdistpub', 'packagestaging', 'regid1991', 'oem',
  # Dentro de Common Files: componentes compartidos que no son de un solo programa
  'system', 'services', 'microsoftshared', 'designer', 'speechengines', 'vst', 'vst2', 'vst3', 'vstplugins', 'steinberg', 'avid', 'aax',
  'windowsliveshared', 'msshared', 'oracle', 'java', 'javasoft', 'apple', 'adobe', 'intelshared', 'installshield', 'merge modules', 'mergemodules')
$cutoff = (Get-Date).AddDays(-30)
$oldCutoff = (Get-Date).AddDays(-180)
# Mide una carpeta (sin seguir enlaces). Para si encuentra algo modificado hace menos de 30 días.
function Measure-Folder([string]$dir) {
  $size = [long]0; $newest = [datetime]::MinValue; $count = 0; $exes = 0
  $stack = New-Object System.Collections.Stack; $stack.Push($dir)
  while ($stack.Count -gt 0) {
    $cur = $stack.Pop()
    try { $di = New-Object IO.DirectoryInfo $cur; $entries = $di.GetFileSystemInfos() } catch { continue }
    foreach ($e in $entries) {
      if ($e.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
      if ($e.LastWriteTime -gt $newest) { $newest = $e.LastWriteTime }
      if ($e -is [IO.DirectoryInfo]) { $stack.Push($e.FullName) }
      else { $size += $e.Length; $count++; if ($e.Extension -match '^(?i)\.(exe|dll|sys)$') { $exes++ } }
      if ($newest -gt $cutoff -or $count -gt 60000) { return @{ size = $size; newest = $newest; count = $count; exes = $exes; stopped = $true } }
    }
  }
  return @{ size = $size; newest = $newest; count = $count; exes = $exes; stopped = $false }
}
# Motivo por el que una carpeta parece estar en uso, o $null si parece un resto de un programa desinstalado.
$folderCache = @{}
function Get-FolderInUse([string]$full) {
  $k = $full.ToLowerInvariant()
  if ($folderCache.ContainsKey($k)) { return $folderCache[$k] }
  $why = $null
  try { $di = New-Object IO.DirectoryInfo $full } catch { $di = $null }
  if (-not $di -or -not $di.Exists) { $why = 'no existe' }
  elseif ($di.Attributes -band [IO.FileAttributes]::ReparsePoint) { $why = 'es un enlace' }
  elseif ($di.LastWriteTime -gt $cutoff) { $why = 'cambió en los últimos 30 días' }
  else {
    $m = Get-AliveMatch $di.Name
    if ($m) { $why = "su nombre coincide con algo instalado ($m)" }
    elseif (Test-PathAlive $full) { $why = 'un programa, servicio o proceso usa algo de adentro' }
    else {
      $ms = Measure-Folder $full
      if ($ms.stopped) { $why = 'tiene archivos de los últimos 30 días (o es enorme)' }
      else { $folderCache["$k|m"] = $ms }
    }
  }
  $folderCache[$k] = $why
  return $why
}

# ---------- 8. Restos en el registro: claves de programas que ya no están ----------
Prog 8
# Claves que nunca se tocan: de Windows o de software base
$vendorSafe = @('microsoft', 'classes', 'clients', 'policies', 'wow6432node', 'registeredapplications', 'odbc', 'windows', 'intel', 'nvidia',
  'nvidiacorporation', 'realtek', 'amd', 'ati', 'atitechnologies', 'google', 'mozilla', 'mozillaorg', 'khronos', 'partner', 'description',
  'defaultuserenvironment', 'python', 'pythoncore', 'javasoft', 'oracle', 'appleinc', 'apple', 'dell', 'hp', 'hewlettpackard', 'lenovo',
  'logitech', 'synaptics', 'elantech', 'qualcomm', 'broadcom', 'kasperskylab', 'avast', 'eset', 'nuance', 'oem', 'setup', 'system',
  'appdatalow', 'chromium', 'gnu', 'cygwin', 'msys', 'git', 'gitforwindows', 'nodejs', 'npm', 'openssh', 'wow', 'inteltechnologies',
  'limpiadordico', 'deepclean', 'electron', 'squirrel', 'githubdesktop', 'vmware', 'virtualbox', 'oraclevmvirtualbox', 'zoom', 'valve',
  # Claves de Windows que no son de ningún programa
  'improviders', 'licenses', 'syncengines', 'eventsystem', 'netscape', 'registeredapplications', 'appxpackages')
# Fabricantes de drivers (audio, video, red, celulares...): antes se saltaban siempre. Ahora se revisan, pero solo
# si no queda ningún driver suyo instalado, y siempre salen como "revisar" (desmarcadas).
$driverMakers = @('dolby', 'fortemedia', 'creativetech', 'creative', 'cvsm', 'conexant', 'waves', 'wavesaudio', 'maxxaudio', 'dts', 'idt', 'senary',
  'cirruslogic', 'tobii', 'goodix', 'mediatek', 'marvell', 'killer', 'rivetnetworks', 'asus', 'acer', 'msi', 'gigabyte', 'samsung', 'huawei')
$programDirs = @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:ProgramData, $env:APPDATA, $env:LOCALAPPDATA,
  $env:CommonProgramFiles, ${env:CommonProgramFiles(x86)}) | Where-Object { $_ } | Select-Object -Unique

# Revisa los valores de la clave y de sus subclaves (hasta 2 niveles).
# $st.live = ruta que existe (y no es una carpeta genérica); $st.dead = rutas que ya no existen.
function Read-KeyPaths($key, [int]$depth, $st) {
  if ($st.live) { return }
  foreach ($v in $key.GetValueNames()) {
    $st.visited++; if ($st.visited -gt 5000) { $st.live = '(clave enorme: no se arriesga)'; return }
    $data = $key.GetValue($v, $null, 'DoNotExpandEnvironmentNames')
    if ($data -isnot [string] -and $data -isnot [string[]]) { continue }   # binarios y números: no tienen rutas (y recorrerlos byte a byte es lento)
    foreach ($s in @($data)) {
      if ($s -isnot [string]) { continue }
      $s = [Environment]::ExpandEnvironmentVariables($s)
      if ($s -notmatch '(?i)[a-z]:\\') { continue }
      $p = Get-PathFromCommand $s
      if (-not $p -and $s -match '(?i)([a-z]:\\[^"|<>*?;]+)') { $p = $Matches[1].Trim() }
      if (-not $p) { continue }
      if (Test-Gone $p) { if ($p.Length -ge 3 -and (Test-Path -LiteralPath $p.Substring(0, 3))) { $st.dead++ } }
      elseif (-not (Test-GenericDir $p)) { $st.live = $p; return }
    }
  }
  if ($depth -le 0) { return }
  foreach ($n in $key.GetSubKeyNames()) {
    $st.visited++; if ($st.visited -gt 5000) { $st.live = '(clave enorme: no se arriesga)'; return }
    $sk = $key.OpenSubKey($n); if (-not $sk) { continue }
    Read-KeyPaths $sk ($depth - 1) $st; $sk.Close()
    if ($st.live) { return }
  }
}

# Cuando la clave de una marca sigue en uso (Samsung por sus drivers, MAGIX por un componente que quedó...),
# se revisan sus subclaves una por una: cada subclave suele ser un producto (Samsung\SmartSwitchPCApp).
$driverSub = '(?i)usb|driver|modem|mtp|adb|audio|sound|bluetooth|wlan|wifi|wireless|lan|ethernet|network|chipset|touch|ssd|nvme|storage|printer|print|scan|camera|graphics|display|monitor|firmware'
$genericSub = '^(?i)(common|shared|settings|devicesettings|global|general|installer|install|setup|update|updater|license|licenses|registration|preferences|options|config|configuration|default|data|components|plugins|codecs?|commonfiles)$'
function Test-SubKeys([string]$root, [string]$n, [string]$parentWhy, [bool]$isDriverMaker, [bool]$allowMedia) {
  $pk = Open-Key "$root\$n"; if (-not $pk) { Add-Skip "$root\$n\*" 'No se pudieron abrir sus subclaves'; return }
  $subs = @($pk.GetSubKeyNames()); $pk.Close()
  if ($subs.Count -gt 60) { Add-Skip "$root\$n\*" "Tiene $($subs.Count) subclaves: no se revisan una por una"; return }
  foreach ($s in $subs) { try { Test-OneSubKey $root $n $s $parentWhy $isDriverMaker $allowMedia } catch { Add-Skip "$root\$n\$s" "Error al revisarla: $($_.Exception.Message)" } }
}
function Test-OneSubKey([string]$root, [string]$n, [string]$s, [string]$parentWhy, [bool]$isDriverMaker, [bool]$allowMedia) {
  foreach ($once in 1) {
    $full = "$root\$n\$s"
    if (Test-Protected $full) { continue }
    $sn = Norm $s
    if ($sn.Length -lt 3) { Add-Skip $full 'Nombre muy corto'; continue }
    if ($isDriverMaker -and $s -match $driverSub) { Add-Skip $full "Es de drivers y $parentWhy"; continue }
    $isGeneric = ($sn -match $genericSub) -or ($s -match $genericSub)
    if (-not $isGeneric) {
      $strong = Get-AliveMatch $s 5
      if ($strong) { Add-Skip $full "Su nombre coincide con algo instalado ($strong)"; continue }
    }
    $weak = if ($isGeneric) { $null } else { Get-AliveMatch $s 4 }
    $folderBusy = $null
    foreach ($d in $programDirs) {
      foreach ($fp in @((Join-Path $d $s), (Join-Path (Join-Path $d $n) $s))) {
        if (-not [IO.Directory]::Exists($fp)) { continue }
        $why = Get-FolderInUse $fp
        if ($why) { $folderBusy = "La carpeta $fp está en uso: $why"; break }
      }
      if ($folderBusy) { break }
    }
    if ($folderBusy) { Add-Skip $full $folderBusy; continue }
    $k = Open-Key $full; if (-not $k) { continue }
    $empty = ($k.ValueCount -eq 0 -and $k.SubKeyCount -eq 0)
    $st = @{ live = $null; dead = 0; visited = 0 }
    if (-not $empty) { Read-KeyPaths $k 2 $st }
    $k.Close()
    if ($st.live) { Add-Skip $full "Apunta a algo que existe: $($st.live)"; continue }
    $note = " ($n sigue en uso porque $parentWhy, pero esta parte no la usa nada.)"
    # Marca con un programa instalado: solo se muestran las subclaves con pruebas claras (vacías o con rutas muertas)
    if (-not $allowMedia -and -not $empty -and ($st.dead -eq 0 -or $isGeneric)) { Add-Skip $full "Sin pruebas claras de que sea un resto ($parentWhy)"; continue }
    if ($isGeneric) {
      Add-Item 'leftover' $full '' "$n\$s" ("Configuración general de $n que ningún programa instalado parece usar. Otro programa de la marca podría compartirla: revísala." + $note) 'baja'
    } elseif ($empty -or ($st.dead -gt 0 -and -not $weak -and $allowMedia)) {
      $why = if ($empty) { 'Clave vacía de un producto que ya no está instalado.' } else { "Ningún programa instalado la usa y sus $($st.dead) rutas apuntan a archivos que ya no existen." }
      # Con un programa de la marca instalado, hasta una clave vacía puede servirle de marca (licencia, prueba...): desmarcada.
      $conf = if ($allowMedia) { 'media' } else { 'baja' }
      Add-Item 'leftover' $full '' "$n\$s" ($why + $note) $conf
    } else {
      $w = if ($weak) { " Su nombre se parece a algo instalado ($weak)." } else { '' }
      Add-Item 'leftover' $full '' "$n\$s" ('Producto que ya no está instalado. Revísala antes de borrarla.' + $w + $note) 'baja'
    }
  }
}

foreach ($root in 'HKCU\Software', 'HKLM\SOFTWARE', 'HKLM\SOFTWARE\WOW6432Node') {
  $rk = Open-Key $root; if (-not $rk) { continue }
  foreach ($n in $rk.GetSubKeyNames()) {
    $nn = Norm $n
    $full = "$root\$n"
    if ($vendorSafe -contains $nn -or $nn.Length -lt 3) { Add-Skip $full 'Clave de Windows o de software base: nunca se toca'; continue }
    if (Test-Protected $full) { Add-Skip $full 'Está en la lista de claves intocables'; continue }
    $isDriverMaker = $driverMakers -contains $nn
    if ($isDriverMaker) { $dv = Test-DriverVendor $nn; if ($dv) { Add-Skip $full "Hay drivers instalados de este fabricante ($dv)"; Test-SubKeys $root $n "hay drivers suyos instalados ($dv)" $true $true; continue } }

    # Nombre: coincidencia exacta o de 5+ letras = en uso. Una coincidencia de 4 letras solo baja la confianza.
    $strong = Get-AliveMatch $n 5
    if ($strong) { Add-Skip $full "Su nombre coincide con algo instalado ($strong)"; Test-SubKeys $root $n "su nombre coincide con algo instalado ($strong)" $isDriverMaker $false; continue }
    $weak = Get-AliveMatch $n 4

    # Carpeta con el mismo nombre: en uso = se deja; si también es un resto, no protege a la clave.
    $folderNote = $null; $folderBusy = $null
    foreach ($d in $programDirs) {
      $fp = Join-Path $d $n
      if (-not [IO.Directory]::Exists($fp)) { continue }
      $why = Get-FolderInUse $fp
      if ($why) { $folderBusy = "La carpeta $fp está en uso: $why"; break }
      $folderNote = $fp
    }
    if ($folderBusy) { Add-Skip $full $folderBusy; Test-SubKeys $root $n 'su carpeta está en uso' $isDriverMaker $false; continue }

    $k = $rk.OpenSubKey($n); if (-not $k) { continue }
    $empty = ($k.ValueCount -eq 0 -and $k.SubKeyCount -eq 0)
    $st = @{ live = $null; dead = 0; visited = 0 }
    if (-not $empty) { Read-KeyPaths $k 2 $st }
    $k.Close()
    if ($st.live) { Add-Skip $full "Apunta a algo que existe: $($st.live)"; Test-SubKeys $root $n "una parte apunta a algo que existe ($($st.live))" $isDriverMaker $false; continue }

    $extra = ''
    if ($folderNote) { $extra += " Su carpeta $folderNote también parece un resto." }
    if ($weak) { $extra += " Su nombre se parece a algo instalado ($weak): revísala." }
    if ($isDriverMaker) { $extra += ' Es de un fabricante de drivers y no hay drivers suyos instalados.' }
    if ($empty) {
      $conf = if ($weak -or $isDriverMaker) { 'baja' } else { 'media' }
      Add-Item 'leftover' $full '' $n ('Clave vacía de un programa que ya no está instalado.' + $extra) $conf
    } elseif ($st.dead -gt 0 -and -not $weak -and -not $isDriverMaker) {
      # Como Revo: tiene rutas y todas apuntan a archivos o carpetas que ya no existen
      Add-Item 'leftover' $full '' $n ("Ningún programa instalado la usa y sus $($st.dead) rutas apuntan a archivos que ya no existen." + $extra) 'media'
    } else {
      Add-Item 'leftover' $full '' $n ('Ningún programa instalado, carpeta ni ruta existente usa esta clave. Revísala antes de borrarla.' + $extra) 'baja'
    }
  }
  $rk.Close()
}

# ---------- 9. Carpetas de programas desinstalados (como Revo) ----------
Prog 9
$folderRoots = @(
  @{ dir = $env:ProgramFiles; kind = 'pf' }, @{ dir = ${env:ProgramFiles(x86)}; kind = 'pf' },
  @{ dir = $env:CommonProgramFiles; kind = 'common' }, @{ dir = ${env:CommonProgramFiles(x86)}; kind = 'common' },
  @{ dir = $env:ProgramData; kind = 'data' }, @{ dir = $env:APPDATA; kind = 'data' }, @{ dir = $env:LOCALAPPDATA; kind = 'data' })
$doneRoots = @{}
foreach ($fr in $folderRoots) {
  if (-not $fr.dir -or -not (Test-Path -LiteralPath $fr.dir)) { continue }
  $rootKey = $fr.dir.TrimEnd('\').ToLowerInvariant()
  if ($doneRoots.ContainsKey($rootKey)) { continue }   # en Windows de 32 bits las dos variables apuntan a la misma carpeta
  $doneRoots[$rootKey] = $true
  foreach ($d in @(Get-ChildItem -LiteralPath $fr.dir -Directory -Force)) {
    if ($d.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
    $nn = Norm $d.Name
    if ($folderSafe -contains $nn -or $d.Name.StartsWith('.') -or $d.Name.StartsWith('{')) { continue }
    if ($nn.StartsWith('microsoft') -or $nn.StartsWith('windows')) { continue }   # cosas de Windows y Office: nunca
    $why = Get-FolderInUse $d.FullName
    if ($why) { if ($fr.kind -ne 'data') { Add-Skip $d.FullName "Carpeta en uso: $why" }; continue }
    $m = $folderCache["$($d.FullName.ToLowerInvariant())|m"]
    $months = [int](((Get-Date) - $m.newest).TotalDays / 30)
    $conf = if ($fr.kind -eq 'common') { 'baja' }   # Common Files: componentes compartidos, siempre a revisar
            elseif ($fr.kind -eq 'pf') { if ($m.count -gt 0 -and $m.exes -eq 0) { 'alta' } else { 'media' } }
            elseif ($m.newest -lt $oldCutoff) { 'media' } else { 'baja' }
    $when = if ($m.newest -eq [datetime]::MinValue) { 'carpeta vacía' } else { "sin cambios desde " + $m.newest.ToString('dd/MM/yyyy') }
    $what = if ($fr.kind -eq 'pf' -and $m.count -gt 0 -and $m.exes -eq 0) { ' · ya no tiene ningún programa adentro' } else { '' }
    Add-Item 'folder' $d.FullName '' $d.Name "Ningún programa instalado, servicio ni app de la Tienda la usa · $($m.count) archivos · $when$what" $conf $m.size
  }
}

Prog 10
ConvertTo-Json -InputObject @($items) -Depth 3 -Compress
