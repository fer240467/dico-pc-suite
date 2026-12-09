'use strict';
// Puntos de restauración / instantáneas (VSS) y copias de seguridad de Windows guardadas en los discos.
// Traído de DeepClean: ver cuánto ocupan, conservar solo las más recientes y limitar el espacio.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { powershell, run } = require('./fsutil');

function parseJson(out, err = '', open = '{') {
  const s = out.replace(/^﻿/, '');
  const i = s.indexOf(open);
  if (i < 0) throw new Error((err || s).trim().split(/\r?\n/).slice(0, 3).join(' ') || 'PowerShell no devolvió datos');
  return JSON.parse(s.slice(i));
}

async function listShadows() {
  const ps = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$vols = @{}
foreach ($v in @(Get-CimInstance Win32_Volume)) {
  $l = if ($v.DriveLetter) { [string]$v.DriveLetter } elseif ($v.Label) { [string]$v.Label } else { 'Sin letra' }
  $vols[[string]$v.DeviceID] = $l
}
$sh = foreach ($sc in @(Get-CimInstance Win32_ShadowCopy)) {
  $d = $vols[[string]$sc.VolumeName]; if (-not $d) { $d = [string]$sc.VolumeName }
  [ordered]@{ drive = $d; date = ([datetime]$sc.InstallDate).ToString('o'); id = [string]$sc.ID; restore = [bool]$sc.ClientAccessible }
}
$st = foreach ($x in @(Get-CimInstance Win32_ShadowStorage -ErrorAction SilentlyContinue)) {
  $d = $vols[[string]$x.Volume.DeviceID]; if (-not $d) { $d = [string]$x.Volume.DeviceID }
  [ordered]@{ drive = $d; used = [long]$x.UsedSpace; allocated = [long]$x.AllocatedSpace; max = [long]$x.MaxSpace }
}
ConvertTo-Json -InputObject ([ordered]@{ shadows = @($sh); storage = @($st) }) -Depth 3 -Compress`;
  const r = await powershell(['-Command', ps]);
  return parseJson(r.stdout, r.stderr);
}

async function deleteShadows(ids, onProgress) {
  let ok = 0; const failed = [];
  for (const [i, id] of ids.entries()) {
    if (!/^\{[0-9A-F-]{36}\}$/i.test(id)) { failed.push({ id, error: 'Identificador no válido' }); continue; }
    onProgress({ text: `Borrando instantánea ${i + 1} de ${ids.length}…`, step: i + 1, total: ids.length });
    const r = await powershell(['-Command', `$ErrorActionPreference='Stop'; $sc = Get-CimInstance Win32_ShadowCopy -Filter "ID='${id}'"; if ($sc) { Remove-CimInstance -InputObject $sc }`]);
    if (r.code === 0) ok++; else failed.push({ id, error: (r.stderr || '').trim().split(/\r?\n/)[0] });
  }
  return { ok, failed };
}

async function resizeShadows(drive, gb) {
  if (!/^[A-Za-z]:?$/.test(drive)) throw new Error('Esa unidad no tiene letra; no se puede cambiar el límite desde aquí.');
  const d = drive[0].toUpperCase() + ':';
  if (!(gb >= 1 && gb <= 100000)) throw new Error('Escribe un límite en GB (1 o más).');
  const r = await run('vssadmin.exe', ['resize', 'shadowstorage', `/for=${d}`, `/on=${d}`, `/maxsize=${Math.round(gb)}GB`]);
  if (r.code !== 0) throw new Error((r.stdout + r.stderr).trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' ') || 'vssadmin no pudo cambiar el límite');
  return true;
}

// ---------- Copias de seguridad de Windows guardadas en los discos ----------
async function folderSize(dir) {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let entries; try { entries = await fs.promises.readdir(d, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) stack.push(full);
      else { try { total += (await fs.promises.stat(full)).size; } catch { /* sin acceso */ } }
    }
  }
  return total;
}

const SKIP_TOP = new Set(['$recycle.bin', 'system volume information', 'windows', 'program files', 'program files (x86)', 'programdata', 'users']);
async function listBackups(onProgress) {
  const out = [];
  for (const l of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
    const root = `${l}:\\`;
    if (!fs.existsSync(root)) continue;
    let tops; try { tops = await fs.promises.readdir(root, { withFileTypes: true }); } catch { continue; }
    onProgress({ text: `Buscando copias en ${l}:…` });
    for (const t of tops) {
      if (!t.isDirectory() || SKIP_TOP.has(t.name.toLowerCase())) continue;
      const top = path.join(root, t.name);
      if (t.name.toLowerCase() === 'windowsimagebackup') {
        let pcs; try { pcs = await fs.promises.readdir(top, { withFileTypes: true }); } catch { continue; }
        for (const pc of pcs.filter((x) => x.isDirectory())) {
          let imgs; try { imgs = await fs.promises.readdir(path.join(top, pc.name), { withFileTypes: true }); } catch { continue; }
          for (const im of imgs.filter((x) => x.isDirectory() && /^Backup /i.test(x.name))) {
            const p = path.join(top, pc.name, im.name);
            const m = im.name.match(/(\d{4})-(\d{2})-(\d{2}) (\d{2})(\d{2})(\d{2})/);
            const date = m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : (await fs.promises.stat(p)).birthtime;
            onProgress({ text: `Midiendo ${p}…` });
            out.push({ drive: `${l}:`, owner: pc.name, kind: 'Imagen del sistema', path: p, date: date.toISOString(), size: await folderSize(p) });
          }
        }
        continue;
      }
      let sets; try { sets = await fs.promises.readdir(top, { withFileTypes: true }); } catch { continue; }
      for (const s of sets.filter((x) => x.isDirectory() && /^Backup Set /i.test(x.name))) {
        const p = path.join(top, s.name);
        const m = s.name.match(/Backup Set (\d{4})-(\d{2})-(\d{2}) (\d{2})(\d{2})(\d{2})/);
        const date = m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : (await fs.promises.stat(p)).birthtime;
        onProgress({ text: `Midiendo ${p}…` });
        out.push({ drive: `${l}:`, owner: t.name, kind: 'Copia de archivos', path: p, date: date.toISOString(), size: await folderSize(p) });
      }
    }
  }
  out.sort((a, b) => b.date.localeCompare(a.date));
  const seen = new Set();
  for (const b of out) { const k = `${b.kind}|${String(b.owner).toLowerCase()}|${b.drive}`; b.newest = !seen.has(k); seen.add(k); }
  return out;
}

const backupRunning = async () => /sdengin2\.exe/i.test((await run('tasklist.exe', ['/FI', 'IMAGENAME eq sdengin2.exe', '/NH'])).stdout);

async function deleteBackups(paths, onProgress) {
  if (await backupRunning()) throw new Error('Windows está haciendo una copia de seguridad en este momento. Espera a que termine.');
  let ok = 0, freed = 0; const failed = [];
  for (const [i, p] of paths.entries()) {
    // Solo carpetas con forma de copia de Windows: nada más se puede borrar desde aquí.
    if (!/^[A-Z]:\\(WindowsImageBackup\\[^\\]+\\Backup [^\\]+|[^\\]+\\Backup Set [^\\]+)$/i.test(p)) { failed.push({ path: p, error: 'No es una copia de Windows' }); continue; }
    onProgress({ text: `Borrando ${i + 1} de ${paths.length}: ${p}`, step: i + 1, total: paths.length });
    try {
      const size = await folderSize(p);
      // rd /s /q aguanta rutas largas y archivos de solo lectura mejor que fs.rm
      await run('cmd.exe', ['/d', '/c', 'rd', '/s', '/q', p]);
      if (fs.existsSync(p)) throw new Error('no se pudo borrar todo (en uso o sin permiso)');
      ok++; freed += size;
    } catch (err) { failed.push({ path: p, error: err.message }); }
  }
  return { ok, freed, failed };
}

// "Hacer una copia ahora" con la configuración de "Copias de seguridad y restauración (Windows 7)".
async function runWindowsBackup() {
  const cfg = await powershell(['-Command', "$k='HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsBackup'; if (Test-Path $k) { $p = Get-ItemProperty $k; if ($p.PSObject.Properties.Name -contains 'ValidConfig' -and [int]$p.ValidConfig -ne 1) { 'no' } else { 'si' } } else { 'no' }"]);
  if (!/si/.test(cfg.stdout)) return { configured: false };
  let r = await run('schtasks.exe', ['/Run', '/TN', '\\Microsoft\\Windows\\WindowsBackup\\AutomaticBackup']);
  if (r.code !== 0) { spawn('sdclt.exe', ['/KICKOFF'], { detached: true, stdio: 'ignore' }).unref(); }
  return { configured: true, started: Date.now() };
}
function openWindowsBackup(configure) {
  spawn(configure ? 'sdclt.exe' : 'control.exe', configure ? ['/CONFIGURE'] : ['/name', 'Microsoft.BackupAndRestoreCenter'], { detached: true, stdio: 'ignore' }).unref();
  return true;
}

module.exports = { listShadows, deleteShadows, resizeShadows, listBackups, deleteBackups, backupRunning, runWindowsBackup, openWindowsBackup };
