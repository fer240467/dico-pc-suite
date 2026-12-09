'use strict';
// Desbloquear archivos: averigua qué programa tiene trabado un archivo o carpeta (ps\unlock-scan.ps1)
// y, si el usuario lo confirma, cierra ese programa. Nunca borra nada: eso lo hace la Papelera desde la interfaz.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { powershell, run } = require('./fsutil');

const PS_DIR = path.join(__dirname, '..', 'ps').replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked');
// Tipos del Administrador de reinicio de Windows
const T = { UNKNOWN: 0, WINDOW: 1, OTHER_WINDOW: 2, SERVICE: 3, EXPLORER: 4, CONSOLE: 5, CRITICAL: 1000 };
// Procesos que no se cierran nunca: cerrarlos cuelga o reinicia Windows
const NEVER = new Set(['system', 'smss.exe', 'csrss.exe', 'wininit.exe', 'winlogon.exe', 'services.exe', 'lsass.exe', 'svchost.exe',
  'dwm.exe', 'fontdrvhost.exe', 'registry', 'memcompression', 'msmpeng.exe', 'avp.exe', 'avpui.exe']);
let lastScan = new Map();

function parseJson(out) {
  const s = out.replace(/^﻿/, '');
  const start = s.indexOf('{');
  if (start < 0) throw new Error(s.trim() || 'PowerShell no devolvió datos');
  return JSON.parse(s.slice(start));
}

// Cómo se puede liberar cada programa
function kind(p) {
  const n = (p.name || '').toLowerCase();
  if (p.pid === process.pid || p.pid === process.ppid || /^dico/.test(n) || n === 'electron.exe') return 'self';
  if (p.type === T.CRITICAL || p.pid <= 4 || NEVER.has(n)) return 'system';
  if (p.type === T.SERVICE || p.service) return 'service';
  if (p.type === T.EXPLORER || n === 'explorer.exe') return 'explorer';
  return 'app';
}

async function scan(target) {
  const full = path.resolve(String(target || ''));
  if (!fs.existsSync(full)) throw new Error('No se encontró el archivo o la carpeta.');
  if (/^[a-z]:\\?$/i.test(full)) throw new Error('Elige un archivo o una carpeta, no un disco entero.');
  const tmp = path.join(os.tmpdir(), `dico-desbloquear-${process.pid}.txt`);
  fs.writeFileSync(tmp, full, 'utf8');
  try {
    const r = parseJson((await powershell(['-File', path.join(PS_DIR, 'unlock-scan.ps1'), '-PathFile', tmp], { timeout: 120000 })).stdout);
    if (!r.ok) throw new Error(r.error === 'notfound' ? 'No se encontró el archivo o la carpeta.' : `No se pudo revisar: ${r.error}`);
    r.procs = (r.procs || []).map((p) => ({ ...p, kind: kind(p) }));
    lastScan = new Map(r.procs.map((p) => [p.pid, p]));
    return r;
  } finally { fs.rmSync(tmp, { force: true }); }
}

const alive = async (pid) => /^"/m.test((await run('tasklist.exe', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'])).stdout);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Cierra los programas elegidos. Primero les pide que se cierren (como la X de la ventana);
// si no responden en unos segundos, los cierra a la fuerza. El Explorador se vuelve a abrir solo.
async function close(pids) {
  const out = [];
  for (const pid of pids || []) {
    const p = lastScan.get(Number(pid));
    if (!p) { out.push({ pid, ok: false, error: 'Vuelve a revisar el archivo.' }); continue; }
    const label = p.app || p.name || `PID ${p.pid}`;
    if (p.kind !== 'app' && p.kind !== 'explorer') { out.push({ pid, label, ok: false, error: 'No se cierra desde Dico. Reinicia el PC para liberarlo.' }); continue; }
    if (p.kind === 'explorer') {
      await run('taskkill.exe', ['/PID', String(p.pid), '/F']);
      await sleep(1500);
      await run('cmd.exe', ['/c', 'start', '', 'explorer.exe']);
      out.push({ pid, label, ok: true, explorer: true });
      continue;
    }
    await run('taskkill.exe', ['/PID', String(p.pid)]);
    for (let i = 0; i < 8 && await alive(p.pid); i++) await sleep(500);
    if (await alive(p.pid)) {
      await run('taskkill.exe', ['/PID', String(p.pid), '/F']);
      await sleep(800);
    }
    const still = await alive(p.pid);
    out.push({ pid, label, ok: !still, error: still ? 'No se pudo cerrar (puede necesitar permisos de administrador).' : null });
  }
  return out;
}

function info(pids) { return (pids || []).map((pid) => lastScan.get(Number(pid))).filter(Boolean); }

module.exports = { scan, close, info };
