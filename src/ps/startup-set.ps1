# Activa o desactiva UN elemento de inicio sin borrarlo, del mismo modo que el Administrador de tareas.
param([Parameter(Mandatory)][string]$ItemFile, [Parameter(Mandatory)][string]$Enable)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$on = $Enable -eq '1'
$it = Get-Content -LiteralPath $ItemFile -Raw -Encoding UTF8 | ConvertFrom-Json
$res = [ordered]@{ ok = $false; error = $null }
try {
  switch ($it.source) {
    { $_ -in 'run', 'folder' } {
      $hive = [Microsoft.Win32.RegistryKey]::OpenBaseKey($(if ($it.hive -eq 'HKLM') { 'LocalMachine' } else { 'CurrentUser' }), 'Registry64')
      $k = $hive.CreateSubKey($it.approvedKey)
      # 12 bytes: estado + fecha (FILETIME) en que se desactivó
      $val = New-Object byte[] 12
      if ($on) { $val[0] = 2 } else { $val[0] = 3; [BitConverter]::GetBytes([DateTime]::Now.ToFileTime()).CopyTo($val, 4) }
      $k.SetValue($it.valueName, $val, 'Binary'); $k.Close()
    }
    'app' {
      if ($it.locked) { throw 'Esta aplicación la controla una directiva del sistema' }
      $hive = [Microsoft.Win32.RegistryKey]::OpenBaseKey('CurrentUser', 'Registry64')
      $k = $hive.OpenSubKey($it.stateKey, $true)
      if (-not $k) { throw 'La aplicación ya no tiene tarea de inicio' }
      $k.SetValue('State', $(if ($on) { 2 } else { 1 }), 'DWord'); $k.Close()
    }
    'service' {
      # Desactivar = pasar a Manual (Windows o el programa aún pueden iniciarlo si lo necesitan); se deja una marca para poder volver a Automático
      $key = "HKLM:\SYSTEM\CurrentControlSet\Services\$($it.serviceName)"
      if ($on) { Set-Service -Name $it.serviceName -StartupType Automatic; Remove-ItemProperty $key -Name 'LimpiadorDicoStart' -ErrorAction SilentlyContinue }
      else { Set-ItemProperty $key -Name 'LimpiadorDicoStart' -Value 'Auto'; Set-Service -Name $it.serviceName -StartupType Manual }
    }
    'task' {
      if ($on) { Enable-ScheduledTask -TaskPath $it.taskPath -TaskName $it.taskName | Out-Null }
      else { Disable-ScheduledTask -TaskPath $it.taskPath -TaskName $it.taskName | Out-Null }
    }
    default { throw "Tipo desconocido: $($it.source)" }
  }
  $res.ok = $true
} catch { $res.error = $_.Exception.Message }
ConvertTo-Json -InputObject $res -Compress
