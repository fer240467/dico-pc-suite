# Borra los restos elegidos. Cada clave se exporta antes a .reg en BackupDir; carpetas y archivos van a la Papelera.
# Entrada: JSON [{ kind, path }]   kind = svc | task | run | reg | file | dir
param([Parameter(Mandatory)][string]$ItemsFile, [Parameter(Mandatory)][string]$BackupDir)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName Microsoft.VisualBasic
$items = @(Get-Content -LiteralPath $ItemsFile -Raw -Encoding UTF8 | ConvertFrom-Json)
New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null

$WinDir = $env:windir.TrimEnd('\').ToLowerInvariant()
$Critical = @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:ProgramData, $env:APPDATA, $env:LOCALAPPDATA, $env:USERPROFILE, $env:PUBLIC,
  "$env:SystemDrive\", "$env:SystemDrive\Users", (Join-Path $env:LOCALAPPDATA 'Programs'), (Join-Path $env:ProgramFiles 'Common Files'),
  "$env:ProgramData\Microsoft\Windows\Start Menu\Programs", "$env:APPDATA\Microsoft\Windows\Start Menu\Programs",
  [Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('MyDocuments'), $env:TEMP) |
  Where-Object { $_ } | ForEach-Object { $_.TrimEnd('\').ToLowerInvariant() }
function Test-SafePath([string]$p) {
  $l = $p.Trim().TrimEnd('\').ToLowerInvariant()
  if ($l.Length -lt 6 -or $Critical -contains $l) { return $false }
  return -not ($l -eq $WinDir -or $l.StartsWith($WinDir + '\'))
}
$n = 0
function Export-Key([string]$key) {
  $script:n++
  $safe = ($key -replace '[\\/:*?"<>|]', '_'); if ($safe.Length -gt 90) { $safe = $safe.Substring($safe.Length - 90) }
  & reg.exe export "$key" (Join-Path $BackupDir ('{0:D3}_{1}.reg' -f $script:n, $safe)) /y 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'No se pudo respaldar la clave' }
}

$rank = @{ svc = 0; task = 1; run = 2; reg = 3; file = 4; dir = 5 }
$ordered = $items | Sort-Object @{ Expression = { $rank[$_.kind] } }, @{ Expression = { $_.path.Length }; Descending = $true }
$ok = 0; $fail = New-Object System.Collections.ArrayList
foreach ($it in $ordered) {
  try {
    switch ($it.kind) {
      'svc' {
        Export-Key ('HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Services\' + $it.path)
        & sc.exe stop "$($it.path)" 2>&1 | Out-Null
        Start-Sleep -Milliseconds 600
        $out = & sc.exe delete "$($it.path)" 2>&1
        if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne 1072) { throw (($out | Out-String).Trim()) }
      }
      'task' {
        $i = $it.path.LastIndexOf('\')
        Unregister-ScheduledTask -TaskPath $it.path.Substring(0, $i + 1) -TaskName $it.path.Substring($i + 1) -Confirm:$false
      }
      'run' {
        $i = $it.path.LastIndexOf('|'); $key = $it.path.Substring(0, $i)
        Export-Key $key
        Remove-ItemProperty -LiteralPath ('Registry::' + $key) -Name $it.path.Substring($i + 1) -Force
      }
      'reg' {
        if ($it.path -notmatch '^HKEY_(LOCAL_MACHINE|CURRENT_USER)\\SOFTWARE\\.+') { throw 'Clave fuera de SOFTWARE: no se toca' }
        if (Test-Path -LiteralPath ('Registry::' + $it.path)) { Export-Key $it.path; Remove-Item -LiteralPath ('Registry::' + $it.path) -Recurse -Force }
      }
      'file' {
        if (Test-Path -LiteralPath $it.path) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($it.path, 'OnlyErrorDialogs', 'SendToRecycleBin') }
      }
      'dir' {
        if (-not (Test-SafePath $it.path)) { throw 'Carpeta protegida del sistema: no se borra' }
        if (Test-Path -LiteralPath $it.path) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($it.path, 'OnlyErrorDialogs', 'SendToRecycleBin') }
      }
      default { throw 'Tipo desconocido' }
    }
    $ok++
  } catch { [void]$fail.Add([ordered]@{ path = $it.path; error = $_.Exception.Message }) }
}
if (@(Get-ChildItem -LiteralPath $BackupDir -ErrorAction SilentlyContinue).Count -eq 0) { Remove-Item -LiteralPath $BackupDir -Force -ErrorAction SilentlyContinue }
ConvertTo-Json -InputObject ([ordered]@{ ok = $ok; failed = @($fail); backupDir = $BackupDir }) -Depth 3 -Compress
