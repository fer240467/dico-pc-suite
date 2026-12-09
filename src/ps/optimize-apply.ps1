# Aplica las optimizaciones marcadas. Recibe los ids separados por punto y coma y devuelve JSON con el resultado de cada una.
# Todo corre oculto: nada de ventanas de consola que se puedan quedar en pausa.
param([Parameter(Mandatory = $true)][string]$Ids)
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$list = @($Ids -split '[;,\s]+' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
$out = New-Object System.Collections.ArrayList

function Add-Result($id, [bool]$ok, $detail) { [void]$out.Add(@{ id = $id; ok = $ok; detail = $detail }) }
function Remove-Apps([string[]]$names) {
  $left = @()
  foreach ($n in $names) {
    $pk = Get-AppxPackage -Name $n
    if ($pk) { try { $pk | Remove-AppxPackage -ErrorAction Stop } catch { } }
    if (Get-AppxPackage -Name $n) { $left += $n }
  }
  return $left
}

foreach ($id in $list) {
  switch -Regex ($id) {
    '^hibernation$' {
      powercfg.exe /hibernate off | Out-Null
      Add-Result $id (-not (Test-Path "$env:SystemDrive\hiberfil.sys")) $null
    }
    '^windowsOld$' {
      # El liberador de Windows borra "Instalaciones anteriores" mucho mas rapido que tomar posesion archivo por archivo.
      $k = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\VolumeCaches\Previous Installations'
      if (Test-Path $k) {
        Set-ItemProperty $k -Name StateFlags0777 -Value 2 -Type DWord
        Start-Process cleanmgr.exe -ArgumentList '/sagerun:777' -Wait
        Remove-ItemProperty $k -Name StateFlags0777
      }
      Add-Result $id (-not (Test-Path "$env:SystemDrive\Windows.old")) $(if (Test-Path $k) { $null } else { 'no-cleaner' })
    }
    '^phoneLink$' {
      Get-Process PhoneExperienceHost, CrossDeviceService | Stop-Process -Force
      $left = Remove-Apps @('Microsoft.YourPhone', 'MicrosoftWindows.CrossDevice')
      Add-Result $id ($left.Count -eq 0) ($left -join ', ')
    }
    '^widgets$' {
      Get-Process Widgets, WidgetBoard, WidgetService, MicrosoftStartFeedProvider | Stop-Process -Force
      $left = Remove-Apps @('MicrosoftWindows.Client.WebExperience', 'Microsoft.StartExperiencesApp')
      Set-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced' TaskbarDa 0 -Type DWord
      Add-Result $id ($left.Count -eq 0) ($left -join ', ')
    }
    '^webSearch$' {
      Get-Process BingWebSearch | Stop-Process -Force
      $left = Remove-Apps @('Microsoft.BingSearch')
      $k = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Search'
      if (-not (Test-Path $k)) { New-Item $k -Force | Out-Null }
      Set-ItemProperty $k BingSearchEnabled 0 -Type DWord
      Set-ItemProperty $k CortanaConsent 0 -Type DWord
      $p = 'HKCU:\Software\Policies\Microsoft\Windows\Explorer'
      New-Item $p -Force | Out-Null
      Set-ItemProperty $p DisableSearchBoxSuggestions 1 -Type DWord
      $ok = ((Get-ItemProperty $p).DisableSearchBoxSuggestions -eq 1) -and ($left.Count -eq 0)
      Add-Result $id $ok ($left -join ', ')
    }
    '^svc:(.+)$' {
      $name = $Matches[1]
      Stop-Service -Name $name -Force
      sc.exe config $name start= disabled | Out-Null
      $svc = Get-CimInstance Win32_Service -Filter "Name='$name'"
      if ($svc.StartMode -eq 'Disabled') { Add-Result $id $true $null }
      elseif ($svc.State -eq 'Stopped') { Add-Result $id $false 'protected-stopped' }
      else { Add-Result $id $false 'protected' }
    }
    '^crashDump$' {
      Set-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\CrashControl' CrashDumpEnabled 7 -Type DWord
      Add-Result $id ((Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\CrashControl').CrashDumpEnabled -eq 7) $null
    }
    '^memDiag$' {
      # Igual que "Comprobar la proxima vez que se inicie el equipo" del Diagnostico de memoria de Windows.
      bcdedit.exe /bootsequence '{memdiag}' | Out-Null
      Add-Result $id ($LASTEXITCODE -eq 0) $(if ($LASTEXITCODE -ne 0) { "bcdedit $LASTEXITCODE" } else { $null })
    }
    '^hags$' {
      # Programacion de GPU acelerada por hardware. Se nota despues de reiniciar. Se deshace poniendo HwSchMode en 1.
      $k = 'HKLM:\SYSTEM\CurrentControlSet\Control\GraphicsDrivers'
      Set-ItemProperty $k HwSchMode 2 -Type DWord
      Add-Result $id ((Get-ItemProperty $k).HwSchMode -eq 2) $null
    }
    '^restoreSpace$' {
      # Igual que "Proteccion del sistema > Configurar > Uso maximo" en C:. Solo cambia el limite: no borra puntos.
      $drive = "$env:SystemDrive\"
      Enable-ComputerRestore -Drive $drive
      $out1 = (vssadmin.exe Resize ShadowStorage /For=$env:SystemDrive /On=$env:SystemDrive /MaxSize=8% 2>&1) -join ' '
      $code = $LASTEXITCODE
      if ($code -ne 0) {
        # Si todavia no habia espacio asignado, se crea con el mismo limite
        $out1 = (vssadmin.exe Add ShadowStorage /For=$env:SystemDrive /On=$env:SystemDrive /MaxSize=8% 2>&1) -join ' '
        $code = $LASTEXITCODE
      }
      Add-Result $id ($code -eq 0) $(if ($code -ne 0) { "vssadmin $code" } else { $null })
    }
    '^trim$' {
      # TRIM para los SSD (lo que Windows trae de fabrica). Se deshace con: fsutil behavior set DisableDeleteNotify 1
      fsutil.exe behavior set DisableDeleteNotify 0 | Out-Null
      $q = (fsutil.exe behavior query DisableDeleteNotify) -join ' '
      Add-Result $id ($q -match 'NTFS DisableDeleteNotify = 0') $null
    }
    default { Add-Result $id $false 'unknown' }
  }
}

ConvertTo-Json -InputObject @($out) -Depth 4 -Compress
