'use strict';
// Copiar y respaldar (traído de DeepClean), con robocopy de Windows: solo copia lo nuevo o modificado,
// así cada respaldo siguiente es mucho más rápido. "Espejo" además borra en el destino lo que ya no está.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

let proc = null;
let stopped = false;

const env = (n) => process.env[n] || '';
// robocopy y las comillas: "C:\Carpeta\" rompe el argumento, así que sin barra final salvo en la raíz.
const arg = (p) => { const r = path.resolve(p); return /^[A-Za-z]:\\$/.test(r) ? r + '.' : r.replace(/[\\/]+$/, ''); };

function buildArgs({ src, dst, mirror, parallel, excludeSystem, excludeAppData, excludeDev }) {
  if (!src || !dst) throw new Error('Elige el origen y el destino.');
  const s = arg(src), d = arg(dst);
  const rs = path.resolve(src).replace(/\\+$/, '').toLowerCase(), rd = path.resolve(dst).replace(/\\+$/, '').toLowerCase();
  if (!fs.existsSync(path.resolve(src))) throw new Error('El origen no existe.');
  if (rs === rd) throw new Error('El origen y el destino son la misma carpeta.');
  if (rs.startsWith(rd + '\\')) throw new Error('El destino no puede contener al origen.');
  const xd = ['$RECYCLE.BIN', 'System Volume Information', 'WindowsImageBackup', 'Backup Set*', 'Config.Msi'];
  if (rd.startsWith(rs + '\\')) xd.push(arg(dst));  // destino dentro del origen: no copiarlo dentro de sí mismo
  if (excludeSystem) xd.push(env('WINDIR'), env('ProgramFiles'), env('ProgramFiles(x86)'), env('ProgramData'), path.join(env('SystemDrive') + '\\', 'Recovery'), path.join(env('SystemDrive') + '\\', '$WinREAgent'));
  if (excludeAppData) xd.push('AppData');
  if (excludeDev) xd.push('node_modules', '.gradle', '.nuget', '.npm', '.cache', '__pycache__', '.pnpm-store');
  const xf = ['MediaID.bin', 'pagefile.sys', 'hiberfil.sys', 'swapfile.sys', 'DumpStack.log.tmp'];
  return [s, d, mirror ? '/MIR' : '/E', '/XJ', '/R:1', '/W:1', '/NP', '/NDL', '/NJH', '/BYTES', '/FP', '/COPY:DAT', '/DCOPY:T',   // DCOPY:T: copiar los atributos de la raíz de un disco dejaría oculta la carpeta de destino
    ...(parallel ? ['/MT:8'] : []), '/XD', ...xd.filter(Boolean), '/XF', ...xf];
}

// La consola de robocopy usa la codificación antigua (los acentos llegan rotos), así que se lee su
// registro en Unicode (/UNILOG) mientras trabaja.
function runRobocopy(args, onLine) {
  return new Promise((resolve) => {
    const log = path.join(require('os').tmpdir(), `limpiador-robocopy-${process.pid}-${Date.now()}.log`);
    proc = spawn('robocopy.exe', [...args, `/UNILOG:${log}`], { windowsHide: true, stdio: 'ignore' });
    let pos = 0, buf = '';
    const read = () => {
      try {
        const size = fs.statSync(log).size;
        const end = size - (size - pos) % 2;   // UTF-16: de a 2 bytes
        if (end > pos) {
          const fd = fs.openSync(log, 'r'); const b = Buffer.alloc(end - pos);
          fs.readSync(fd, b, 0, b.length, pos); fs.closeSync(fd); pos = end;
          buf += b.toString('utf16le').replace(/^﻿/, '');
          const lines = buf.split(/\r?\n/); buf = lines.pop();
          for (const l of lines) if (l.trim()) onLine(l);
        }
      } catch { /* todavía no existe */ }
    };
    const timer = setInterval(read, 300);
    const end = (code) => {
      clearInterval(timer); read(); if (buf.trim()) onLine(buf);
      fs.rm(log, { force: true }, () => {});
      proc = null; resolve(code);
    };
    proc.on('close', end);
    proc.on('error', () => end(16));
  });
}

// Línea de archivo con /BYTES /FP:  "\t    Archivo nuevo  \t\t  12345\tC:\ruta\archivo"  (las de "EXTRA" llevan *)
function parseLine(l) {
  const m = l.match(/^\s*(\*?)([^\t]*?)\s*\t\s*(\d+)\s*\t(.+)$/);
  if (!m) return null;
  return { extra: !!m[1] || /extra/i.test(m[2]), size: Number(m[3]), path: m[4].trim() };
}

async function analyze(opts) {
  const args = [...buildArgs(opts), '/L'];
  const copy = [], extra = [];
  let errors = 0;
  stopped = false;
  const code = await runRobocopy(args, (l) => {
    const f = parseLine(l);
    if (f) (f.extra ? extra : copy).push(f);
    else if (/ERROR \d+/i.test(l)) errors++;
  });
  if (stopped) return { cancelled: true };
  if (code >= 16) throw new Error('robocopy no pudo leer el origen o el destino.');
  const bytes = copy.reduce((a, f) => a + f.size, 0);
  return { copy: copy.length, bytes, extra: opts.mirror ? extra.length : 0, extraBytes: opts.mirror ? extra.reduce((a, f) => a + f.size, 0) : 0,
    sample: copy.slice(0, 300), extraSample: opts.mirror ? extra.slice(0, 300) : [], errors };
}

async function execute(opts, totalBytes, onProgress, logFile) {
  const args = buildArgs(opts);
  let done = 0, files = 0, deleted = 0; const errs = [];
  let last = 0;
  stopped = false;
  const log = [];
  const t0 = Date.now();
  const code = await runRobocopy(args, (l) => {
    log.push(l);
    const f = parseLine(l);
    if (f) { if (f.extra) deleted++; else { files++; done += f.size; } }
    else if (/ERROR \d+/i.test(l)) errs.push(l.trim());
    const now = Date.now();
    if (now - last > 400) { last = now; onProgress({ files, deleted, done, total: totalBytes, current: f ? f.path : '', secs: (now - t0) / 1000 }); }
  });
  try { fs.mkdirSync(path.dirname(logFile), { recursive: true }); fs.writeFileSync(logFile, log.join('\r\n'), 'utf8'); } catch { /* sin registro */ }
  // robocopy: 0-7 = bien (1 copió, 2 extras, 4 diferencias), 8 o más = hubo fallos
  return { code, ok: code < 8, cancelled: stopped, files, deleted, bytes: done, errors: errs.slice(0, 20), secs: (Date.now() - t0) / 1000, logFile };
}

function stop() {
  if (!proc) return false;
  stopped = true;
  spawn('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true });
  return true;
}

module.exports = { analyze, execute, stop };
