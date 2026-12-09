# Reparar Windows: corre las reparaciones marcadas, una por una, y va mostrando la salida.
# Lineas especiales para la interfaz:  ##TASK <id>   ##END <id> <ok|warn|fail> <reinicio 0|1> <texto>
# Todo lo que se mueve o renombra queda en BackupDir (o renombrado al lado) y se anota en LogFile.
# Escrito solo en ASCII: PowerShell 5 lee los .ps1 sin BOM como ANSI.
param(
  [Parameter(Mandatory = $true)][string]$Tasks,
  [Parameter(Mandatory = $true)][string]$LogFile,
  [Parameter(Mandatory = $true)][string]$BackupDir,
  [switch]$RestorePoint
)
$ErrorActionPreference = 'Continue'
$utf8 = New-Object System.Text.UTF8Encoding $false
$stdout = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
$stdout.AutoFlush = $true
# Cada herramienta escribe distinto cuando no tiene consola: dism e ipconfig en OEM, chkdsk en ANSI, netsh en UTF-8, sfc en UTF-16.
$oem = [System.Text.Encoding]::GetEncoding([Globalization.CultureInfo]::CurrentCulture.TextInfo.OEMCodePage)
$ansi = [System.Text.Encoding]::GetEncoding([Globalization.CultureInfo]::CurrentCulture.TextInfo.ANSICodePage)
$stamp = Get-Date -Format 'yyyy-MM-dd_HHmm'
New-Item -ItemType Directory -Force -Path (Split-Path $LogFile) | Out-Null

function Say([string]$t) {
  $stdout.WriteLine($t)
  if (-not $t.StartsWith('##')) { [IO.File]::AppendAllText($LogFile, $t + "`r`n", $utf8) }
}
function Done($id, $state, [int]$reboot, $text) {
  Say ''
  Say "##END $id $state $reboot $text"
  [IO.File]::AppendAllText($LogFile, "=> $text`r`n`r`n", $utf8)
}
# Corre un programa de consola y pasa su salida linea por linea.
function Invoke-Tool([string]$exe, [string[]]$argv, $enc) {
  $prev = [Console]::OutputEncoding
  [Console]::OutputEncoding = $enc
  try {
    $last = ''
    & $exe @argv 2>&1 | ForEach-Object {
      $l = ([string]$_) -replace "`0", ''
      $l = $l.TrimEnd()
      if ($l -ne '' -and $l -ne $last) { Say $l; $last = $l }
    }
    return $LASTEXITCODE
  } finally { [Console]::OutputEncoding = $prev }
}

$list = @($Tasks -split '[;,\s]+' | ForEach-Object { $_.Trim().ToLower() } | Where-Object { $_ })
Say ("Dico PC Suite - Reparar Windows - " + (Get-Date -Format 'dd/MM/yyyy HH:mm'))
Say ("Tareas: " + ($list -join ', '))
Say ''

if ($RestorePoint) {
  Say '##TASK restore'
  Say 'Creando punto de restauracion...'
  try {
    Checkpoint-Computer -Description 'Dico PC Suite: antes de reparar Windows' -RestorePointType MODIFY_SETTINGS -ErrorAction Stop -WarningAction Stop
    Done 'restore' 'ok' 0 'Punto de restauracion creado.'
  } catch {
    $m = $_.Exception.Message
    if ($m -match '1440|24') { Done 'restore' 'warn' 0 'Windows ya creo un punto en las ultimas 24 horas; se usa ese.' }
    else { Done 'restore' 'warn' 0 ("No se pudo crear el punto de restauracion: " + $m) }
  }
}

