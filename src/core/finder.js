'use strict';
// Buscador en discos: arma un índice con los nombres de todos los archivos y carpetas de
// las unidades elegidas y después busca en ese índice en memoria (instantáneo, como
// Find and Run Robot / Everything). Solo lee: nunca cambia ni borra nada.
const fs = require('fs');
const path = require('path');

let dataDir = path.join(process.env.USERPROFILE || '.', 'Documents', 'LimpiadorDico');
const setDataDir = (d) => { dataDir = d; };
const idxDir = () => path.join(dataDir, 'buscador');

const SKIP = new Set(['$recycle.bin', 'system volume information', '$windows.~bt', '$windows.~ws',
  'winsxs', '$sysreset', 'recovery', 'config.msi']);

// letra -> { orig: string[], low: string, starts: Int32Array, dirs: Uint8Array, builtAt, count }
const mem = new Map();
let cancelled = false;

const fold = (s) => String(s).toLowerCase().replace(/[\u00c0-\u024f]/g, (c) => c.normalize('NFD')[0]);
const letterOf = (d) => String(d).trim().slice(0, 1).toUpperCase();

function pack(list, dirsArr, builtAt) {
  const starts = new Int32Array(list.length);
  let pos = 0;
  for (let i = 0; i < list.length; i++) { starts[i] = pos; pos += list[i].length + 1; }
  return { orig: list, low: fold(list.join('\n')) + '\n', starts, dirs: Uint8Array.from(dirsArr), builtAt, count: list.length };
}

async function save(L, list, dirsArr, builtAt) {
  await fs.promises.mkdir(idxDir(), { recursive: true });
  const body = list.map((p, i) => (dirsArr[i] ? 'D' : 'F') + p).join('\n');
  await fs.promises.writeFile(path.join(idxDir(), `${L}.idx`), body, 'utf8');
  await fs.promises.writeFile(path.join(idxDir(), `${L}.json`), JSON.stringify({ builtAt, count: list.length }));
}

function loadFromDisk(L) {
  if (mem.has(L)) return mem.get(L);
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(idxDir(), `${L}.json`), 'utf8'));
    const raw = fs.readFileSync(path.join(idxDir(), `${L}.idx`), 'utf8');
    const lines = raw ? raw.split('\n') : [];
    const list = new Array(lines.length), dirsArr = new Array(lines.length);
    for (let i = 0; i < lines.length; i++) { dirsArr[i] = lines[i][0] === 'D' ? 1 : 0; list[i] = lines[i].slice(1); }
    const e = pack(list, dirsArr, meta.builtAt);
    mem.set(L, e);
    return e;
  } catch { return null; }
}

function status() {
  const out = {};
  for (const L of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
    const e = mem.get(L);
    if (e) { out[L] = { builtAt: e.builtAt, count: e.count }; continue; }
    try { out[L] = JSON.parse(fs.readFileSync(path.join(idxDir(), `${L}.json`), 'utf8')); } catch { /* sin índice */ }
  }
  return out;
}

async function buildOne(L, onProgress) {
  const root = `${L}:\\`;
  const list = [], dirsArr = [];
  const stack = [root];
  let nDirs = 0, last = 0;
  while (stack.length) {
    if (cancelled) throw new Error('Cancelado');
    const cur = stack.pop();
    let entries;
    try { entries = await fs.promises.readdir(cur, { withFileTypes: true }); } catch { continue; }
    nDirs++;
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const full = cur.endsWith('\\') ? cur + e.name : cur + '\\' + e.name;
      if (e.isDirectory()) {
        if (SKIP.has(e.name.toLowerCase())) continue;
        list.push(full); dirsArr.push(1); stack.push(full);
      } else if (e.isFile()) { list.push(full); dirsArr.push(0); }
    }
    const now = Date.now();
    if (onProgress && now - last > 300) { last = now; onProgress({ drive: L, items: list.length, dirs: nDirs, current: cur }); }
  }
  const builtAt = new Date().toISOString();
  mem.set(L, pack(list, dirsArr, builtAt));
  await save(L, list, dirsArr, builtAt);
  return { drive: L, count: list.length, builtAt };
}

async function build(drives, onProgress) {
  cancelled = false;
  const res = [];
  for (const d of drives) res.push(await buildOne(letterOf(d), onProgress));
  return res;
}
const cancel = () => { cancelled = true; };

const TYPES = {
  img: /\.(jpe?g|png|gif|bmp|webp|heic|tiff?|raw|cr2|nef|svg|ico)$/,
  video: /\.(mp4|mkv|avi|mov|wmv|flv|webm|mpe?g|m4v|3gp|ts)$/,
  audio: /\.(mp3|wav|flac|aac|ogg|m4a|wma|opus)$/,
  doc: /\.(pdf|docx?|xlsx?|pptx?|txt|rtf|odt|ods|csv|md)$/,
  app: /\.(exe|msi|bat|cmd|lnk|apk)$/,
  zip: /\.(zip|rar|7z|tar|gz|iso)$/,
};

