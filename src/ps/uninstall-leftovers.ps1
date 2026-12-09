# Busca los restos de UN programa (desinstalado o por desinstalar): registro, carpetas, accesos directos,
# inicio automatico, servicios y tareas programadas. Solo mira; no borra nada.
# Entrada: JSON { prog: {...}, others: [{ name, publisher, location }] }  (others = el resto de programas instalados)
param([Parameter(Mandatory)][string]$InputFile)
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$in = Get-Content -LiteralPath $InputFile -Raw -Encoding UTF8 | ConvertFrom-Json
$prog = $in.prog

$StopWords = @('microsoft','windows','software','program','programs','files','common','update','updates','updater','setup','installer',
  'install','driver','drivers','runtime','redistributable','framework','service','services','helper','tools','tool','edition','version',
  'system','classes','clients','policies','wow6432node','application','applications','apps','data','user','users','client','launcher',
  'support','package','packages','components','component','plugin','plugins','para','with','free','home','studio','manager','professional',
  'player','desktop','online','cloud','audio','video','media','games','game','extension','extensions','core','engine','server','x64','x86')
$NeverMatch = @('microsoft','windows','classes','clients','policies','wow6432node','registeredapplications','intel','amd','nvidia corporation',
  'common files','windowsapps','packages','temp','installer','program files','programdata','users','default','public','system32','drivers',
  'google','mozilla','apple','apple inc','adobe','oracle','realtek','dell','hp','lenovo','asus','acer','msi','razer','logitech',
  'limpiador dico','limpiadordico')

