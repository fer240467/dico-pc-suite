'use strict';
// Archivos duplicados (por contenido: tamaño + SHA-256) y buscador de imágenes. Traído de DeepClean.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const env = (n) => process.env[n] || '';
let current = null; // { cancel: bool } de la búsqueda en curso

function cancel() { if (current) current.cancel = true; return !!current; }

// Carpetas que nunca se recorren y, si se pide, las del sistema.
function excludedDirs(root, excludeSystem) {
  const drive = path.parse(path.resolve(root)).root;
  const list = [path.join(drive, '$Recycle.Bin'), path.join(drive, 'System Volume Information'), path.join(drive, 'WindowsImageBackup')];
  if (excludeSystem) {
    list.push(env('WINDIR'), env('ProgramFiles'), env('ProgramFiles(x86)'), env('ProgramData'),
      path.join(env('LOCALAPPDATA'), 'Microsoft'), path.join(env('LOCALAPPDATA'), 'Packages'), path.join(env('LOCALAPPDATA'), 'Temp'),
      path.join(env('APPDATA'), 'Microsoft'));
  }
  // Si la persona eligió una carpeta que está dentro de una excluida, se respeta su elección.
  const r = path.resolve(root).replace(/[\\/]+$/, '').toLowerCase();
  return list.filter(Boolean).map((p) => p.replace(/[\\/]+$/, '').toLowerCase()).filter((e) => !(r === e || r.startsWith(e + '\\')));
}
const isExcluded = (full, ex) => { const l = full.toLowerCase(); return ex.some((e) => l === e || l.startsWith(e + '\\')); };

// Carpetas de programas y proyectos de programación: ahí los archivos repetidos son necesarios.
const PROGRAM_DIRS = new Set(['node_modules', '.gradle', '.android', '.nuget', '.npm', '.cache', '__pycache__', '.pnpm-store', '.pub-cache',
  '.git', '.svn', '.vs', '.vscode', '.idea', '.expo', '.dotnet', '.m2', '.cargo', '.rustup', '.conda',
  'bin', 'obj', 'build', 'intermediates', 'generated', 'site-packages', 'dist-packages', 'vendor', 'pods',
  'appdata', 'program files', 'program files (x86)', 'programdata', 'windows', '$recycle.bin', 'system volume information']);
const MARKER_FILES = new Set(['package.json', 'pyproject.toml', 'setup.py', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'cmakelists.txt',
  'cargo.toml', 'pubspec.yaml', 'go.mod', 'composer.json', 'androidmanifest.xml', 'pom.xml', 'gemfile']);
const USER_DIRS = new Set(['desktop', 'documents', 'pictures', 'escritorio', 'documentos', 'imágenes', 'downloads', 'descargas']);
const isProgramDirName = (n) => { const l = n.toLowerCase(); return PROGRAM_DIRS.has(l) || l.startsWith('drawable') || l.startsWith('mipmap'); };
function isProgramFolder(dir, entries) {
  if (entries.some((e) => e.isDirectory() && USER_DIRS.has(e.name.toLowerCase()))) return false;
  let binaries = 0;
  for (const e of entries) {
    const l = e.name.toLowerCase();
    if (e.isDirectory()) { if (l === '.git') return true; continue; }
    if (MARKER_FILES.has(l)) return true;
    const ext = path.extname(l);
    if (['.sln', '.csproj', '.vcxproj', '.asar', '.jar'].includes(ext)) return true;
    if (['.dll', '.so', '.pyd', '.node'].includes(ext)) binaries++;
  }
  return binaries >= 2;
}

// Recorre la carpeta sin seguir enlaces ni uniones. onFile(path, stat).
async function walk(root, { excludeSystem, skipPrograms, onFile, onDir, token }) {
  const ex = excludedDirs(root, excludeSystem);
  const stack = [path.resolve(root)];
  let dirs = 0;
  while (stack.length) {
    if (token.cancel) return;
    const dir = stack.pop();
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
    dirs++;
    if (skipPrograms && dirs > 1 && isProgramFolder(dir, entries)) continue;
    onDir && onDir(dir, dirs);
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (isExcluded(full, ex) || (skipPrograms && isProgramDirName(e.name))) continue;
        try { if ((await fs.promises.lstat(full)).isSymbolicLink()) continue; } catch { continue; }
        stack.push(full);
      } else if (e.isFile()) {
        let st; try { st = await fs.promises.stat(full); } catch { continue; }
        await onFile(full, st);
      }
    }
  }
}

function hashFile(file, limit = 0) {
  return new Promise((resolve) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file, limit ? { start: 0, end: limit - 1 } : {});
    s.on('data', (b) => h.update(b));
    s.on('error', () => resolve(null));
    s.on('end', () => resolve(h.digest('hex')));
  });
}

