'use strict';
// Utilidades de sistema de archivos: recorrer, medir y borrar sin romper nada.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const env = (name, fallback = '') => process.env[name] || fallback;

const P = {
  temp: () => env('TEMP', path.join(env('LOCALAPPDATA'), 'Temp')),
  win: () => env('WINDIR', 'C:\\Windows'),
  local: () => env('LOCALAPPDATA'),
  roaming: () => env('APPDATA'),
  progData: () => env('PROGRAMDATA', 'C:\\ProgramData'),
  home: () => env('USERPROFILE'),
};

function exists(p) {
  try { fs.accessSync(p); return true; } catch { return false; }
}

// Recorre `dir` y devuelve [{path,size,mtime}]. No sigue enlaces simbólicos ni uniones
// (evita salir de la carpeta y borrar cosas ajenas).
async function walk(dir, { recursive = true, match = null, minAgeMs = 0, limit = 500000, skip = null, onDir = null } = {}) {
  const out = [];
  const now = Date.now();
  const stack = [dir];
  while (stack.length && out.length < limit) {
    const cur = stack.pop();
    let entries;
    if (onDir) onDir(cur);
    try { entries = await fs.promises.readdir(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const full = path.join(cur, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        let st;
        try { st = await fs.promises.lstat(full); } catch { continue; }
        if (st.isSymbolicLink()) continue;
        if (recursive && !(skip && skip(full, true))) stack.push(full);
        continue;
      }
      if (!e.isFile()) continue;
      if (match && !match.test(e.name)) continue;
      if (skip && skip(full, false)) continue;
      let st;
      try { st = await fs.promises.lstat(full); } catch { continue; }
      if (minAgeMs && now - st.mtimeMs < minAgeMs) continue;
      out.push({ path: full, size: st.size, mtime: st.mtimeMs });
    }
  }
  return out;
}

async function statFile(p) {
  try {
    const st = await fs.promises.lstat(p);
    if (!st.isFile()) return null;
    return { path: p, size: st.size, mtime: st.mtimeMs };
  } catch { return null; }
}

// Borra una lista de archivos uno a uno. Los que están en uso se cuentan como omitidos.
async function deleteFiles(files, onProgress) {
  let deleted = 0, freed = 0, skipped = 0;
  const log = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    try {
      try {
        await fs.promises.rm(f.path, { force: true });
      } catch (err) {
        if (err.code !== 'EPERM') throw err;
        await fs.promises.chmod(f.path, 0o666); // archivos de solo lectura
        await fs.promises.rm(f.path, { force: true });
      }
      if (exists(f.path)) throw new Error('sigue existiendo');
      deleted++; freed += f.size || 0;
      log.push(`BORRADO   ${f.path}`);
    } catch (err) {
      skipped++;
      log.push(`OMITIDO   ${f.path}  (${err.code || err.message})`);
    }
    if (onProgress && i % 50 === 0) onProgress(i + 1, files.length);
  }
  return { deleted, freed, skipped, log };
}

// Borra carpetas vacías debajo de `root` (nunca `root` en sí).
async function pruneEmptyDirs(root) {
  async function rec(dir) {
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return false; }
    let empty = true;
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory() && !e.isSymbolicLink()) {
        if (!(await rec(full))) empty = false;
      } else empty = false;
    }
    if (empty && dir !== root) {
      try { await fs.promises.rmdir(dir); return true; } catch { return false; }
    }
    return empty;
  }
  await rec(root);
}

function run(file, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function powershell(args, opts) {
  return run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args], opts);
}

module.exports = { P, exists, walk, statFile, deleteFiles, pruneEmptyDirs, run, powershell };
