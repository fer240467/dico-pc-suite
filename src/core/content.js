'use strict';
// Busca palabras DENTRO de los archivos: textos, PDF, Word, Excel, PowerPoint y LibreOffice.
// Corre en su propio proceso de trabajo (content-worker.js): cancelar = cerrarlo. Solo lee, nunca cambia nada.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { pathToFileURL } = require('url');

const MB = 1024 * 1024;
const TEXT = 'txt log md csv tsv json xml html htm ini cfg conf yml yaml srt vtt sql js ts jsx tsx css py java c h cpp cs go php rb sh bat cmd ps1 reg vbs lua nfo tex eml ics vcf url'.split(' ');
const ZIPDOC = 'docx docm dotx xlsx xlsm pptx pptm ppsx odt ods odp'.split(' ');
const OLD = 'doc xls ppt'.split(' ');
const LIMIT = new Map([
  ...TEXT.map((e) => [e, 30 * MB]), ...ZIPDOC.map((e) => [e, 150 * MB]), ...OLD.map((e) => [e, 100 * MB]),
  ['rtf', 50 * MB], ['pdf', 200 * MB],
]);
const DOCS = new Set(['pdf', 'txt', 'rtf', 'csv', 'md', ...ZIPDOC, ...OLD]);

// En una búsqueda general se saltean las carpetas de Windows, de programas y de proyectos
const SKIP_DIR = new Set(['$recycle.bin', 'system volume information', '$windows.~bt', '$windows.~ws', '$sysreset',
  'windows', 'windows.old', 'program files', 'program files (x86)', 'programdata', 'appdata', 'recovery', 'config.msi', 'node_modules', '.git']);

const extOf = (p) => path.extname(p).slice(1).toLowerCase();

// Minúsculas y sin acentos, SIN cambiar el largo (así la posición encontrada sirve en el texto original)
function fold(s) {
  return s.replace(/[À-ɏ]/g, (c) => c.normalize('NFD')[0]).toLowerCase();
}
const tidy = (s) => s.normalize('NFC').replace(/\s+/g, ' ');

// "factura antel" = las dos palabras, en cualquier parte; con comillas = la frase exacta; ".pdf" = solo esa extensión
function parse(query) {
  const terms = [], exts = [];
  const re = /"([^"]+)"|(\S+)/g;
  let m;
  while ((m = re.exec(String(query || '')))) {
    const word = m[2];
    if (word && /^\*?\.[a-z0-9]{1,10}$/i.test(word)) { exts.push(word.replace(/^\*?\./, '').toLowerCase()); continue; }
    const t = fold(tidy(m[1] || word.replace(/["*]/g, ''))).trim();
    if (t) terms.push(t);
  }
  return { terms: [...new Set(terms)], exts };
}

// Qué extensiones se van a leer según el filtro elegido en pantalla
function wanted(type, typed) {
  let list = [...LIMIT.keys()];
  if (type === 'doc') list = list.filter((e) => DOCS.has(e));
  else if (String(type).startsWith('ext:')) {
    const want = type.slice(4).toLowerCase().split(/[,\s]+/).map((x) => x.replace(/^[*.]+/, ''));
    list = list.filter((e) => want.includes(e));
  } else if (type && type !== 'all') list = [];
  if (typed.length) list = list.filter((e) => typed.includes(e));
  return new Set(list);
}

// ---------- Lectores ----------
function decodeText(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.toString('utf16le', 2);
  if (buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2, buf.length - (buf.length % 2))).swap16().toString('utf16le');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder('windows-1252').decode(buf); }
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú',
  ntilde: 'ñ', uuml: 'ü', Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', Ntilde: 'Ñ', Uuml: 'Ü' };
function unent(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e) => {
    if (e[0] !== '#') return ENT[e] || all;
    const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
  });
}

