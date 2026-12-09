'use strict';
// Archivos basura y privacidad: escanear, mostrar qué y dónde, y borrar exactamente eso.
const fs = require('fs');
const path = require('path');
const { walk, deleteFiles, pruneEmptyDirs, run, exists } = require('./fsutil');
const { globDirs, scanTargets, pruneRoots, runningProcesses, countRegValues, buildExcluder, wildcardToRegex, DAY } = require('./engine');

const RULES_DIR = path.join(__dirname, '..', 'rules').replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked');
const loadRules = (name) => JSON.parse(fs.readFileSync(path.join(RULES_DIR, name), 'utf8'));

let dataDir = path.join(process.env.USERPROFILE || '.', 'Documents', 'LimpiadorDico');
const setDataDir = (d) => { dataDir = d; };
const lastScan = { junk: new Map(), privacy: new Map() };

function buildJunkItems() {
  return loadRules('junk.json').rules.map((r) => ({ ...r, section: 'Sistema' }));
}

function expandBrowser(browser, templates) {
  return templates.map((tpl) => ({
    id: `${browser.id}-${tpl.id}`,
    section: browser.name,
    name: tpl.name,
    default: tpl.default,
    process: [browser.process],
    targets: tpl.targets.flatMap((t) => {
      const bases = t.path.startsWith('{C}') ? browser.caches : browser.profiles;
      return bases.map((b) => ({ ...t, path: t.path.replace(/^\{[PC]\}/, b) }));
    }),
  }));
}

async function buildPrivacyItems() {
  const rules = loadRules('privacy.json');
  const items = [];
  const browsers = [...rules.chromium.map((b) => [b, rules.chromiumItems]), [rules.firefox, rules.firefoxItems]];
  for (const [b, tpl] of browsers) {
    let found = false;
    for (const p of b.profiles) if ((await globDirs(p)).length) { found = true; break; }
    if (found) items.push(...expandBrowser(b, tpl));
  }
  items.push(...rules.windows.map((r) => ({ ...r, section: 'Windows' })));
  return items;
}

// Claves del registro con comodines: "...\UserAssist\*\Count" -> claves reales existentes.
async function expandRegKey(pattern) {
  const segs = pattern.split('\\');
  let current = [segs[0]];
  for (const seg of segs.slice(1)) {
    const next = [];
    for (const base of current) {
      if (!seg.includes('*')) { next.push(`${base}\\${seg}`); continue; }
      const r = await run('reg.exe', ['query', base]);
      if (r.code !== 0) continue;
      const re = wildcardToRegex(seg);
      // reg.exe devuelve la ruta con el nombre largo de la colmena (HKEY_CURRENT_USER\...)
      const rest = base.split('\\').slice(1).join('\\').toLowerCase();
      for (const line of r.stdout.split(/\r?\n/)) {
        const l = line.trim().split('\\').slice(1).join('\\');
        if (l.toLowerCase().startsWith(rest + '\\')) {
          const name = l.slice(rest.length + 1);
          if (name && !name.includes('\\') && re.test(name)) next.push(`${base}\\${name}`);
        }
      }
    }
    current = next;
  }
  return current;
}

async function regValueExists(key, value) {
  return (await run('reg.exe', ['query', key, '/v', value])).code === 0;
}

const fixedDrives = (drives) => (drives || []).map((d) => d.replace(/[\\/:]+$/, '') + ':\\').filter((d) => exists(d));

async function userSid() {
  const r = await run('whoami.exe', ['/user', '/fo', 'csv', '/nh']);
  const m = r.stdout.match(/"(S-1-[\d-]+)"/);
  return m ? m[1] : null;
}

const summarize = (files, locations) => ({ files, locations, count: files.length, size: files.reduce((a, f) => a + f.size, 0) });