$WinDir = $env:windir.TrimEnd('\').ToLowerInvariant()
$Critical = New-Object 'System.Collections.Generic.HashSet[string]'
foreach ($p in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:ProgramW6432, $env:ProgramData, $env:APPDATA, $env:LOCALAPPDATA,
  (Join-Path (Split-Path $env:LOCALAPPDATA) 'LocalLow'), $env:USERPROFILE, $env:PUBLIC, "$env:SystemDrive\", "$env:SystemDrive\Users",
  (Join-Path $env:ProgramFiles 'Common Files'), (Join-Path ${env:ProgramFiles(x86)} 'Common Files'),
  (Join-Path $env:LOCALAPPDATA 'Programs'), (Join-Path $env:LOCALAPPDATA 'Microsoft'), (Join-Path $env:LOCALAPPDATA 'Packages'),
  (Join-Path $env:APPDATA 'Microsoft'), (Join-Path $env:ProgramData 'Microsoft'), (Join-Path $env:ProgramData 'Package Cache'),
  "$env:ProgramData\Microsoft\Windows\Start Menu\Programs", "$env:APPDATA\Microsoft\Windows\Start Menu\Programs",
  [Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory'),
  [Environment]::GetFolderPath('MyDocuments'), $env:TEMP)) {
  if ($p) { [void]$Critical.Add($p.TrimEnd('\').ToLowerInvariant()) }
}
function Test-SafePath([string]$p) {
  if (-not $p) { return $false }
  $l = $p.Trim().TrimEnd('\').ToLowerInvariant()
  if ($l.Length -lt 6 -or $Critical.Contains($l)) { return $false }
  if ($l -eq $WinDir -or $l.StartsWith($WinDir + '\')) { return $false }
  return $true
}
function Clean-Name([string]$s) {
  if (-not $s) { return '' }
  $s = $s -replace '\(.*?\)', ' ' -replace '\[.*?\]', ' '
  $s = $s -replace '(?i)\b(x64|x86|amd64|arm64|64-bit|32-bit|64 bit|32 bit|64bit|32bit)\b', ' '
  $s = $s -replace '(?i)\bv?\d+(\.\d+)+\S*', ' '
  return ($s -replace '\s+', ' ').Trim(" -_.,:".ToCharArray())
}
function Clean-Publisher([string]$s) {
  $s = Clean-Name $s
  $s = $s -replace '(?i)[,\.]?\s*\b(inc|llc|ltd|limited|corp|corporation|gmbh|co|company|ag|bv|srl|pty|plc|sa|sl|s\.a|s\.l)\b\.?', ' '
  return (($s -replace '\s+', ' ').Trim(" -_.,".ToCharArray()))
}
function Get-Words([string]$s) {
  $out = New-Object System.Collections.Generic.List[string]
  foreach ($w in ($s -split '[^\p{L}\p{N}]+')) {
    if ($w.Length -ge 4 -and $w -notmatch '^\d+$') { $lw = $w.ToLowerInvariant(); if ($StopWords -notcontains $lw) { $out.Add($lw) } }
  }
  return , $out
}

# Nombres de OTROS programas instalados: nunca se tocan
$protected = New-Object 'System.Collections.Generic.HashSet[string]'
$otherDirs = New-Object System.Collections.Generic.List[string]
foreach ($o in @($in.others)) {
  if ($o.name -eq $prog.name) { continue }
  $c = Clean-Name $o.name
  if ($c) { [void]$protected.Add($c.ToLowerInvariant()); [void]$protected.Add(($c -replace '\s', '').ToLowerInvariant()) }
  foreach ($w in (Get-Words $c)) { [void]$protected.Add($w) }
  $pb = Clean-Publisher $o.publisher
  if ($pb) {
    [void]$protected.Add($pb.ToLowerInvariant()); [void]$protected.Add(($pb -replace '\s', '').ToLowerInvariant())
    foreach ($w in (Get-Words $pb)) { [void]$protected.Add($w) }
  }
  if ($o.location) { $otherDirs.Add(([string]$o.location).Trim().Trim('"').TrimEnd('\').ToLowerInvariant()) }
}

$clean = Clean-Name $prog.name
$full = New-Object 'System.Collections.Generic.HashSet[string]'
foreach ($c in @($prog.name, $clean, ($clean -replace '\s', ''))) {
  if ($c -and $c.Length -ge 3) { $lc = $c.ToLowerInvariant(); if (-not $protected.Contains($lc) -and $NeverMatch -notcontains $lc) { [void]$full.Add($lc) } }
}
$words = New-Object 'System.Collections.Generic.HashSet[string]'
foreach ($w in (Get-Words $clean)) { if (-not $protected.Contains($w) -and -not $full.Contains($w) -and $NeverMatch -notcontains $w) { [void]$words.Add($w) } }
$pubNames = New-Object 'System.Collections.Generic.HashSet[string]'
$pub = Clean-Publisher $prog.publisher
if ($pub -and $pub.Length -ge 3) {
  [void]$pubNames.Add($pub.ToLowerInvariant()); [void]$pubNames.Add(($pub -replace '\s', '').ToLowerInvariant())
  $first = ($pub -split ' ')[0]; if ($first.Length -ge 4) { [void]$pubNames.Add($first.ToLowerInvariant()) }
}
$pubProtected = $false
foreach ($pn in $pubNames) { if ($protected.Contains($pn) -or $NeverMatch -contains $pn) { $pubProtected = $true } }

function Match-Kind([string]$name) {
  if (-not $name) { return $null }
  $n = $name.Trim().ToLowerInvariant()
  if ($NeverMatch -contains $n) { return $null }
  if ($full.Contains($n)) { return 'full' }
  $cn = (Clean-Name $name).ToLowerInvariant()
  if ($cn -and $full.Contains($cn)) { return 'full' }
  if ($words.Contains($n) -or ($cn -and $words.Contains($cn))) { return 'partial' }
  return $null
}
function Detail([string]$m) { if ($m -eq 'full') { 'Coincide con el nombre del programa' } else { 'Coincidencia parcial: revisar' } }

$list = New-Object System.Collections.ArrayList
$seenL = New-Object 'System.Collections.Generic.HashSet[string]'
function Add-Left([string]$kind, [string]$path, [string]$detail, [bool]$sel) {
  if (-not $path) { return }
  if (-not $seenL.Add(($kind + '|' + $path).ToLowerInvariant())) { return }
  [void]$list.Add([ordered]@{ kind = $kind; path = $path; detail = $detail; sel = $sel })
}

# Carpeta del programa
$dir = $null
$cands = @()
if ($prog.location) { $cands += [string]$prog.location }
foreach ($s in @($prog.displayIcon, $prog.uninstall)) {
  if (-not $s) { continue }
  $exe = $null
  if ($s -match '^\s*"([^"]+)"') { $exe = $matches[1] } elseif ($s -match '^\s*([^,]+?\.exe)') { $exe = $matches[1] }
  if ($exe -and $exe -notmatch '(?i)msiexec') { $cands += (Split-Path -Parent $exe) }
}
foreach ($c in $cands) {
  if (-not $c) { continue }
  $c = [Environment]::ExpandEnvironmentVariables($c.Trim().Trim('"')).TrimEnd('\')
  if ((Test-SafePath $c) -and (Test-Path -LiteralPath $c -PathType Container)) { $dir = $c; break }
}
$loc = if ($dir) { $dir.ToLowerInvariant() } else { $null }

# Entrada de desinstalacion
if ($prog.key -and (Test-Path -LiteralPath ('Registry::' + $prog.key))) { Add-Left 'reg' $prog.key 'Entrada de desinstalación' $true }

# Claves del programa
foreach ($root in @('HKEY_LOCAL_MACHINE\SOFTWARE', 'HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node', 'HKEY_CURRENT_USER\SOFTWARE')) {
  foreach ($k in (Get-ChildItem -LiteralPath ('Registry::' + $root))) {
    $nm = $k.PSChildName
    $m = Match-Kind $nm
    if ($m) { Add-Left 'reg' $k.Name (Detail $m) ($m -eq 'full'); continue }
    if ($pubNames.Contains($nm.ToLowerInvariant())) {
      foreach ($s in @(Get-ChildItem -LiteralPath $k.PSPath)) { $m2 = Match-Kind $s.PSChildName; if ($m2) { Add-Left 'reg' $s.Name (Detail $m2) ($m2 -eq 'full') } }
      if (-not $pubProtected) { Add-Left 'reg' $k.Name 'Clave del fabricante (no hay otros programas suyos): revisar' $false }
    }
  }
}

# Inicio automatico
foreach ($rk in @('HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\Run', 'HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run',
                  'HKEY_CURRENT_USER\SOFTWARE\Microsoft\Windows\CurrentVersion\Run')) {
  $key = Get-Item -LiteralPath ('Registry::' + $rk)
  if (-not $key) { continue }
  foreach ($vn in $key.GetValueNames()) {
    if (-not $vn) { continue }
    $data = [Environment]::ExpandEnvironmentVariables([string]$key.GetValue($vn)).ToLowerInvariant()
    $byLoc = ($loc -and $data.Contains($loc))
    $m = Match-Kind $vn
    if ($byLoc -or $m) { Add-Left 'run' ($rk + '|' + $vn) ("Valor: $vn") ($byLoc -or $m -eq 'full') }
  }
}

# App Paths
if ($loc) {
  foreach ($ap in @('HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths', 'HKEY_CURRENT_USER\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths')) {
    foreach ($k in (Get-ChildItem -LiteralPath ('Registry::' + $ap))) {
      $v = [Environment]::ExpandEnvironmentVariables([string]$k.GetValue('')).ToLowerInvariant()
      if ($v -and $v.Contains($loc)) { Add-Left 'reg' $k.Name 'Ruta de ejecutable registrada' $true }
    }
  }
}

# Carpeta de instalacion
if ($dir) {
  $shared = $false
  foreach ($od in $otherDirs) { if ($od -and ($od -eq $loc -or $od.StartsWith($loc + '\'))) { $shared = $true } }
  if ($shared) { Add-Left 'dir' $dir 'Carpeta de instalación (¡contiene otros programas!): revisar' $false } else { Add-Left 'dir' $dir 'Carpeta de instalación' $true }
}

# Carpetas en disco
$fsRoots = @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:ProgramW6432, $env:ProgramData, $env:APPDATA, $env:LOCALAPPDATA,
  (Join-Path $env:LOCALAPPDATA 'Programs'), (Join-Path (Split-Path $env:LOCALAPPDATA) 'LocalLow'),
  (Join-Path $env:ProgramFiles 'Common Files'), (Join-Path ${env:ProgramFiles(x86)} 'Common Files'), $env:TEMP) |
  Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -Unique
foreach ($r in $fsRoots) {
  foreach ($d in (Get-ChildItem -LiteralPath $r -Directory -Force)) {
    $m = Match-Kind $d.Name
    if ($m) { if (Test-SafePath $d.FullName) { Add-Left 'dir' $d.FullName (Detail $m) ($m -eq 'full') }; continue }
    if ($pubNames.Contains($d.Name.ToLowerInvariant())) {
      foreach ($s in (Get-ChildItem -LiteralPath $d.FullName -Directory -Force)) {
        $m2 = Match-Kind $s.Name
        if ($m2 -and (Test-SafePath $s.FullName)) { Add-Left 'dir' $s.FullName (Detail $m2) ($m2 -eq 'full') }
      }
      if (-not $pubProtected -and (Test-SafePath $d.FullName)) { Add-Left 'dir' $d.FullName 'Carpeta del fabricante (no hay otros programas suyos): revisar' $false }
    }
  }
}

# Accesos directos (menu Inicio y escritorio)
$shell = $null
try { $shell = New-Object -ComObject WScript.Shell } catch { }
$menuRoots = @("$env:ProgramData\Microsoft\Windows\Start Menu\Programs", "$env:APPDATA\Microsoft\Windows\Start Menu\Programs")
foreach ($r in $menuRoots) {
  foreach ($it in (Get-ChildItem -LiteralPath $r -Force)) {
    if ($it.PSIsContainer) { $m = Match-Kind $it.Name; if ($m) { Add-Left 'dir' $it.FullName ('Menú Inicio · ' + (Detail $m)) ($m -eq 'full') } }
    elseif ($it.Extension -eq '.lnk') { $m = Match-Kind $it.BaseName; if ($m) { Add-Left 'file' $it.FullName ('Acceso directo · ' + (Detail $m)) ($m -eq 'full') } }
  }
}
foreach ($r in @($menuRoots + @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory')))) {
  if (-not $r -or -not (Test-Path -LiteralPath $r)) { continue }
  $isDesk = ($r -notlike '*Start Menu*')
  $files = if ($isDesk) { Get-ChildItem -LiteralPath $r -Filter *.lnk -File -Force } else { Get-ChildItem -LiteralPath $r -Filter *.lnk -File -Recurse -Force }
  foreach ($f in $files) {
    $hit = $false
    if ($loc -and $shell) { try { $t = [string]$shell.CreateShortcut($f.FullName).TargetPath; if ($t -and $t.ToLowerInvariant().StartsWith($loc + '\')) { $hit = $true } } catch { } }
    if ($hit) { Add-Left 'file' $f.FullName 'Acceso directo al programa' $true }
    elseif ($isDesk) { $m = Match-Kind $f.BaseName; if ($m) { Add-Left 'file' $f.FullName ('Acceso directo · ' + (Detail $m)) ($m -eq 'full') } }
  }
}

# Servicios
foreach ($svc in (Get-ChildItem -LiteralPath 'Registry::HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Services')) {
  $ip = [string]$svc.GetValue('ImagePath')
  if (-not $ip) { continue }
  $ipl = [Environment]::ExpandEnvironmentVariables($ip).ToLowerInvariant()
  $byLoc = ($loc -and $ipl.Contains($loc))
  $m = $null
  if (-not $byLoc) { $m = Match-Kind $svc.PSChildName; if ($m -ne 'full') { $m = $null } }
  if ($byLoc -or $m) { Add-Left 'svc' $svc.PSChildName ("Ejecutable: $ip") $byLoc }
}

# Tareas programadas
foreach ($t in @(Get-ScheduledTask)) {
  if ($t.TaskPath -like '\Microsoft\*') { continue }
  $exe = [Environment]::ExpandEnvironmentVariables((@($t.Actions | ForEach-Object { [string]$_.Execute }) -join ' '))
  $byLoc = ($loc -and $exe -and $exe.ToLowerInvariant().Contains($loc))
  $byName = $false
  $tn = $t.TaskName.ToLowerInvariant()
  foreach ($f in $full) { if ($f.Length -ge 4 -and $tn.Contains(($f -replace '\s', ''))) { $byName = $true } }
  if ($byLoc -or $byName) { Add-Left 'task' ($t.TaskPath + $t.TaskName) ("Ejecuta: $exe") $byLoc }
}

# Tamano de carpetas y archivos (para mostrar cuanto se libera)
foreach ($x in $list) {
  $x.size = 0
  if ($x.kind -eq 'dir') { $x.size = [long](Get-ChildItem -LiteralPath $x.path -Recurse -File -Force | Measure-Object Length -Sum).Sum }
  elseif ($x.kind -eq 'file') { $x.size = [long](Get-Item -LiteralPath $x.path -Force).Length }
}
ConvertTo-Json -InputObject @($list) -Depth 3 -Compress