async function duplicates({ root, minKB = 50, excludeSystem = true, skipPrograms = true }, onProgress) {
  if (!root || !fs.existsSync(root)) throw new Error('Elige una unidad o carpeta que exista.');
  const token = current = { cancel: false };
  try {
    const bySize = new Map();
    let files = 0, last = 0;
    await walk(root, {
      excludeSystem, skipPrograms, token,
      onDir: (d) => { const now = Date.now(); if (now - last > 300) { last = now; onProgress({ text: `Revisando ${d}`, files }); } },
      onFile: (p, st) => {
        if (st.size < minKB * 1024 || st.size === 0) return;
        files++;
        const k = st.size; const arr = bySize.get(k); const f = { path: p, size: st.size, mtime: st.mtimeMs };
        if (arr) arr.push(f); else bySize.set(k, [f]);
      },
    });
    // Solo los de igual tamaño pueden ser iguales: primero una huella de los primeros 64 KB, después la completa.
    const cands = [...bySize.values()].filter((a) => a.length > 1);
    const total = cands.reduce((a, g) => a + g.length, 0);
    let done = 0;
    const groups = [];
    for (const g of cands) {
      if (token.cancel) break;
      const quick = new Map();
      for (const f of g) {
        done++;
        if (done % 20 === 0) onProgress({ text: `Comparando contenido ${done} de ${total}…`, files, pct: Math.round(100 * done / total) });
        const h = await hashFile(f.path, Math.min(f.size, 65536));
        if (!h) continue;
        (quick.get(h) || quick.set(h, []).get(h)).push(f);
      }
      for (const q of quick.values()) {
        if (q.length < 2) continue;
        const fullH = new Map();
        for (const f of q) {
          const h = f.size <= 65536 ? 'q' : await hashFile(f.path);
          if (!h) continue;
          (fullH.get(h) || fullH.set(h, []).get(h)).push(f);
        }
        for (const same of fullH.values()) if (same.length > 1) groups.push(same);
      }
    }
    groups.sort((a, b) => b[0].size * (b.length - 1) - a[0].size * (a.length - 1));
    return { groups, files, cancelled: token.cancel };
  } finally { current = null; }
}

// Alto y ancho leyendo solo el encabezado (para ocultar iconos de hasta 256x256).
async function imageSize(file) {
  let fd;
  try {
    fd = await fs.promises.open(file, 'r');
    const b = Buffer.alloc(65536);
    const { bytesRead } = await fd.read(b, 0, b.length, 0);
    if (b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
    if (b.toString('ascii', 0, 3) === 'GIF') return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
    if (b.toString('ascii', 0, 2) === 'BM') return { w: Math.abs(b.readInt32LE(18)), h: Math.abs(b.readInt32LE(22)) };
    if (b[0] === 0xff && b[1] === 0xd8) {
      let i = 2;
      while (i + 9 < bytesRead) {
        if (b[i] !== 0xff) { i++; continue; }
        const m = b[i + 1];
        if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
        i += 2 + b.readUInt16BE(i + 2);
      }
    }
    if (b.readUInt16LE(0) === 0 && b.readUInt16LE(2) === 1) return { w: b[6] || 256, h: b[7] || 256 }; // .ico
  } catch { /* ilegible */ } finally { if (fd) await fd.close().catch(() => {}); }
  return null;
}

async function images({ root, exts = [], excludeSystem = true, skipPrograms = true, max = 5000 }, onProgress) {
  if (!root || !fs.existsSync(root)) throw new Error('Elige una unidad o carpeta que exista.');
  const want = new Set(exts.map((e) => e.toLowerCase()));
  if (!want.size) throw new Error('Marca al menos un tipo de imagen.');
  const token = current = { cancel: false };
  const out = [];
  let last = 0, hidden = 0;
  try {
    await walk(root, {
      excludeSystem, skipPrograms, token,
      onDir: (d) => { const now = Date.now(); if (now - last > 300) { last = now; onProgress({ text: `Revisando ${d}`, files: out.length }); } },
      onFile: async (p, st) => {
        if (out.length >= max) { token.cancel = true; return; }
        if (!want.has(path.extname(p).toLowerCase())) return;
        if (skipPrograms) { const s = await imageSize(p); if (s && s.w <= 256 && s.h <= 256) { hidden++; return; } }
        out.push({ path: p, size: st.size, mtime: st.mtimeMs });
      },
    });
    out.sort((a, b) => b.mtime - a.mtime);
    return { images: out, hidden, limited: out.length >= max, cancelled: token.cancel && out.length < max };
  } finally { current = null; }
}

// Borra a la Papelera (trash = shell.trashItem) o del todo.
async function remove(paths, toTrash, trash, onProgress) {
  let ok = 0, freed = 0; const failed = [];
  for (const [i, p] of paths.entries()) {
    try {
      const st = await fs.promises.stat(p);
      if (!st.isFile()) throw new Error('no es un archivo');
      if (toTrash) await trash(p); else await fs.promises.rm(p, { force: true });
      ok++; freed += st.size;
    } catch (err) { failed.push({ path: p, error: err.message }); }
    if (i % 10 === 0) onProgress({ text: `Borrando ${i + 1} de ${paths.length}…`, step: i + 1, total: paths.length });
  }
  return { ok, freed, failed };
}

module.exports = { duplicates, images, remove, cancel };
