'use strict';
// Programas que arrancan con Windows. Solo se activan o desactivan (como en el Administrador de tareas); nunca se borran.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { powershell } = require('./fsutil');

const PS_DIR = path.join(__dirname, '..', 'ps').replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked');
let lastScan = new Map();

function parseJson(out, open = '[') {
  const s = out.replace(/^\uFEFF/, '');
  const start = s.indexOf(open);
  if (start < 0) throw new Error(s.trim() || 'PowerShell no devolvió datos');
  return JSON.parse(s.slice(start));
}

// "MicrosoftEdgeAutoLaunch_C44F222BC..." -> se muestra "Microsoft Edge" (la descripción del ejecutable)
function displayName(i) {
  const ugly = /_[0-9A-F]{16,}$/i.test(i.name) || /^\{[0-9A-F-]{36}\}$/i.test(i.name);
  return (ugly && i.description) ? i.description : i.name;
}

async function scan(getIcon) {
  const r = await powershell(['-File', path.join(PS_DIR, 'startup-scan.ps1')]);
  const items = parseJson(r.stdout);
  for (const i of items) {
    i.label = displayName(i);
    if (i.source === 'app') i.icon = i.logo ? await fs.promises.readFile(i.logo).then((b) => `data:image/png;base64,${b.toString('base64')}`).catch(() => null) : null;
    else i.icon = getIcon && i.exists && i.path ? await getIcon(i.path).catch(() => null) : null;
  }
  lastScan = new Map(items.map((i) => [i.id, i]));
  return items;
}

async function setEnabled(id, enable) {
  const it = lastScan.get(id);
  if (!it) throw new Error('Vuelve a analizar el inicio');
  const tmp = path.join(os.tmpdir(), `limpiador-inicio-${process.pid}.json`);
  fs.writeFileSync(tmp, JSON.stringify(it), 'utf8');
  try {
    const r = parseJson((await powershell(['-File', path.join(PS_DIR, 'startup-set.ps1'), '-ItemFile', tmp, '-Enable', enable ? '1' : '0'])).stdout, '{');
    if (!r.ok) throw new Error(r.error || 'No se pudo cambiar');
    it.enabled = !!enable;
    return { id, enabled: it.enabled };
  } finally { fs.rmSync(tmp, { force: true }); }
}

module.exports = { scan, setEnabled, displayName };