// Lector mínimo de ZIP (docx, xlsx, pptx y odt son ZIP con XML adentro)
function zipEntries(buf) {
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('No es un documento válido');
  const out = new Map();
  let p = buf.readUInt32LE(end + 16);
  for (let n = buf.readUInt16LE(end + 10); n > 0 && buf.readUInt32LE(p) === 0x02014b50; n--) {
    const len = buf.readUInt16LE(p + 28);
    out.set(buf.toString('utf8', p + 46, p + 46 + len), { method: buf.readUInt16LE(p + 10), size: buf.readUInt32LE(p + 20), at: buf.readUInt32LE(p + 42) });
    p += 46 + len + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return out;
}
function zipRead(buf, e) {
  const from = e.at + 30 + buf.readUInt16LE(e.at + 26) + buf.readUInt16LE(e.at + 28);
  const raw = buf.subarray(from, from + e.size);
  return (e.method === 0 ? raw : zlib.inflateRawSync(raw, { maxOutputLength: 200 * MB })).toString('utf8');
}
const PARTS = [
  /^word\/(document|footnotes|endnotes|comments|header\d*|footer\d*)\.xml$/,
  /^ppt\/(slides|notesSlides)\/[^/]+\.xml$/,
  /^xl\/(sharedStrings\.xml|worksheets\/[^/]+\.xml|comments[^/]*\.xml)$/,
  /^content\.xml$/,
];
function zipText(buf) {
  const out = [];
  for (const [name, e] of zipEntries(buf)) {
    if (!PARTS.some((re) => re.test(name))) continue;
    let x = zipRead(buf, e);
    if (name.startsWith('xl/worksheets/')) {
      // t="s" es solo un número que apunta a sharedStrings.xml: se saltea
      x = x.replace(/<c\s[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g, (c) => (/^<c\s[^>]*\bt="s"/.test(c) ? ' ' : c.replace(/<f[\s>][\s\S]*?<\/f>/g, '') + ' '));
    }
    // Word parte las palabras en pedazos: solo se separa donde termina un párrafo, una celda, un salto o una tabulación
    x = x.replace(/<\/(?:w:p|a:p|si|text:p|text:h|text)>|<(?:w:tab|w:br|w:cr|a:br|text:tab|text:line-break|text:s)\b[^>]*>/g, ' ').replace(/<[^>]*>/g, '');
    out.push(unent(x));
  }
  return out.join(' ');
}

function rtfText(buf) {
  return buf.toString('latin1')
    .replace(/\{\\\*?\\?(?:fonttbl|colortbl|stylesheet|pict|themedata|datastore|latentstyles)(?:[^{}]|\{[^{}]*\})*\}/g, ' ')
    .replace(/\\u(-?\d+) ?(?:\\'[0-9a-f]{2}|\?)?/gi, (_, n) => String.fromCharCode(Number(n) & 0xffff))
    .replace(/(?:\\'[0-9a-f]{2})+/gi, (h) => new TextDecoder('windows-1252').decode(Buffer.from(h.replace(/\\'/g, ''), 'hex')))
    .replace(/\\(?:par|line|tab|cell|row)\b ?/g, '\x01').replace(/\\[a-z]+-?\d*(?: |\r?\n)?/gi, '').replace(/[{}\r\n]|\\\*/g, '').replace(/[0-9a-f]{40,}/gi, '\x01').replace(/\x01/g, ' ');
}

// .doc, .xls y .ppt viejos: el texto está suelto dentro del archivo, en una de estas formas
const oldTexts = (buf) => [new TextDecoder('windows-1252').decode(buf), buf.toString('utf16le'), buf.toString('utf16le', 1)]
  .map((t) => t.replace(/[\x00-\x08\x0e-\x1f]+/g, '\x01'));

let pdfjs = null;
async function loadPdf() {
  if (!pdfjs) {
    const file = require.resolve('pdfjs-dist/legacy/build/pdf.mjs');
    const { warn, log } = console; console.warn = console.log = () => {};   // avisa que no puede dibujar; acá solo se lee el texto
    try { pdfjs = await import(pathToFileURL(file).href); } finally { console.warn = warn; console.log = log; }
  }
  return pdfjs;
}
async function pdfText(buf) {
  const lib = await loadPdf();
  const base = path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'cmaps') + path.sep;
  const task = lib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, verbosity: 0, useSystemFonts: false,
    disableFontFace: true, cMapUrl: base, cMapPacked: true });
  try {
    const doc = await task.promise;
    const out = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const c = await page.getTextContent();
      out.push(c.items.map((x) => (x.str || '') + (x.hasEOL ? '\n' : '')).join(''));
      page.cleanup();
    }
    return out.join('\n').normalize('NFKC');
  } finally { await task.destroy().catch(() => {}); }
}