async function scanSpecial(item, settings, skip, onDir) {
  if (item.special === 'recyclebin') {
    const sid = await userSid();
    const files = []; const locations = [];
    if (sid) {
      for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
        const dir = `${letter}:\\$Recycle.Bin\\${sid}`;
        if (!exists(dir)) continue;
        const found = (await walk(dir)).filter((f) => path.basename(f.path).toLowerCase() !== 'desktop.ini');
        if (found.length) locations.push({ dir, count: found.length, size: found.reduce((a, f) => a + f.size, 0) });
        files.push(...found);
      }
    }
    return summarize(files, locations);
  }
  if (item.special === 'diskscan') {
    const match = wildcardToRegex((settings.patterns || []).join(';'));
    const files = [];
    for (const drive of fixedDrives(settings.drives)) {
      files.push(...(await walk(drive, { match, skip, minAgeMs: (settings.minAgeHours || 0) * 3600e3, onDir })));
    }
    // Agrupa por carpeta para mostrar dónde están
    const byDir = new Map();
    for (const f of files) {
      const d = path.dirname(f.path);
      const e = byDir.get(d) || { dir: d, count: 0, size: 0 };
      e.count++; e.size += f.size; byDir.set(d, e);
    }
    files.sort((a, b) => b.size - a.size);
    return summarize(files, [...byDir.values()].sort((a, b) => b.size - a.size).slice(0, 60));
  }
  if (item.special === 'clipboard') return summarize([], [{ dir: 'Contenido actual del portapapeles', count: 1, size: 0 }]);
  if (item.special === 'dnsflush') return summarize([], [{ dir: 'Caché de resolución DNS de Windows', count: 1, size: 0 }]);
  if (item.special === 'freespace') {
    return summarize([], fixedDrives(settings.drives).map((d) => ({ dir: `Espacio libre de ${d}`, count: 1, size: 0 })));
  }
  return summarize([], []);
}

async function scan(group, settings = {}, onProgress = () => {}) {
  const items = group === 'junk' ? buildJunkItems() : await buildPrivacyItems();
  const procs = await runningProcesses();
  const skip = group === 'junk' ? buildExcluder(settings.exclude) : null;
  const ageDays = group === 'junk' ? (settings.minAgeHours || 0) / 24 : 0;
  const cache = lastScan[group];
  cache.clear();
  const claimed = new Set();
  const result = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const label = it.section === 'Sistema' || it.section === 'Windows' ? it.name : `${it.section}: ${it.name}`;
    onProgress({ group, step: i + 1, total: items.length, text: label });
    let lastTick = 0;
    const onDir = (d) => { const now = Date.now(); if (now - lastTick > 250) { lastTick = now; onProgress({ group, step: i + 1, total: items.length, text: `${label} · ${d}` }); } };
    if (it.special === 'diskscan' && settings.diskScan === false) continue;
    const minAgeDays = Math.max(it.minAgeDays || 0, ageDays);
    const r = it.special ? await scanSpecial(it, settings, skip, onDir) : await scanTargets(it.targets, { minAgeDays, skip });
    // Un archivo que ya cuenta en otra categoría no se repite (p. ej. un .tmp dentro de %TEMP%)
    r.files = r.files.filter((f) => { const k = f.path.toLowerCase(); if (claimed.has(k)) return false; claimed.add(k); return true; });
    r.count = r.files.length; r.size = r.files.reduce((a, f) => a + f.size, 0);
    const regKeys = [];
    let regCount = 0;
    for (const pattern of it.regClear || []) {
      for (const key of await expandRegKey(pattern)) {
        const n = await countRegValues(key);
        if (!n) continue;
        regKeys.push(key);
        r.locations.push({ dir: key, count: n, size: 0, registry: true });
        regCount += n;
      }
    }
    const regValues = [];
    for (const rv of it.regValues || []) {
      if (await regValueExists(rv.key, rv.value)) {
        regValues.push(rv);
        r.locations.push({ dir: `${rv.key}  →  ${rv.value}`, count: 1, size: 0, registry: true });
        regCount++;
      }
    }
    cache.set(it.id, { item: it, files: r.files, regKeys, regValues, settings });
    const running = (it.process || []).filter((p) => procs.has(p.toLowerCase()));
    result.push({
      id: it.id, section: it.section, name: it.name, desc: it.desc || '', default: !!it.default, admin: !!it.admin,
      count: r.count + regCount, size: r.size, locations: r.locations,
      sample: r.files.slice(0, 300).map((f) => ({ path: f.path, size: f.size })),
      running,
    });
  }
  return result;
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

