# Instala UN driver (de Windows Update o un .cab del Catálogo de Microsoft Update) con copia previa del actual y vuelta atrás automática si el dispositivo falla.
param([string]$UpdateId, [string]$CabPath, [string]$MatchId, [Parameter(Mandatory)][string]$InstanceId, [string]$Inf, [string]$Class,
      [Parameter(Mandatory)][string]$BackupDir)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$res = [ordered]@{ ok = $false; rebootRequired = $false; rolledBack = $false; backup = $null; error = $null }
try {
  New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
  # 1. Copia del driver actual (solo los de terceros, oemNN.inf; los de Windows ya vienen con el sistema)
  if ($Inf -match '^oem\d+\.inf$') {
    New-Item -ItemType Directory -Force -Path (Join-Path $BackupDir 'anterior') | Out-Null
    & pnputil.exe /export-driver $Inf (Join-Path $BackupDir 'anterior') | Out-Null
    if ($LASTEXITCODE -eq 0) { $res.backup = $BackupDir }
  }
  $upBefore = @(Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object Status -eq 'Up').Count

  if ($CabPath) {
    # 2b. Paquete del Catálogo: se descomprime, se comprueba que sea para ESTE dispositivo y que lo firme Microsoft (WHQL)
    $dir = Join-Path $BackupDir 'nuevo'
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    & expand.exe -F:* $CabPath $dir | Out-Null
    $infs = @(Get-ChildItem $dir -Recurse -Filter *.inf | Where-Object { (Get-Content $_.FullName -Raw) -match [regex]::Escape($MatchId) })
    if (-not $infs.Count) { throw 'El paquete no corresponde a tu dispositivo; no se instaló' }
    foreach ($i in $infs) {
      $cat = (Select-String -Path $i.FullName -Pattern '^\s*CatalogFile[^=]*=\s*(\S+)' | Select-Object -First 1).Matches.Groups[1].Value
      $sig = if ($cat) { Get-AuthenticodeSignature (Join-Path $i.DirectoryName $cat) } else { $null }
      if (-not $sig -or $sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'Microsoft Windows Hardware Compatibility Publisher') {
        throw 'El paquete no tiene la firma WHQL de Microsoft; no se instaló'
      }
    }
    foreach ($i in $infs) {
      $out = & pnputil.exe /add-driver $i.FullName /install
      if ($LASTEXITCODE -eq 3010) { $res.rebootRequired = $true }
      elseif ($LASTEXITCODE -ne 0) { throw "pnputil no pudo instalarlo: $(($out | Select-Object -Last 2) -join ' ')" }
    }
  } else {
  # 2. Descargar e instalar solo esa actualización
  $session = New-Object -ComObject Microsoft.Update.Session
  $found = $session.CreateUpdateSearcher().Search("UpdateID='$UpdateId'").Updates
  if ($found.Count -eq 0) { throw 'Windows Update ya no ofrece este driver' }
  $coll = New-Object -ComObject Microsoft.Update.UpdateColl
  [void]$coll.Add($found.Item(0))
  $dl = $session.CreateUpdateDownloader(); $dl.Updates = $coll
  if ($dl.Download().ResultCode -ne 2) { throw 'No se pudo descargar' }
  $inst = $session.CreateUpdateInstaller(); $inst.Updates = $coll
  $r = $inst.Install()
  $res.rebootRequired = [bool]$r.RebootRequired
  if ($r.ResultCode -ne 2 -and $r.ResultCode -ne 3) { throw "Windows Update no pudo instalarlo (código $($r.ResultCode))" }
  }

  # 3. Verificar y deshacer si algo salió mal
  Start-Sleep -Seconds 5
  $dev = Get-PnpDevice -InstanceId $InstanceId -ErrorAction SilentlyContinue
  $broken = $dev -and $dev.Status -ne 'OK' -and -not $res.rebootRequired
  if ($Class -eq 'Net' -and $upBefore -gt 0) {
    Start-Sleep -Seconds 10
    if (@(Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object Status -eq 'Up').Count -eq 0) { $broken = $true }
  }
  if ($broken) {
    if ($res.backup) {
      # quitar el paquete nuevo del dispositivo (Windows vuelve a elegir el anterior) y reinstalar la copia por si acaso
      $newInf = (Get-PnpDeviceProperty -InstanceId $InstanceId -KeyName 'DEVPKEY_Device_DriverInfPath' -ErrorAction SilentlyContinue).Data
      if ($newInf -match '^oem\d+\.inf$' -and $newInf -ne $Inf) { & pnputil.exe /delete-driver $newInf /uninstall /force | Out-Null }
      & pnputil.exe /add-driver (Join-Path $BackupDir 'anterior\*.inf') /subdirs /install | Out-Null
      $res.rolledBack = $true
      throw 'El dispositivo quedó con error; se volvió al driver anterior'
    }
    throw 'El dispositivo quedó con error. Usa "Revertir al controlador anterior" en el Administrador de dispositivos o el punto de restauración'
  }
  $res.ok = $true
} catch { $res.error = $_.Exception.Message }
ConvertTo-Json -InputObject $res -Compress