// Devuelve uno o más textos del archivo
async function read(file) {
  const ext = extOf(file);
  const buf = await fs.promises.readFile(file);
  if (ext === 'pdf') return [await pdfText(buf)];
  if (ZIPDOC.includes(ext)) return [zipText(buf)];
  if (OLD.includes(ext)) {
    if (buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50) return [zipText(buf)];   // .doc que en realidad es .docx
    if (buf.toString('latin1', 0, 5) === '{\\rtf') return [rtfText(buf)];
    return oldTexts(buf);
  }
  if (ext === 'rtf') return [rtfText(buf)];
  const t = decodeText(buf);
  return [/^(html?|xml)$/.test(ext) ? unent(t.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<\/?(?:b|i|u|em|strong|span|a|font|small|mark|sup|sub)(?:\s[^>]*)?>/gi, '').replace(/<[^>]*>/g, ' ')) : t];
}

// Si el texto tiene todas las palabras, devuelve el pedacito donde aparece la primera
function match(text, terms) {
  const t = tidy(text), low = fold(t);
  let at = Infinity;
  for (const w of terms) { const i = low.indexOf(w); if (i < 0) return null; at = Math.min(at, i); }
  // \x01 = corte entre textos en los Office viejos: la vista previa no pasa de ahí (lo demás son símbolos sin sentido)
  const cut = t.indexOf('\x01', at);
  const from = Math.max(0, at - 60, t.lastIndexOf('\x01', at) + 1), to = Math.min(t.length, at + 140, cut < 0 ? Infinity : cut);
  return (from ? '…' : '') + t.slice(from, to).trim() + (to < t.length ? '…' : '');
}

// ---------- Qué archivos mirar ----------
async function walk(root, exts, general, onDir) {
  const out = [], stack = [root];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try { entries = await fs.promises.readdir(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { if (!general || !SKIP_DIR.has(e.name.toLowerCase())) stack.push(path.join(cur, e.name)); }
      else if (e.isFile() && !e.name.startsWith('~$') && exts.has(extOf(e.name))) out.push(path.join(cur, e.name));
    }
    onDir(out.length, cur);
  }
  return out;
}

// roots: carpetas donde buscar. general = discos enteros (saltea Windows y programas).
async function search({ query, roots, type = 'all', general = false, limit = 500 }, emit = () => {}) {
  const t0 = Date.now();
  const { terms, exts: typed } = parse(query);
  if (!terms.length) throw new Error('Escribí al menos una palabra para buscar adentro.');
  const exts = wanted(type, typed);
  if (!exts.size) throw new Error('Ese tipo de archivo no tiene texto que se pueda leer. Elegí "Todo", "Documentos", .pdf, .docx, .xlsx, .txt…');
  let last = 0;
  const tick = (p, force) => { const n = Date.now(); if (force || n - last > 250) { last = n; emit(p); } };

  const all = [];
  for (const r of roots) for (const f of await walk(r, exts, general, (n, cur) => tick({ stage: 'list', found: all.length + n, current: cur }))) all.push(f);

  const s = { files: all.length, done: 0, hits: 0, big: 0, cloud: 0, empty: 0, failed: 0, capped: false };
  let next = 0;
  const one = async () => {
    while (next < all.length && s.hits < limit) {
      const file = all[next++];
      tick({ stage: 'read', done: s.done, files: s.files, hits: s.hits, current: file });
      try {
        const st = await fs.promises.stat(file);
        if (st.size > LIMIT.get(extOf(file))) s.big++;
        else if (st.size > 4096 && st.blocks === 0) s.cloud++;   // está solo en la nube (OneDrive): leerlo lo descargaría
        else if (st.size) {
          const texts = await read(file);
          if (extOf(file) === 'pdf' && !texts[0].trim()) s.empty++;
          let snippet = null;
          for (const t of texts) if ((snippet = match(t, terms))) break;
          if (snippet && s.hits < limit) { s.hits++; emit({ hit: { path: file, size: st.size, mtime: st.mtimeMs, snippet, terms } }); }
        }
      } catch { s.failed++; }
      s.done++;
    }
  };
  await Promise.all([one(), one(), one(), one()]);
  s.capped = s.hits >= limit;
  return { ...s, terms, ms: Date.now() - t0 };
}

module.exports = { search, parse, read, match, wanted };
