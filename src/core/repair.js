'use strict';
// Reparar Windows: DISM, SFC, chkdsk y reinicios de Windows Update, red y caché de iconos.
// Corre ps\repair-run.ps1 y va mandando su salida a la interfaz.
const path = require('path');
const { spawn } = require('child_process');

const PS_DIR = path.join(__dirname, '..', 'ps').replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked');
const TASKS = ['dism', 'sfc', 'chkdsk', 'wu', 'net', 'icons'];
let dataDir = path.join(process.env.USERPROFILE || '.', 'Documents', 'LimpiadorDico');
const setDataDir = (d) => { dataDir = d; };
let proc = null;

function stampNow() {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

function runTasks(ids, restorePoint, onData) {
  return new Promise((resolve) => {
    if (proc) return resolve({ code: -1, error: 'Ya hay una reparación en curso.' });
    // Siempre en el orden recomendado: primero DISM (arregla la fuente) y después SFC.
    const list = TASKS.filter((t) => (ids || []).includes(t));
    if (!list.length) return resolve({ code: -1, error: 'No marcaste ninguna reparación.' });
    const stamp = stampNow();
    const logPath = path.join(dataDir, 'Registros', `reparar-${stamp}.txt`);
    const backupDir = path.join(dataDir, 'Respaldos', `reparar-${stamp}`);
    const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(PS_DIR, 'repair-run.ps1'),
      '-Tasks', list.join(','), '-LogFile', logPath, '-BackupDir', backupDir];
    if (restorePoint) args.push('-RestorePoint');
    proc = spawn('powershell.exe', args, { windowsHide: true });
    // setEncoding evita cortar una letra con acento entre dos pedazos de salida
    proc.stdout.setEncoding('utf8'); proc.stderr.setEncoding('utf8');
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('error', (err) => { proc = null; resolve({ code: -1, error: err.message, logPath }); });
    proc.on('close', (code) => { proc = null; resolve({ code, logPath }); });
  });
}

function stop() {
  if (!proc) return false;
  spawn('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true });
  return true;
}

module.exports = { setDataDir, runTasks, stop, TASKS };
