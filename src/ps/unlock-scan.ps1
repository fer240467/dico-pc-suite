# Desbloquear archivos: dice que programas tienen abierto (trabado) un archivo o los archivos de una carpeta.
# Usa el Administrador de reinicio de Windows (rstrtmgr.dll), lo mismo que usan los instaladores y PowerToys File Locksmith.
# Solo lee: no cierra nada. Devuelve JSON.
# Escrito solo en ASCII (PowerShell 5 lo lee como ANSI).
param([string]$PathFile)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Out-Json($o) { ConvertTo-Json -InputObject $o -Depth 4 -Compress }

try {
  $target = (Get-Content -LiteralPath $PathFile -Raw -Encoding UTF8).Trim()
  if (-not $target -or -not (Test-Path -LiteralPath $target)) { Out-Json ([ordered]@{ ok = $false; error = 'notfound' }); exit 0 }

  Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class DicoRm {
  [StructLayout(LayoutKind.Sequential)]
  struct RM_UNIQUE_PROCESS { public int dwProcessId; public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct RM_PROCESS_INFO {
    public RM_UNIQUE_PROCESS Process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string strAppName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string strServiceShortName;
    public int ApplicationType;
    public uint AppStatus;
    public uint TSSessionId;
    [MarshalAs(UnmanagedType.Bool)] public bool bRestartable;
  }
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint h, int flags, string key);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint h);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmRegisterResources(uint h, uint nFiles, string[] files, uint nApps, RM_UNIQUE_PROCESS[] apps, uint nSvc, string[] svcs);
  [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint h, out uint needed, ref uint n, [In, Out] RM_PROCESS_INFO[] info, ref uint reasons);

  public static List<object[]> Who(string[] files) {
    var res = new List<object[]>();
    uint h;
    int r = RmStartSession(out h, 0, Guid.NewGuid().ToString());
    if (r != 0) throw new Exception("RmStartSession " + r);
    try {
      for (int i = 0; i < files.Length; i += 500) {
        int len = Math.Min(500, files.Length - i);
        var chunk = new string[len];
        Array.Copy(files, i, chunk, 0, len);
        r = RmRegisterResources(h, (uint)len, chunk, 0, null, 0, null);
        if (r != 0) throw new Exception("RmRegisterResources " + r);
      }
      uint needed = 0, n = 0, reasons = 0;
      r = RmGetList(h, out needed, ref n, null, ref reasons);
      for (int intento = 0; r == 234 && intento < 5; intento++) {
        var info = new RM_PROCESS_INFO[needed + 4];
        n = (uint)info.Length;
        r = RmGetList(h, out needed, ref n, info, ref reasons);
        if (r == 0) {
          for (int k = 0; k < n; k++)
            res.Add(new object[] { info[k].Process.dwProcessId, info[k].strAppName, info[k].strServiceShortName, info[k].ApplicationType });
        }
      }
      if (r != 0) throw new Exception("RmGetList " + r);
    } finally { RmEndSession(h); }
    return res;
  }
}
'@

  $isDir = (Get-Item -LiteralPath $target -Force).PSIsContainer
  $files = New-Object System.Collections.Generic.List[string]
  $truncated = $false
  $LIMIT = 5000
  if ($isDir) {
    # Recorre la carpeta sin seguir enlaces (junctions) y sin pasar del limite
    $stack = New-Object System.Collections.Stack
    $stack.Push($target)
    while ($stack.Count -gt 0 -and -not $truncated) {
      $d = $stack.Pop()
      try { foreach ($f in [IO.Directory]::EnumerateFiles($d)) { $files.Add($f); if ($files.Count -ge $LIMIT) { $truncated = $true; break } } } catch {}
      try {
        foreach ($s in [IO.Directory]::EnumerateDirectories($d)) {
          try { if (([IO.File]::GetAttributes($s) -band [IO.FileAttributes]::ReparsePoint) -eq 0) { $stack.Push($s) } } catch {}
        }
      } catch {}
    }
  } else {
    $files.Add($target)
  }

  $procs = @()
  if ($files.Count -gt 0) {
    foreach ($p in [DicoRm]::Who($files.ToArray())) {
      $procId = [int]$p[0]
      $gp = $null
      try { $gp = Get-Process -Id $procId -ErrorAction Stop } catch {}
      $exe = $null
      try { $exe = $gp.Path } catch {}
      $procs += [ordered]@{
        pid     = $procId
        name    = $(if ($gp) { $gp.ProcessName + '.exe' } else { '' })
        app     = [string]$p[1]
        service = [string]$p[2]
        type    = [int]$p[3]
        path    = [string]$exe
      }
    }
  }
  Out-Json ([ordered]@{ ok = $true; target = $target; isDir = $isDir; files = $files.Count; truncated = $truncated; procs = @($procs) })
} catch {
  Out-Json ([ordered]@{ ok = $false; error = $_.Exception.Message })
}
