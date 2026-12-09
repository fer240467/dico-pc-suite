'use strict';
// Copia completa del sistema (imagen de Windows con wbadmin). Se restaura desde la recuperación de Windows,
// incluso después de formatear: Solucionar problemas > Recuperación de imagen del sistema.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { powershell, run } = require('./fsutil');

let proc = null;

// Discos donde se puede guardar la imagen: cualquier volumen NTFS/ReFS con letra que no sea el del sistema.
async function targets() {
  const ps = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$sys = $env:SystemDrive.TrimEnd(':')
$sysDisk = (Get-Partition -DriveLetter $sys).DiskNumber
$used = 0
foreach ($p in @(Get-Partition -DiskNumber $sysDisk)) {
  $v = $p | Get-Volume
  if ($v -and ($p.DriveLetter -eq $sys -or $p.IsSystem -or $p.Type -eq 'Recovery')) { $used += ($v.Size - $v.SizeRemaining) }
}
$pc = $env:COMPUTERNAME
$out = foreach ($v in @(Get-Volume | Where-Object { $_.DriveLetter -and $_.DriveLetter -ne $sys -and $_.FileSystem -in 'NTFS','ReFS' })) {
  $part = Get-Partition -DriveLetter $v.DriveLetter
  $disk = Get-Disk -Number $part.DiskNumber
  $last = Get-ChildItem -LiteralPath "$($v.DriveLetter):\\WindowsImageBackup\\$pc" -Directory -Filter 'Backup *' | Sort-Object Name | Select-Object -Last 1
  [ordered]@{ letter = "$($v.DriveLetter):"; label = $v.FileSystemLabel; free = $v.SizeRemaining; size = $v.Size
    sameDisk = ($part.DiskNumber -eq $sysDisk); disk = $disk.FriendlyName; bus = [string]$disk.BusType
    last = if ($last) { $last.Name -replace '^Backup ', '' } else { $null } }
}
ConvertTo-Json -InputObject ([ordered]@{ needed = $used; system = "$($sys):"; targets = @($out) }) -Depth 3 -Compress`;
  const r = await powershell(['-Command', ps]);
  const s = r.stdout.replace(/^﻿/, '');
  const i = s.indexOf('{');
  if (i < 0) throw new Error(r.stderr.trim() || s.trim() || 'No se pudieron leer los discos');
  return JSON.parse(s.slice(i));
}

let dataDir = path.join(process.env.USERPROFILE || '.', 'Documents', 'LimpiadorDico');
const setDataDir = (d) => { dataDir = d; };
const logFile = () => path.join(dataDir, 'Registros', 'copia-sistema.log');

// Hora a la que empezó la copia en curso (el wbadmin más antiguo), o null si no hay ninguna.
async function runningSince() {
  const r = await powershell(['-Command', "$p = Get-Process wbadmin -ErrorAction SilentlyContinue | Sort-Object StartTime | Select-Object -First 1; if ($p) { $p.StartTime.ToString('o') }"]);
  return r.stdout.trim() || null;
}
// ¿Terminó bien? Se pregunta al registro de Windows (evento 4 = copia correcta), no al texto de wbadmin.
async function lastOk(sinceMs) {
  const r = await powershell(['-Command', "$e = Get-WinEvent -LogName 'Microsoft-Windows-Backup' -MaxEvents 5 -ErrorAction SilentlyContinue | Where-Object { $_.Id -eq 4 } | Select-Object -First 1; if ($e) { '4 ' + $e.TimeCreated.ToString('o') }"]);
  const [id, when] = r.stdout.trim().split(' ');
  return id === '4' && Date.parse(when) >= sinceMs - 60000;
}
const isRunning = async () => /wbadmin\.exe/i.test((await run('tasklist.exe', ['/FI', 'IMAGENAME eq wbadmin.exe', '/NH'])).stdout);

// Va leyendo el registro mientras wbadmin siga vivo. Termina bien si wbadmin dijo que la copia se completó.
function follow(onData) {
  return new Promise((resolve) => {
    let pos = 0, idle = 0; const started = Date.now();
    const read = () => {
      try {
        const size = fs.statSync(logFile()).size;
        if (size > pos) {
          const fd = fs.openSync(logFile(), 'r'); const buf = Buffer.alloc(size - pos);
          fs.readSync(fd, buf, 0, buf.length, pos); fs.closeSync(fd); pos = size;
          onData(buf.toString('utf8'));
        }
      } catch { /* todavía no existe */ }
    };
    const tick = async () => {
      read();
      if (await isRunning()) { idle = 0; return setTimeout(tick, 1000); }
      if (++idle < 3) return setTimeout(tick, 1000); // margen para que arranque o termine de escribir
      read(); proc = null;
      let text = ''; try { text = fs.readFileSync(logFile(), 'utf8'); } catch { /* nada */ }
      resolve({ code: (await lastOk(started)) || /(se complet[oó]|finaliz[oó]) correctamente|completed successfully/i.test(text) ? 0 : 1 });
    };
    tick();
  });
}

async function create(letter, onData) {
  if (proc || await isRunning()) return { code: -1, error: 'Ya hay una copia en curso.' };
  if (!/^[D-Z]:$/i.test(letter)) return { code: -1, error: 'Disco de destino no válido.' };
  fs.mkdirSync(path.dirname(logFile()), { recursive: true });
  fs.writeFileSync(logFile(), '');
  // -allCritical: todo lo necesario para que Windows arranque (C:, EFI, recuperación). chcp 65001 para los acentos.
  // Salida a un archivo; si se cierra la app, wbadmin (nieto de la app) sigue igual. Sin detached: con él
  // Windows abre una consola visible, y cerrarla cancelaría la copia.
  proc = spawn('cmd.exe', ['/d', '/s', '/c', `"chcp 65001 >nul & wbadmin start backup -backupTarget:${letter} -allCritical -quiet > "${logFile()}" 2>&1"`],
    { windowsHide: true, windowsVerbatimArguments: true, stdio: 'ignore' });
  proc.unref();
  return follow(onData);
}

// Si al abrir la app hay una copia en marcha (empezada antes de cerrarla), se vuelve a seguir.
// "wbadmin get status" solo mira: va escribiendo el progreso de la copia en curso hasta que termina.
async function attach(onData) {
  if (proc || !(await isRunning())) return null;
  proc = true;
  const started = Date.parse(await runningSince()) || Date.now();
  return new Promise((resolve) => {
    let text = '';
    const p = spawn('cmd.exe', ['/d', '/s', '/c', '"chcp 65001 >nul & wbadmin get status"'], { windowsHide: true, windowsVerbatimArguments: true });
    const data = (b) => { const t = b.toString('utf8'); text += t; onData(t); };
    p.stdout.on('data', data); p.stderr.on('data', data);
    const end = async () => {
      proc = null;
      if ((await lastOk(started)) || /(se complet[oó]|finaliz[oó]) correctamente|completed successfully/i.test(text)) return resolve({ code: 0 });
      // Si no se pudo mirar (p. ej. sin permisos), la copia no ha fallado: sigue haciéndose.
      if (await isRunning()) return resolve({ code: -1, running: true, error: 'No se puede ver el avance, pero la copia sigue en marcha. Abre la app como administrador para verlo.' });
      resolve({ code: 1 });
    };
    p.on('error', end); p.on('close', end);
  });
}

async function stop() {
  if (!(await isRunning())) return false;
  await run('wbadmin.exe', ['stop', 'job', '-quiet']);
  return true;
}

// ---------- Copia programada (Programador de tareas, como SYSTEM: se hace aunque la app esté cerrada) ----------
const TASK = '\\LimpiadorDico\\CopiaSistema';
const DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];

async function scheduleInfo() {
  const ps = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$t = Get-ScheduledTask -TaskPath '\\LimpiadorDico\\' -TaskName 'CopiaSistema'
if (-not $t) { '{"active":false}'; exit }
$x = [xml](Export-ScheduledTask -TaskPath '\\LimpiadorDico\\' -TaskName 'CopiaSistema')
$tr = $x.Task.Triggers.CalendarTrigger
$i = $t | Get-ScheduledTaskInfo
$r = [ordered]@{ active = $true; target = ([regex]::Match($t.Actions[0].Arguments, 'backupTarget:(\\w:)').Groups[1].Value)
  time = ([datetime]$tr.StartBoundary).ToString('HH:mm'); freq = 'daily'; day = $null
  next = if ($i.NextRunTime) { $i.NextRunTime.ToString('s') } else { $null }
  lastRun = if ($i.LastRunTime -and $i.LastRunTime.Year -gt 2000) { $i.LastRunTime.ToString('s') } else { $null }; lastResult = $i.LastTaskResult }
if ($tr.ScheduleByWeek) { $r.freq = 'weekly'; $r.day = $tr.ScheduleByWeek.DaysOfWeek.FirstChild.LocalName.Substring(0,3).ToUpper() }
if ($tr.ScheduleByMonth) { $r.freq = 'monthly'; $r.day = [string]$tr.ScheduleByMonth.DaysOfMonth.Day }
ConvertTo-Json -InputObject $r -Compress`;
  const r = await powershell(['-Command', ps]);
  const s = r.stdout.replace(/^\uFEFF/, '');
  const i = s.indexOf('{');
  if (i < 0) throw new Error(r.stderr.trim() || 'No se pudo leer la copia programada');
  return JSON.parse(s.slice(i));
}