async function clean(group, ids, { clipboardClear } = {}, onProgress = () => {}) {
  const cache = lastScan[group];
  const ts = stamp();
  const logLines = [`Limpiador Dico - ${group === 'junk' ? 'Archivos basura' : 'Privacidad'} - ${new Date().toLocaleString()}`, ''];
  const regBackupDir = path.join(dataDir, 'Respaldos', `privacidad-${ts}`);
  let deleted = 0, freed = 0, skipped = 0, n = 0;
  const backup = async (key) => {
    fs.mkdirSync(regBackupDir, { recursive: true });
    const file = path.join(regBackupDir, `${String(++n).padStart(3, '0')}.reg`);
    return { ok: (await run('reg.exe', ['export', key, file, '/y'])).code === 0, file };
  };
  for (let i = 0; i < ids.length; i++) {
    const entry = cache.get(ids[i]);
    if (!entry) continue;
    const { item, files, regKeys, regValues, settings } = entry;
    onProgress({ group, step: i + 1, total: ids.length, text: item.name });
    logLines.push(`== ${item.section} / ${item.name}`);
    if (files.length) {
      const r = await deleteFiles(files, (k, total) => onProgress({ group, step: i + 1, total: ids.length, text: `${item.name} · ${k}/${total}` }));
      deleted += r.deleted; freed += r.freed; skipped += r.skipped;
      logLines.push(...r.log);
      for (const root of await pruneRoots(item.targets)) await pruneEmptyDirs(root);
    }
    for (const key of regKeys) {
      const b = await backup(key);
      if (!b.ok) { skipped++; logLines.push(`OMITIDO   ${key} (no se pudo respaldar)`); continue; }
      const del = await run('reg.exe', ['delete', key, '/f']);
      await run('reg.exe', ['add', key, '/f']);
      if (del.code === 0) { deleted++; logLines.push(`LIMPIADO  ${key}  (respaldo: ${b.file})`); } else { skipped++; logLines.push(`OMITIDO   ${key}`); }
    }
    for (const rv of regValues) {
      const b = await backup(rv.key);
      if (!b.ok) { skipped++; logLines.push(`OMITIDO   ${rv.key} → ${rv.value} (no se pudo respaldar)`); continue; }
      const del = await run('reg.exe', ['delete', rv.key, '/v', rv.value, '/f']);
      if (del.code === 0) { deleted++; logLines.push(`LIMPIADO  ${rv.key} → ${rv.value}  (respaldo: ${b.file})`); } else { skipped++; logLines.push(`OMITIDO   ${rv.key} → ${rv.value}`); }
    }
    if (item.special === 'clipboard') { clipboardClear && clipboardClear(); deleted++; logLines.push('LIMPIADO  Portapapeles'); }
    if (item.special === 'dnsflush') { await run('ipconfig.exe', ['/flushdns']); deleted++; logLines.push('LIMPIADO  Caché DNS'); }
    if (item.special === 'freespace') {
      for (const d of fixedDrives(settings.drives)) {
        onProgress({ group, step: i + 1, total: ids.length, text: `Sobrescribiendo el espacio libre de ${d}… esto tarda` });
        const r = await run('cipher.exe', ['/w:' + d]);
        if (r.code === 0) { deleted++; logLines.push(`LIMPIADO  Espacio libre de ${d}`); } else { skipped++; logLines.push(`OMITIDO   Espacio libre de ${d} (${r.stderr.trim()})`); }
      }
    }
    logLines.push('');
  }
  cache.clear();
  const logDir = path.join(dataDir, 'Registros');
  fs.mkdirSync(logDir, { recursive: true });
  const logPath = path.join(logDir, `${group === 'junk' ? 'basura' : 'privacidad'}-${ts}.txt`);
  logLines.push(`Total: ${deleted} eliminados, ${skipped} omitidos (en uso o sin permiso), ${(freed / 1048576).toFixed(1)} MB liberados.`);
  fs.writeFileSync(logPath, '\uFEFF' + logLines.join('\r\n'), 'utf8');
  return { deleted, freed, skipped, logPath };
}

module.exports = { scan, clean, setDataDir, DAY };
