'use strict';
// Motor de reglas: convierte las reglas JSON en listas concretas de archivos.
const fs = require('fs');
const path = require('path');
const { walk, run } = require('./fsutil');

const DAY = 24 * 3600 * 1000;

function expandEnv(str) {
  return str.replace(/%([^%]+)%/g, (m, name) => {
    const key = Object.keys(process.env).find((k) => k.toLowerCase() === name.toLowerCase());
    return key ? process.env[key] : m;
  });
}

function wildcardToRegex(pattern) {
  const parts = String(pattern || '*').split(';').map((p) =>
    p.trim().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.'));
  return new RegExp(`^(?:${parts.join('|')})$`, 'i');
}

// Expande comodines en carpetas: "C:\Users\x\User Data\*\Cache" -> carpetas reales existentes.
async function globDirs(pattern) {
  const expanded = expandEnv(pattern);
  if (/%[^%]+%/.test(expanded)) return []; // variable sin definir: no adivinar
  const segs = expanded.split(/[\\/]+/).filter(Boolean);
  let current = [segs[0].endsWith(':') ? segs[0] + '\\' : segs[0]];
  for (const seg of segs.slice(1)) {
    const next = [];
    for (const base of current) {
      if (seg.includes('*') || seg.includes('?')) {
        const re = wildcardToRegex(seg);
        let entries = [];
        try { entries = await fs.promises.readdir(base, { withFileTypes: true }); } catch { continue; }
        for (const e of entries) if (e.isDirectory() && !e.isSymbolicLink() && re.test(e.name)) next.push(path.join(base, e.name));
      } else {
        next.push(path.join(base, seg));
      }
    }
    current = next;
  }
  const out = [];
  for (const d of current) {
    try { const st = await fs.promises.lstat(d); if (st.isDirectory() && !st.isSymbolicLink()) out.push(d); } catch { /* no existe */ }
  }
  return out;
}

// Exclusiones: "?:/system volume information/" (carpeta) o "*.~enc" (archivo).
// Devuelve una función (ruta, esCarpeta) => true si hay que saltarla.
function buildExcluder(patterns) {
  const dirRes = [], fileRes = [];
  for (const raw of patterns || []) {
    const p = expandEnv(String(raw).trim()).replace(/\\/g, '/').toLowerCase();
    if (!p || /%[^%]+%/.test(p)) continue;
    const body = p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '[^/]');
    if (p.endsWith('/')) dirRes.push(new RegExp('^' + body)); else fileRes.push(new RegExp('^' + body + '$'));
  }
  return (full, isDir) => {
    const n = full.replace(/\\/g, '/').toLowerCase() + (isDir ? '/' : '');
    if (dirRes.some((r) => r.test(n))) return true;
    if (isDir) return false;
    if (dirRes.some((r) => r.test(n.slice(0, n.lastIndexOf('/') + 1)))) return true;
    return fileRes.some((r) => r.test(n) || r.test(n.slice(n.lastIndexOf('/') + 1)));
  };
}

// Escanea los objetivos de una regla. Devuelve archivos únicos y las carpetas revisadas.
async function scanTargets(targets, { minAgeDays = 0, skip = null } = {}) {
  const files = new Map();
  const locations = [];
  for (const t of targets || []) {
    const dirs = await globDirs(t.path);
    const match = t.pattern ? wildcardToRegex(t.pattern) : null;
    for (const dir of dirs) {
      const found = await walk(dir, { recursive: t.recursive !== false, match, minAgeMs: minAgeDays * DAY, skip });
      if (found.length) locations.push({ dir, count: found.length, size: found.reduce((a, f) => a + f.size, 0) });
      for (const f of found) files.set(f.path.toLowerCase(), f);
    }
  }
  const list = [...files.values()].sort((a, b) => b.size - a.size);
  return { files: list, locations, count: list.length, size: list.reduce((a, f) => a + f.size, 0) };
}

// Las raíces donde, tras borrar, se eliminan carpetas vacías.
async function pruneRoots(targets) {
  const roots = [];
  for (const t of targets || []) if (t.recursive !== false) roots.push(...(await globDirs(t.path)));
  return roots;
}

async function runningProcesses() {
  const r = await run('tasklist.exe', ['/FO', 'CSV', '/NH']);
  const set = new Set();
  for (const line of r.stdout.split(/\r?\n/)) {
    const m = line.match(/^"([^"]+)"/);
    if (m) set.add(m[1].toLowerCase());
  }
  return set;
}

// Cuenta los valores de una clave del registro (para mostrar cuántos rastros hay).
async function countRegValues(key) {
  const r = await run('reg.exe', ['query', key, '/s']);
  if (r.code !== 0) return 0;
  return r.stdout.split(/\r?\n/).filter((l) => /\sREG_[A-Z_]+\s/.test(l) && !/^\s*\(/.test(l.trim())).length;
}

module.exports = { buildExcluder, expandEnv, wildcardToRegex, globDirs, scanTargets, pruneRoots, runningProcesses, countRegValues, DAY };
