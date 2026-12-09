'use strict';
// Dispositivos fantasma: hardware que Windows recuerda pero ya no está conectado.
const fs = require('fs');
const path = require('path');
const { powershell } = require('./fsutil');
const registry = require('./registry');

const PS_DIR = path.join(__dirname, '..', 'ps').replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked');
let dataDir = path.join(process.env.USERPROFILE || '.', 'Documents', 'LimpiadorDico');
const setDataDir = (d) => { dataDir = d; };
let lastScan = new Map();

function parseJson(out) {
  const s = out.replace(/^﻿/, '');
  const start = s.indexOf('[');
  if (start < 0) throw new Error(s.trim() || 'PowerShell no devolvió datos');
  return JSON.parse(s.slice(start));
}

// Avisos para los que Windows vuelve a crear solo o que conviene pensar antes de quitar.
function noteFor(d) {
  const id = String(d.instanceId).toUpperCase(), name = String(d.name || '');
  if (/MSVHDHBA|VHDMP|^SCSI\\DISK&VEN_MSFT&PROD_VIRTUAL_DISK/.test(id) || /disco virtual|virtual disk|bucle invertido|loopback/i.test(name))
    return 'Disco virtual de Windows (un .vhd o .iso montado, WSL, Hyper-V o el Espacio aislado). Windows lo vuelve a crear cada vez que se monta uno.';
  if (/^STORAGE\\VOLUMESNAPSHOT/.test(id) || /^volumesnapshot$/i.test(d.class))
    return 'Resto de una instantánea de volumen que ya no existe (de un punto de restauración o copia de seguridad borrados). Las instantáneas activas no aparecen aquí.';
  if (/^BTH|^BLUETOOTH/.test(id) || /^bluetooth$/i.test(d.class))
    return 'Si vuelves a usar este Bluetooth, tendrás que emparejarlo de nuevo.';
  if (/DAFUPNPPROVIDER|DAFWSDPROVIDER/.test(id))
    return 'Equipo de tu red (TV, impresora o reproductor). Windows lo vuelve a agregar cuando lo encuentra encendido.';
  return null;
}

async function scan(settings = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const cfg = path.join(dataDir, 'dispositivos-config.json');
  fs.writeFileSync(cfg, JSON.stringify({ excludeClasses: [...new Set([...(settings.deviceExcludeClasses || []), 'VolumeSnapshot'])], ignore: settings.deviceIgnore || [] }), 'utf8');
  const r = await powershell(['-File', path.join(PS_DIR, 'devices-scan.ps1'), '-SettingsFile', cfg]);
  const all = parseJson(r.stdout);
  const minDays = settings.deviceMinDays ?? 30;
  // Los que se conectaron hace poco no se ofrecen: Windows los volvería a crear enseguida.
  for (const d of all) d.note = noteFor(d);
  const items = all.filter((d) => d.days === null || d.days >= minDays);
  const recentItems = all.filter((d) => !items.includes(d)).map((d) => ({ ...d, recent: true }));
  lastScan = new Map([...items, ...recentItems].map((d) => [d.id, d]));
  return { items, recentItems, recent: recentItems.length, minDays };
}

function stamp() {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

async function clean(ids, settings = {}) {
  const items = ids.map((id) => lastScan.get(id)).filter(Boolean);
  if (!items.length) return { deleted: 0, failed: 0 };
  const restorePoint = settings.restorePoint !== false ? await registry.createRestorePoint() : null;
  const dir = path.join(dataDir, 'Respaldos', `dispositivos-${stamp()}`);
  fs.mkdirSync(dir, { recursive: true });
  const itemsFile = path.join(dir, 'pendientes.json');
  fs.writeFileSync(itemsFile, JSON.stringify(items), 'utf8');
  const r = await powershell(['-File', path.join(PS_DIR, 'devices-clean.ps1'), '-ItemsFile', itemsFile, '-BackupDir', dir]);
  fs.rmSync(itemsFile, { force: true });
  const results = parseJson(r.stdout);
  const errors = results.filter((x) => !x.ok);
  lastScan = new Map();
  return { deleted: results.length - errors.length, failed: errors.length, errors: errors.slice(0, 10), backupDir: dir, restorePoint };
}

module.exports = { scan, clean, setDataDir };