foreach ($id in $list) {
  Say "##TASK $id"
  switch ($id) {
    'dism' {
      Say 'DISM /Online /Cleanup-Image /RestoreHealth  (usa Windows Update para bajar lo que falte; tarda 10 a 30 minutos)'
      $c = Invoke-Tool "$env:SystemRoot\System32\dism.exe" @('/Online', '/Cleanup-Image', '/RestoreHealth') $oem
      if ($c -eq 0) { Done $id 'ok' 0 'Imagen de Windows revisada y reparada.' }
      elseif ($c -eq 3010) { Done $id 'ok' 1 'Imagen reparada. Hace falta reiniciar.' }
      elseif ($c -eq -2146498529) { Done $id 'fail' 0 'DISM no encontro de donde bajar los archivos (0x800f081f). Revisa la conexion a Internet y Windows Update.' }
      else { Done $id 'fail' 0 ("DISM termino con error " + ('0x{0:x8}' -f $c)) }
    }
    'sfc' {
      Say 'sfc /scannow  (revisa los archivos protegidos de Windows; tarda 5 a 20 minutos)'
      $t0 = Get-Date
      $c = Invoke-Tool "$env:SystemRoot\System32\sfc.exe" @('/scannow') ([System.Text.Encoding]::Unicode)
      # El resultado real esta en CBS.log (siempre en ingles): se cuentan las lineas [SR] de esta pasada.
      $fixed = 0; $bad = 0
      try {
        $fs = [IO.File]::Open("$env:SystemRoot\Logs\CBS\CBS.log", 'Open', 'Read', 'ReadWrite')
        $sr = New-Object IO.StreamReader($fs)
        while ($null -ne ($l = $sr.ReadLine())) {
          if ($l -notmatch '\[SR\]') { continue }
          if ($l -match '^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)') { if ([datetime]$Matches[1] -lt $t0.AddSeconds(-5)) { continue } }
          if ($l -match 'Cannot repair member file') { $bad++ }
          elseif ($l -match 'Repair complete|Repairing corrupted file') { $fixed++ }
        }
        $sr.Close()
      } catch { }
      if ($bad -gt 0) { Done $id 'fail' 1 "SFC encontro $bad archivos que no pudo reparar. Corre DISM, reinicia y vuelve a probar SFC." }
      elseif ($fixed -gt 0) { Done $id 'ok' 1 "SFC reparo archivos danados. Reinicia para terminar." }
      elseif ($c -eq 0) { Done $id 'ok' 0 'SFC no encontro problemas.' }
      else { Done $id 'warn' 0 ("SFC termino con codigo $c. Revisa la salida de arriba.") }
    }
    'chkdsk' {
      $d = $env:SystemDrive
      Say "chkdsk $d /scan  (revisa el disco sin reiniciar)"
      $c = Invoke-Tool "$env:SystemRoot\System32\chkdsk.exe" @($d, '/scan') $ansi
      if ($c -eq 0) { Done $id 'ok' 0 "El disco $d no tiene errores." }
      elseif ($c -eq 1 -or $c -eq 2) { Done $id 'ok' 0 "Se encontraron errores en $d y se corrigieron." }
      else { Done $id 'warn' 1 "chkdsk no pudo terminar o encontro errores que solo se arreglan al reiniciar. Corre 'chkdsk $d /spotfix' como administrador (lo deja para el proximo reinicio)." }
    }
    'wu' {
      Say 'Reiniciando los componentes de Windows Update...'
      $svcs = 'wuauserv', 'bits', 'cryptsvc', 'msiserver', 'usosvc'
      foreach ($s in $svcs) { Say "  Deteniendo $s"; Stop-Service -Name $s -Force -ErrorAction SilentlyContinue }
      Start-Sleep -Seconds 2
      $okAll = $true
      foreach ($f in @("$env:SystemRoot\SoftwareDistribution", "$env:SystemRoot\System32\catroot2")) {
        if (-not (Test-Path $f)) { continue }
        $new = (Split-Path $f -Leaf) + ".dico-$stamp"
        try { Rename-Item -LiteralPath $f -NewName $new -ErrorAction Stop; Say "  Renombrada $f -> $new (se puede borrar cuando Windows Update ande bien)" }
        catch { $okAll = $false; Say ("  No se pudo renombrar $f : " + $_.Exception.Message) }
      }
      foreach ($s in 'cryptsvc', 'bits', 'wuauserv') { Say "  Iniciando $s"; Start-Service -Name $s -ErrorAction SilentlyContinue }
      if ($okAll) { Done $id 'ok' 1 'Windows Update reiniciado. Reinicia y busca actualizaciones de nuevo.' }
      else { Done $id 'warn' 1 'Reiniciado en parte (alguna carpeta estaba en uso). Reinicia y vuelve a probar.' }
    }
    'net' {
      New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
      $dump = Join-Path $BackupDir 'red-antes.txt'
      Say "Guardando la configuracion de red actual en $dump"
      & netsh.exe -c interface dump 2>&1 | Out-File -FilePath $dump -Encoding ascii
      Say '  (para volver atras:  netsh -f "<ese archivo>"  como administrador)'
      Say 'ipconfig /flushdns'
      Invoke-Tool "$env:SystemRoot\System32\ipconfig.exe" @('/flushdns') $oem | Out-Null
      Say 'netsh winsock reset'
      $a = Invoke-Tool "$env:SystemRoot\System32\netsh.exe" @('winsock', 'reset') $utf8
      Say 'netsh int ip reset'
      $b = Invoke-Tool "$env:SystemRoot\System32\netsh.exe" @('int', 'ip', 'reset', (Join-Path $BackupDir 'netsh-ip-reset.log')) $utf8
      if ($a -eq 0 -and $b -eq 0) { Done $id 'ok' 1 'Red reiniciada. Reinicia el equipo para que tome efecto.' }
      else { Done $id 'warn' 1 'La red se reinicio con avisos. Reinicia el equipo y revisa la conexion.' }
    }
    'icons' {
      $dest = Join-Path $BackupDir 'iconos'
      New-Item -ItemType Directory -Force -Path $dest | Out-Null
      $exp = Join-Path $env:LOCALAPPDATA 'Microsoft\Windows\Explorer'
      $files = @(Get-ChildItem -LiteralPath $exp -Force -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^(iconcache|thumbcache)_.*\.db$' })
      $old = Join-Path $env:LOCALAPPDATA 'IconCache.db'
      if (Test-Path -LiteralPath $old) { $files += Get-Item -LiteralPath $old -Force }
      Say 'Cerrando el Explorador para liberar la cache de iconos...'
      Stop-Process -Name explorer -Force -ErrorAction SilentlyContinue
      Start-Sleep -Seconds 2
      $moved = 0; $busy = 0
      foreach ($f in $files) {
        try { Move-Item -LiteralPath $f.FullName -Destination (Join-Path $dest $f.Name) -Force -ErrorAction Stop; $moved++ }
        catch { $busy++ }
      }
      Say "  $moved archivos de cache movidos a $dest ($busy en uso, se dejaron)"
      # Windows vuelve a abrir el Explorador solo; si no lo hace, se abre a mano.
      $back = $false
      for ($i = 0; $i -lt 10; $i++) { Start-Sleep -Milliseconds 500; if (Get-Process -Name explorer -ErrorAction SilentlyContinue) { $back = $true; break } }
      if (-not $back) { Start-Process "$env:SystemRoot\explorer.exe" }
      Done $id 'ok' 0 'Cache de iconos y miniaturas reconstruida. Si algun icono sigue mal, reinicia.'
    }
    default { Done $id 'warn' 0 "Tarea desconocida: $id" }
  }
}
Say "##ALLDONE"
