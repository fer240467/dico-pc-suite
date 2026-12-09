'use strict';
// Ajustes del usuario: valores por defecto en rules/scan.json, cambios en Documentos\LimpiadorDico\ajustes.json.
const fs = require('fs');
const path = require('path');

const DEFAULTS_FILE = path.join(__dirname, '..', 'rules', 'scan.json').replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked');
let file = null;

const setDataDir = (d) => { file = path.join(d, 'ajustes.json'); };

function defaults() {
  const d = JSON.parse(fs.readFileSync(DEFAULTS_FILE, 'utf8'));
  delete d._info;
  return { ...d, diskScan: true, restorePoint: true };
}

function get() {
  const d = defaults();
  try { return { ...d, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { return d; }
}

function save(values) {
  let clean = {};
  try { clean = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* primer guardado */ }
  const d = defaults();
  for (const k of Object.keys(d)) if (values[k] !== undefined) clean[k] = values[k];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(clean, null, 2), 'utf8');
  return get();
}

function reset() { try { fs.rmSync(file, { force: true }); } catch { /* nada */ } return get(); }

module.exports = { get, save, reset, defaults, setDataDir };
