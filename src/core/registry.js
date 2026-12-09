'use strict';
// Restos de programas: escaneo (PowerShell, solo lectura), limpieza con respaldo .reg / copia de carpetas, y deshacer.
const fs = require('fs');
const path = require('path');
const { powershell, run } = require('./fsutil');

const PS_DIR = path.join(__dirname, '..', 'ps').replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked');
let dataDir = path.join(process.env.USERPROFILE || '.', 'Documents', 'LimpiadorDico');
const setDataDir = (d) => { dataDir = d; };
const backupsDir = () => path.join(dataDir, 'Respaldos');

let lastScan = new Map();

const CATEGORIES = {
  folder: 'Carpetas de programas desinstalados',
  uninstall: 'Programas desinstalados que siguen en la lista',
  leftover: 'Restos de programas en el registro',
  apppaths: 'Rutas de aplicación rotas',
  startup: 'Elementos de inicio rotos',
  shareddlls: 'Archivos compartidos inexistentes',
  openwith: "Entradas 'Abrir con' rotas",
  history: 'Historial de programas eliminados',
  installer: 'Carpetas de instalador inexistentes',
};

function parseJson(out, err = '') {
  const s = out.replace(/^\uFEFF/, '');
  const start = s.indexOf('[');
  if (start < 0) throw new Error((err || s).trim().split(/\r?\n/).slice(0, 4).join(' ') || 'PowerShell no devolvió datos');
  return JSON.parse(s.slice(start));
}

// Si falta un script (por ejemplo, porque el antivirus lo puso en cuarentena) se avisa claro.
function psScript(name) {
  const file = path.join(PS_DIR, name);
  if (!fs.existsSync(file)) throw new Error(`Falta el archivo ${name}. Suele pasar cuando el antivirus lo pone en cuarentena: revisa el Historial de protección de Seguridad de Windows y reinstala Dico PC Suite.`);
  return file;
}

function writeNeverTouch(list) {
  const file = path.join(dataDir, 'claves-protegidas.json');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(list || []), 'utf8');
  return file;
}

const PASOS = ['Programas instalados y servicios', 'Programas desinstalados en la lista', 'Rutas de aplicación', 'Elementos de inicio',
  'Archivos compartidos', "Entradas 'Abrir con'", 'Historial de compatibilidad', 'Carpetas de instalador', 'Restos en el registro',
  'Carpetas de programas desinstalados', 'Preparando la lista'];

// Igual que powershell(), pero va leyendo el avance ("PROG|n") que el script escribe en la salida de errores.
function psWithProgress(args, onStep, timeout) {
  const { spawn } = require('child_process');
  return new Promise((resolve) => {
    const p = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args], { windowsHide: true });
    const out = [], err = [];
    let buf = '';
    const timer = setTimeout(() => { try { p.kill(); } catch { /* ya terminó */ } }, timeout);
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => {
      buf += d.toString('utf8');
      const lines = buf.split(/\r?\n/); buf = lines.pop();
      for (const l of lines) { const m = /^PROG\|(\d+)/.exec(l.trim()); if (m) onStep(Number(m[1])); else err.push(l); }
    });
    p.on('close', (code) => { clearTimeout(timer); resolve({ code: code == null ? 1 : code, stdout: Buffer.concat(out).toString('utf8'), stderr: err.join('\n') }); });
    p.on('error', (e) => { clearTimeout(timer); resolve({ code: 1, stdout: '', stderr: e.message }); });
  });
}

async function scan(settings = {}, onProgress = () => {}) {
  const t0 = Date.now();
  const LIMITE = 6 * 60 * 1000; // en PCs muy cargadas no se queda colgado para siempre
  const total = PASOS.length;
  onProgress({ group: 'registry', step: 0, total, text: 'Empezando…' });
  const r = await psWithProgress(['-File', psScript('registry-scan.ps1'), '-NeverTouchFile', writeNeverTouch(settings.registryNeverTouch)],
    (n) => onProgress({ group: 'registry', step: Math.min(n + 1, total), total, text: PASOS[Math.min(n, total - 1)] }), LIMITE);
  if (r.code !== 0 && Date.now() - t0 >= LIMITE - 1000) throw new Error('La revisión del registro tardó más de 6 minutos y se canceló. El resto del análisis sí está listo.');
  const items = parseJson(r.stdout, r.stderr);
  lastScan = new Map(items.map((i) => [i.id, i]));
  const order = Object.keys(CATEGORIES);
  return items
    .map((i) => ({ ...i, catName: CATEGORIES[i.cat] || i.cat, default: i.confidence !== 'baja' }))
    .sort((a, b) => order.indexOf(a.cat) - order.indexOf(b.cat));
}