async function schedule({ target, freq, time, day }) {
  if (!/^[D-Z]:$/i.test(target)) throw new Error('Elige el disco donde guardar la copia.');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Hora no válida.');
  const when = { daily: ['/SC', 'DAILY'], weekly: ['/SC', 'WEEKLY', '/D', DAYS.includes(day) ? day : 'SUN'],
    monthly: ['/SC', 'MONTHLY', '/D', String(Math.min(28, Math.max(1, Number(day) || 1)))] }[freq];
  if (!when) throw new Error('Frecuencia no válida.');
  const wb = `${process.env.SystemRoot || 'C:\\Windows'}\\System32\\wbadmin.exe`;
  const r = await run('schtasks.exe', ['/Create', '/F', '/TN', TASK, '/RU', 'SYSTEM', '/RL', 'HIGHEST', ...when, '/ST', time,
    '/TR', `"${wb}" start backup -backupTarget:${target.toUpperCase()} -allCritical -quiet`]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || 'No se pudo programar la copia');
  // Si el PC estaba apagado a esa hora, la hace en cuanto se encienda; y también con el portátil sin cargador.
  await powershell(['-Command', `$t = Get-ScheduledTask -TaskPath '\\LimpiadorDico\\' -TaskName 'CopiaSistema'; $t.Settings.StartWhenAvailable = $true; $t.Settings.DisallowStartIfOnBatteries = $false; $t.Settings.StopIfGoingOnBatteries = $false; $t | Set-ScheduledTask | Out-Null`]);
  return scheduleInfo();
}

async function unschedule() {
  await run('schtasks.exe', ['/Delete', '/F', '/TN', TASK]);
  return scheduleInfo();
}

function recoveryDrive() {
  spawn('RecoveryDrive.exe', [], { detached: true, stdio: 'ignore' }).unref();
  return true;
}

module.exports = { setDataDir, targets, create, attach, isRunning, runningSince, stop, recoveryDrive, scheduleInfo, schedule, unschedule };
