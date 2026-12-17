'use strict';
// Desinstalador profundo (traído de DeepClean): lista de programas, su desinstalador, y los restos que deja
// en el registro, el disco, el inicio, los servicios y las tareas programadas. También las apps de Windows.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { powershell } = require('./fsutil');

const PS_DIR = path.join(__dirname, '..', 'ps').replace('app.asar', 'app.asar.unpacked');
let dataDir = path.join(process.env.USERPROFILE || '.', 'Documents', 'LimpiadorDico');
const setDataDir = (d) => { dataDir = d; };

let programs = new Map();   // key -> programa (de la última lectura)
const seen = new Map();     // todos los programas vistos, aunque ya no estén instalados
let leftovers = new Map();  // id -> resto (del último análisis)

function parseJson(out, err = '', open = '[') {
  const s = out.replace(/^\uFEFF/, '');
  const i = s.indexOf(open);
  if (i < 0) throw new Error((err || s).trim().split(/\r?\n/).slice(0, 4).join(' ') || 'PowerShell no devolvió datos');
  return JSON.parse(s.slice(i));
}
function psScript(name) {
  const file = path.join(PS_DIR, name);
  if (!fs.existsSync(file)) throw new Error(`Falta el archivo ${name}. Suele pasar cuando el antivirus lo pone en cuarentena: reinstala Limpiador Dico.`);
  return file;
}
function tmpJson(tag, data) {
  const f = path.join(os.tmpdir(), `limpiador-${tag}-${process.pid}-${Date.now()}.json`);
  fs.writeFileSync(f, JSON.stringify(data), 'utf8');
  return f;
}
function stamp() {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// Componentes que no conviene desinstalar: se ocultan salvo que se pida verlos.
const ESSENTIAL = [
  'Visual C\\+\\+.*Redistributable', 'Microsoft Visual C\\+\\+ 20', '\\.NET (Runtime|Desktop Runtime|Framework|Host)', 'ASP\\.NET Core',
  'Microsoft Windows Desktop Runtime', 'WebView2', 'Microsoft Update Health Tools', 'Windows PC Health Check', 'Microsoft GameInput',
  'DirectX', 'Controlador', '\\bDriver\\b', 'Drivers\\b', 'Chipset', 'Management Engine', 'Rapid Storage', 'Intel.*Graphics',
  'NVIDIA (Controlador|Graphics Driver|HD Audio|PhysX|FrameView)', 'NVIDIA Software del sistema', 'Realtek', 'AMD (Chipset|Software)',
  'Windows Driver Package', 'Microsoft Edge Update', 'Microsoft OneDrive', 'Bonjour', 'Java.*Update', 'Microsoft Visual Studio Installer',
  'Windows Software Development Kit', 'Windows SDK', 'Microsoft Windows Desktop Targeting', 'Limpiador Dico'].map((p) => new RegExp(p, 'i'));
const ESSENTIAL_APPS = [
  'LanguageExperiencePack', 'Microsoft\\.(HEIF|HEVC|VP9|AV1|MPEG2|Webp|Raw|WebMedia)', 'ImageExtension', 'VideoExtension', 'MediaExtension',
  'Microsoft\\.Winget', 'Microsoft\\.MicrosoftEdge', 'Microsoft\\.Edge', 'WebView', 'WinAppRuntime', 'WindowsAppRuntime', 'Microsoft\\.WidgetsPlatformRuntime',
  'Microsoft\\.Xbox(IdentityProvider|GameOverlay|GamingOverlay|SpeechToTextOverlay)', 'Microsoft\\.GamingServices', 'Microsoft\\.OneDriveSync',
  'Microsoft\\.ApplicationCompatibilityEnhancements', 'Microsoft\\.OOBENetwork', 'Microsoft\\.Windows\\.(Shell|StartMenu|Search|Cloud|Content|Parental|Peek|Secure|Narrator|Apprep|Assigned|Callingshell|Capture|Pinning|Print|XGpu)', 'MicrosoftWindows\\.',
  'NVIDIACorp', 'RealtekSemiconductor', 'AppUp\\.Intel', 'Intel\\.', 'AdvancedMicroDevices', 'DolbyLaboratories', 'WavesAudio', 'SynapticsIncorporated', 'ELANMicroelectronics'].map((p) => new RegExp(p, 'i'));

// Iconos: se piden a Windows de a varios a la vez (getIcon = app.getFileIcon -> dataURL).
async function withIcons(list, getIcon, field) {
  let i = 0;
  const worker = async () => {
    while (i < list.length) {
      const it = list[i++];
      if (it[field] && !it.iconUrl) it.iconUrl = await getIcon(it[field]).catch(() => null);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return list;
}

async function list(getIcon) {
  const r = await powershell(['-File', psScript('uninstall-list.ps1')]);
  const items = parseJson(r.stdout, r.stderr).map(({ iconPng, ...p }) => ({ ...p, iconUrl: iconPng ? `data:image/png;base64,${iconPng}` : null, essential: ESSENTIAL.some((re) => re.test(p.name)) }));
  items.sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));
  programs = new Map(items.map((p) => [p.key, p]));
  items.forEach((p) => seen.set(p.key, p));
  return withIcons(items, getIcon, 'icon');
}

async function createRestorePoint(name) {
  const desc = `Limpiador Dico: antes de desinstalar ${name}`.replace(/'/g, "''").slice(0, 200);
  const r = await powershell(['-Command', `Checkpoint-Computer -Description '${desc}' -RestorePointType APPLICATION_UNINSTALL -ErrorAction Stop -WarningAction SilentlyContinue`]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split(/\r?\n/)[0] || 'Windows no creó el punto de restauración');
  return true;
}

// Abre el desinstalador del programa y espera a que termine (Start-Process -Wait espera también a los
// procesos hijos, que es como trabajan muchos desinstaladores).
async function uninstall(key) {
  const p = programs.get(key);
  if (!p) throw new Error('Vuelve a cargar la lista de programas');
  let cmd = (p.uninstall || p.quiet || '').trim();
  let exe, args = '';
  let m;
  if ((m = cmd.match(/^"([^"]+)"\s*(.*)$/))) { exe = m[1]; args = m[2]; }
  else if ((m = cmd.match(/^(.+?\.exe)\s+(.*)$/i))) { exe = m[1]; args = m[2]; }
  else exe = cmd;
  if (/msiexec(\.exe)?$/i.test(exe)) { exe = `${process.env.SystemRoot || 'C:\\Windows'}\\System32\\msiexec.exe`; args = args.replace(/\/I\s*\{/i, '/X{'); }
  const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const ps = `$ErrorActionPreference = 'Stop'
$exe = [Environment]::ExpandEnvironmentVariables(${q(exe)})
try { if (${q(args)}) { Start-Process -FilePath $exe -ArgumentList ${q(args)} -Wait } else { Start-Process -FilePath $exe -Wait } }
catch { Start-Process -FilePath $env:ComSpec -ArgumentList ('/c "' + ${q(cmd)} + '"') -Wait }`;
  const r = await powershell(['-Command', ps]);
  if (r.code !== 0) throw new Error(`No se pudo abrir el desinstalador. Usa «Buscar restos» para quitarlo a mano.`);
  // ¿Sigue instalado?
  const still = await powershell(['-Command', `if (Test-Path -LiteralPath ${q('Registry::' + key)}) { 'si' }`]);
  return { stillInstalled: /si/.test(still.stdout) };
}

async function findLeftovers(key) {
  const p = programs.get(key) || seen.get(key);
  if (!p) throw new Error('Vuelve a cargar la lista de programas');
  const others = [...programs.values()].filter((o) => o.key !== key).map((o) => ({ name: o.name, publisher: o.publisher, location: o.location }));
  const file = tmpJson('restos', { prog: p, others });
  try {
    const r = await powershell(['-File', psScript('uninstall-leftovers.ps1'), '-InputFile', file]);
    const items = parseJson(r.stdout, r.stderr).map((x, i) => ({ ...x, id: `l${i}` }));
    leftovers = new Map(items.map((x) => [x.id, x]));
    return items;
  } finally { fs.rmSync(file, { force: true }); }
}

async function removeLeftovers(ids, name) {
  const items = ids.map((id) => leftovers.get(id)).filter(Boolean).map((x) => ({ kind: x.kind, path: x.path }));
  if (!items.length) return { ok: 0, failed: [] };
  const safe = String(name || 'programa').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
  const dir = path.join(dataDir, 'Respaldos', `desinstalar-${stamp()}_${safe}`);
  const file = tmpJson('borrar', items);
  try {
    const r = await powershell(['-File', psScript('uninstall-remove.ps1'), '-ItemsFile', file, '-BackupDir', dir]);
    leftovers = new Map();
    return { ...parseJson(r.stdout, r.stderr, '{'), total: items.length };
  } finally { fs.rmSync(file, { force: true }); }
}

// ---------- Apps de Windows (Microsoft Store) ----------
let apps = new Map();
async function listApps(allUsers) {
  const r = await powershell(['-File', psScript('apps-list.ps1'), ...(allUsers ? ['-AllUsers'] : [])]);
  const items = parseJson(r.stdout, r.stderr).map((a) => ({ ...a, essential: ESSENTIAL_APPS.some((re) => re.test(a.name)) }));
  for (const a of items) {
    if (a.logo) a.iconUrl = await fs.promises.readFile(a.logo).then((b) => `data:image/png;base64,${b.toString('base64')}`).catch(() => null);
  }
  items.sort((a, b) => a.display.localeCompare(b.display, 'es', { sensitivity: 'base' }));
  apps = new Map(items.map((a) => [a.fullName, a]));
  return items;
}

async function removeApps(fullNames, allUsers, onProgress) {
  let ok = 0; const failed = [];
  for (const [i, fn] of fullNames.entries()) {
    if (!apps.has(fn)) { failed.push({ name: fn, error: 'Vuelve a cargar la lista' }); continue; }
    onProgress && onProgress({ text: `Desinstalando ${apps.get(fn).display}`, step: i + 1, total: fullNames.length });
    const r = await powershell(['-Command', `Import-Module Appx; Remove-AppxPackage -Package '${fn.replace(/'/g, "''")}' ${allUsers ? '-AllUsers ' : ''}-ErrorAction Stop`]);
    if (r.code === 0) ok++; else failed.push({ name: apps.get(fn).display, error: (r.stderr || '').trim().split(/\r?\n/)[0] });
  }
  return { ok, failed };
}

module.exports = { setDataDir, list, uninstall, findLeftovers, removeLeftovers, createRestorePoint, listApps, removeApps };