function lineOf(starts, pos) {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= pos) lo = mid; else hi = mid - 1; }
  return lo;
}

async function search(query, drives, { type = 'all', limit = 300 } = {}) {
  // El * se toma como "cualquier cosa": "a*.pdf" = "a .pdf"
  const raw = fold(query || '').split(/\s+/).filter(Boolean);
  const nameOnly = [], exact = [];
  raw.filter((t) => t.includes('*')).forEach((t) => t.split('*').forEach((x) => { if (x && !x.startsWith('.')) nameOnly.push(x); }));
  let tokens = raw.join(' ').replace(/\*/g, ' ').split(/\s+/).filter(Boolean);
  // "a.pdf", "factura.pdf", "setup.exe": la parte de antes va en el NOMBRE del archivo y la de después es la extensión
  tokens = tokens.flatMap((t) => {
    const m = /^([^.\\][^\\]*)\.([a-z][a-z0-9]{0,6})$/.exec(t);
    if (!m) return [t];
    exact.push(t); nameOnly.push(m[1]);
    return [m[1], '.' + m[2]];
  });
  // ".pdf", "*.pdf" o "*.exe" escritos en la búsqueda = filtro por extensión
  const typed = tokens.filter((t) => /^\*?\.[a-z0-9]{1,10}$/.test(t)).map((t) => t.replace(/^\*?\./, ''));
  if (typed.length) {
    tokens = tokens.filter((t) => !/^\*?\.[a-z0-9]{1,10}$/.test(t));
    const prev = String(type).startsWith('ext:') ? type.slice(4) : '';
    type = 'ext:' + [prev, ...typed].filter(Boolean).join(',');
  }
  if (!tokens.length && (!type || type === 'all')) return { results: [], total: 0, ms: 0 };
  const t0 = Date.now();
  // Sin palabras pero con filtro: lista todo lo de ese tipo (ej: todos los .pdf)
  const lead = tokens.length ? [...tokens].sort((a, b) => b.length - a.length)[0] : '\\';
  // "ext:pdf" o "ext:doc,docx" filtra por extensión exacta
  let extRe = null;
  if (String(type).startsWith('ext:')) {
    const exts = type.slice(4).toLowerCase().split(/[,\s]+/).map((x) => x.replace(/^\./, '').replace(/[^a-z0-9]/g, '')).filter(Boolean);
    if (exts.length) extRe = new RegExp(`\\.(${exts.join('|')})$`);
  }
  const cands = [];
  const CAP = 5000;
  for (const d of drives) {
    const e = loadFromDisk(letterOf(d));
    if (!e) continue;
    let pos = 0, lastLine = -1;
    while (cands.length < CAP) {
      pos = e.low.indexOf(lead, pos);
      if (pos < 0) break;
      const li = lineOf(e.starts, pos);
      pos = (li + 1 < e.starts.length ? e.starts[li + 1] : e.low.length);  // saltar al renglón siguiente
      if (li === lastLine) continue;
      lastLine = li;
      const start = e.starts[li], end = start + e.orig[li].length;
      const line = e.low.slice(start, end);
      if (!tokens.every((t) => line.includes(t))) continue;
      const isDir = !!e.dirs[li];
      if (type === 'dir' && !isDir) continue;
      if (extRe && (isDir || !extRe.test(line))) continue;
      if (!extRe && type !== 'all' && type !== 'dir' && (isDir || !(TYPES[type] && TYPES[type].test(line)))) continue;
      const name = line.slice(line.lastIndexOf('\\') + 1);
      if (nameOnly.length && !nameOnly.every((t) => name.includes(t))) continue;
      let score = 0;
      if (exact.includes(name)) score += 80;               // nombre exacto, ej: "a.pdf"
      else if (exact.some((t) => name.endsWith(t))) score += 25;
      if (tokens.every((t) => name.includes(t))) score += 50;
      if (name.startsWith(tokens[0])) score += 30;
      if (name === tokens.join(' ')) score += 40;
      score -= Math.min(20, line.split('\\').length);          // menos profundo = más arriba
      if (/\\(appdata|windows|program files|programdata|\$)/.test(line)) score -= 15;
      cands.push({ path: e.orig[li], isDir, score });
    }
  }
  cands.sort((a, b) => b.score - a.score || a.path.length - b.path.length);
  const top = cands.slice(0, limit);
  await Promise.all(top.map(async (r) => {
    try { const st = await fs.promises.stat(r.path); r.size = st.size; r.mtime = st.mtimeMs; } catch { r.missing = true; }
  }));
  return { results: top, total: cands.length, capped: cands.length >= CAP, ms: Date.now() - t0 };
}

module.exports = { setDataDir, status, build, cancel, search };
