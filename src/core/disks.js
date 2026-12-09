'use strict';
// Lista los discos de la PC (internos y USB) con su capacidad y espacio ocupado.
// Solo lee: no cambia nada.
const { powershell } = require('./fsutil');

const PS = `
$ErrorActionPreference = 'SilentlyContinue'
$out = foreach ($l in @(Get-CimInstance Win32_LogicalDisk | Where-Object { $_.Size -gt 0 })) {
  $letra = $l.DeviceID.TrimEnd(':')
  $bus = ''; $modelo = ''; $medio = ''
  $p = Get-Partition -DriveLetter $letra -ErrorAction SilentlyContinue
  if ($p) {
    $d = Get-Disk -Number $p.DiskNumber -ErrorAction SilentlyContinue
    if ($d) { $bus = "$($d.BusType)"; $modelo = "$($d.FriendlyName)" }
    $pd = Get-PhysicalDisk -ErrorAction SilentlyContinue | Where-Object { $_.DeviceId -eq "$($p.DiskNumber)" } | Select-Object -First 1
    if ($pd) { $medio = "$($pd.MediaType)" }
  }
  [ordered]@{ letter = $l.DeviceID; label = "$($l.VolumeName)"; fs = "$($l.FileSystem)";
              size = [int64]$l.Size; free = [int64]$l.FreeSpace; driveType = [int]$l.DriveType;
              bus = $bus; model = $modelo; media = $medio }
}
ConvertTo-Json -InputObject @($out) -Compress -Depth 3`;

async function list() {
  const r = await powershell(['-Command', PS]);
  const s = (r.stdout || '').replace(/^﻿/, '').trim();
  const i = s.indexOf('[');
  if (i < 0) throw new Error((r.stderr || '').trim() || 'No se pudieron leer los discos');
  const sys = (process.env.SystemDrive || 'C:').toUpperCase();
  return JSON.parse(s.slice(i)).map((d) => {
    const usb = /usb/i.test(d.bus) || d.driveType === 2;
    const kind = d.driveType === 4 ? 'red' : d.driveType === 5 ? 'cd' : usb ? 'usb' : 'interno';
    return { ...d, used: Math.max(0, d.size - d.free), system: d.letter.toUpperCase() === sys, kind };
  }).sort((a, b) => a.letter.localeCompare(b.letter));
}

module.exports = { list };