function stamp() {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

async function moveDir(from, to) {
  try { await fs.promises.rename(from, to); }
  catch (err) {
    if (err.code !== 'EXDEV') throw err;
    await fs.promises.cp(from, to, { recursive: true });
    await fs.promises.rm(from, { recursive: true, force: true });
  }
}

async function createRestorePoint() {
  const r = await powershell(['-Command', "Checkpoint-Computer -Description 'Limpiador Dico' -RestorePointType MODIFY_SETTINGS -ErrorAction Stop"]);
  return r.code === 0;
}

async function clean(ids, settings = {}) {
  const items = ids.map((id) => lastScan.get(id)).filter(Boolean);
  if (!items.length) return { deleted: 0, failed: 0, backupDir: null };
  const restorePoint = settings.restorePoint !== false ? await createRestorePoint() : null;
  const dir = path.join(backupsDir(), `registro-${stamp()}`);
  fs.mkdirSync(dir, { recursive: true });
  const errors = [];
  let deleted = 0;

  // Carpetas: se mueven al respaldo (no se borran) para poder deshacer.
  const folders = items.filter((i) => i.cat === 'folder');
  const moved = [];
  for (const [n, it] of folders.entries()) {
    const dest = path.join(dir, 'carpetas', `${String(n + 1).padStart(3, '0')}_${path.basename(it.key)}`);
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      await moveDir(it.key, dest);
      moved.push({ from: it.key, to: dest });
      deleted++;
    } catch (err) { errors.push({ id: it.id, error: `${it.key}: ${err.code === 'EBUSY' || err.code === 'EPERM' ? 'en uso o sin permiso' : err.message}` }); }
  }
  if (moved.length) fs.writeFileSync(path.join(dir, 'carpetas.json'), JSON.stringify(moved, null, 2), 'utf8');

  const regItems = items.filter((i) => i.cat !== 'folder');
  if (regItems.length) {
    const itemsFile = path.join(dir, 'pendientes.json');
    fs.writeFileSync(itemsFile, JSON.stringify(regItems), 'utf8');
    const r = await powershell(['-File', psScript('registry-clean.ps1'), '-ItemsFile', itemsFile, '-BackupDir', dir,
      '-NeverTouchFile', writeNeverTouch(settings.registryNeverTouch)]);
    fs.rmSync(itemsFile, { force: true });
    const results = parseJson(r.stdout, r.stderr);
    for (const x of results) if (x.ok) deleted++; else errors.push(x);
  } else {
    fs.writeFileSync(path.join(dir, 'elementos.json'), JSON.stringify(items, null, 2), 'utf8');
  }
  lastScan = new Map();
  return { deleted, failed: errors.length, errors: errors.slice(0, 20), backupDir: dir, restorePoint };
}

function listBackups() {
  const root = backupsDir();
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const dir = path.join(root, d.name);
      const files = fs.readdirSync(dir);
      const regs = files.filter((f) => f.toLowerCase().endsWith('.reg'));
      let folders = 0;
      try { folders = JSON.parse(fs.readFileSync(path.join(dir, 'carpetas.json'), 'utf8')).length; } catch { /* sin carpetas */ }
      let regCount = regs.length;
      try { regCount = JSON.parse(fs.readFileSync(path.join(dir, 'elementos.json'), 'utf8').replace(/^\uFEFF/, '')).filter((i) => i.cat !== 'folder').length; } catch { /* respaldo de privacidad */ }
      const count = regCount + folders;
      return { name: d.name, dir, files: regs.length + folders, count, folders };
    })
    .filter((b) => b.files > 0)
    .sort((a, b) => b.name.localeCompare(a.name));
}

function checkDir(dir) {
  if (!path.resolve(dir).startsWith(path.resolve(backupsDir()) + path.sep)) throw new Error('Carpeta de respaldo no válida');
}

async function restore(dir) {
  checkDir(dir);
  let ok = 0, failed = 0;
  for (const f of fs.readdirSync(dir).filter((x) => x.toLowerCase().endsWith('.reg')).sort()) {
    const r = await run('reg.exe', ['import', path.join(dir, f)]);
    if (r.code === 0) ok++; else failed++;
  }
  let moved = [];
  try { moved = JSON.parse(fs.readFileSync(path.join(dir, 'carpetas.json'), 'utf8')); } catch { /* sin carpetas */ }
  const left = [];
  for (const m of moved) {
    try {
      if (fs.existsSync(m.from)) throw new Error('ya existe');
      fs.mkdirSync(path.dirname(m.from), { recursive: true });
      await moveDir(m.to, m.from); ok++;
    } catch { failed++; left.push(m); }
  }
  if (moved.length) fs.writeFileSync(path.join(dir, 'carpetas.json'), JSON.stringify(left, null, 2), 'utf8');
  return { ok, failed };
}

async function removeBackup(dir) {
  checkDir(dir);
  await fs.promises.rm(dir, { recursive: true, force: true });
  return true;
}

module.exports = { scan, clean, listBackups, restore, removeBackup, setDataDir, createRestorePoint, CATEGORIES };
