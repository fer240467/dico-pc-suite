'use strict';
// Drivers: desde Windows Update o el Catálogo de Microsoft Update (WHQL), de a uno, con punto de restauración, copia previa y vuelta atrás.
const fs = require('fs');
const path = require('path');
const { powershell } = require('./fsutil');
const registry = require('./registry');

const PS_DIR = path.join(__dirname, '..', 'ps').replace('app.asar', 'app.asar.unpacked');
let dataDir = path.join(process.env.USERPROFILE || '.', 'Documents', 'LimpiadorDico');
const setDataDir = (d) => { dataDir = d; };
let lastScan = new Map();

// Herramientas oficiales: el limpiador solo las abre, no instala nada por su cuenta.
const VENDOR_TOOLS = [
  { re: /gigabyte/i, name: 'Soporte de Gigabyte (placa base)', url: 'https://www.gigabyte.com/Support' },
  { re: /asustek|\basus\b/i, name: 'Soporte de ASUS (placa base)', url: 'https://www.asus.com/support/' },
  { re: /micro-star|\bmsi\b/i, name: 'Soporte de MSI (placa base)', url: 'https://www.msi.com/support' },
  { re: /asrock/i, name: 'Soporte de ASRock (placa base)', url: 'https://www.asrock.com/support/index.asp' },
  { re: /realtek/i, name: 'Realtek (sonido y red)', url: 'https://www.realtek.com/' },
  { re: /nvidia/i, name: 'NVIDIA App', url: 'https://www.nvidia.com/es-la/software/nvidia-app/' },
  { re: /intel/i, name: 'Intel Driver & Support Assistant', url: 'https://www.intel.com/content/www/us/en/support/detect.html' },
  { re: /\bamd\b|advanced micro devices|radeon/i, name: 'AMD Software: Adrenalin', url: 'https://www.amd.com/en/support/download/drivers.html' },
];
const NVIDIA_DRIVERS_URL = 'https://www.nvidia.com/es-la/drivers/';
const ALLOWED_URLS = new Set([...VENDOR_TOOLS.map((v) => v.url), NVIDIA_DRIVERS_URL]);

function parseJson(out, open = '[') {
  const s = out.replace(/^﻿/, '');
  const start = s.indexOf(open);
  if (start < 0) throw new Error(s.trim() || 'PowerShell no devolvió datos');
  return JSON.parse(s.slice(start));
}

// ---------- NVIDIA: Windows Update no trae sus drivers; se consulta el servicio oficial de nvidia.com ----------
// Versión de Windows "32.0.15.6636" -> versión NVIDIA "566.36"
function nvidiaVersion(winVer) {
  const digits = String(winVer || '').split('.').slice(-2).join('').replace(/\D/g, '');
  if (digits.length < 5) return null;
  const v = digits.slice(-5);
  return `${v.slice(0, 3)}.${v.slice(3)}`;
}
const verNum = (v) => v.split('.').map(Number).reduce((a, n) => a * 1000 + n, 0);
let nvidiaDownload = null;

const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36' };
async function getText(url) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(25000) });
  if (!res.ok) throw new Error(`nvidia.com respondió HTTP ${res.status}`);
  return res.text();
}
// "NVIDIA GeForce RTX 4070 SUPER" y "GeForce RTX 4070 SUPER" -> "rtx4070super"
const normGpu = (s) => String(s).toLowerCase().replace(/\(r\)|\(tm\)|nvidia|geforce|graphics|laptop gpu/g, '').replace(/[^a-z0-9]/g, '');

function findProduct(xml, gpuName) {
  const want = normGpu(gpuName);
  for (const m of xml.matchAll(/<LookupValue\b([^>]*)>([\s\S]*?)<\/LookupValue>/g)) {
    const name = (m[2].match(/<Name>([^<]*)<\/Name>/) || [])[1];
    const value = (m[2].match(/<Value>([^<]*)<\/Value>/) || [])[1];
    const parent = (m[1].match(/ParentID="(\d+)"/) || [])[1];
    if (name && value && normGpu(name) === want) return { pfid: value.trim(), psid: parent || null };
  }
  return null;
}

async function checkNvidia(gpuName, driverVersion, studio) {
  const installed = nvidiaVersion(driverVersion);
  const out = { gpu: gpuName, installed, latest: null, url: null, name: null, date: null, error: null };
  try {
    const prod = findProduct(await getText('https://www.nvidia.com/Download/API/lookupValueSearch.aspx?TypeID=3'), gpuName);
    if (!prod) throw new Error(`NVIDIA no reconoce el modelo "${gpuName}"`);
    const q = new URLSearchParams({ func: 'DriverManualLookup', psid: prod.psid || '', pfid: prod.pfid, osID: '57', languageCode: '1033', beta: '0', isWHQL: '1',
      dltype: '-1', dch: '1', upCRD: studio ? '1' : '0', qnf: '0', sort1: '0', numberOfResults: '1' });
    const j = JSON.parse(await getText(`https://gfwsl.geforce.com/services_toolkit/services/com/nvidia/services/AjaxDriverService.php?${q}`));
    const info = j && j.IDS && j.IDS[0] && j.IDS[0].downloadInfo;
    if (!info || !info.Version) throw new Error('NVIDIA no devolvió ningún driver');
    const url = new URL(info.DownloadURL);
    if (url.protocol !== 'https:' || !/(^|\.)nvidia\.com$/i.test(url.hostname)) throw new Error('Enlace de descarga no oficial');
    Object.assign(out, { latest: info.Version, url: url.href, name: decodeURIComponent(info.Name || 'Game Ready'), date: info.ReleaseDateTime || null });
  } catch (err) { out.error = err.message; }
  out.newer = !!(out.latest && out.installed && verNum(out.latest) > verNum(out.installed));
  nvidiaDownload = out.newer ? out.url : null;
  return out;
}

// ---------- Sonido, red y Bluetooth (Realtek, Intel): Catálogo de Microsoft Update ----------
// Es el mismo almacén de drivers WHQL que usa Windows Update, pero incluye los que no ofrece solo.
// Reglas: mismo fabricante, mismo Hardware ID (con SUBSYS), misma rama de versión (1125.x no pasa a 10.x) y nunca más viejo.
const CATALOG = 'https://www.catalog.update.microsoft.com';
const CATALOG_VENDORS = /realtek|intel/i;
const catalogPending = new Map();
const decodeHtml = (t) => t.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const cmpVer = (a, b) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; }
  return 0;
};
// "HDAUDIO\FUNC_01&VEN_10EC&DEV_0897&SUBSYS_1458A194&REV_1000" -> "VEN_10EC&DEV_0897&SUBSYS_1458A194"
const catalogQuery = (hwid) => String(hwid).replace(/^[^\\]*\\/, '').split('&').filter((p) => /^(VEN|DEV|SUBSYS|VID|PID)_/i.test(p)).join('&').toUpperCase();
// Windows 11 24H2 = 26100; una fila "version 24H2 and later" sirve si tu Windows es igual o más nuevo.
const RELEASES = { '21H2': 22000, '22H2': 22621, '23H2': 22631, '24H2': 26100, '25H2': 26200, '26H2': 26300 };
const osBuild = Number(require('os').release().split('.')[2]) || 0;
function rowFits(products) {
  if (/server/i.test(products) && !/client|windows 1[01](?! server)/i.test(products)) return false;
  const rel = products.match(/\b(\d\dH2)\b/);
  if (/windows 11/i.test(products)) return !rel || !RELEASES[rel[1]] || osBuild >= RELEASES[rel[1]];
  return /windows 10/i.test(products) && !/\bS\b|S mode/.test(products);
}

async function catalogSearch(q) {
  const html = await getText(`${CATALOG}/Search.aspx?q=${encodeURIComponent(q)}`);
  const rows = [];
  for (const m of html.matchAll(/<tr id="([0-9a-f-]{36})_R\d+"[\s\S]*?<\/tr>/gi)) {
    // columnas: C1 título, C2 productos, C4 fecha, C5 versión (a veces "n/a": entonces va en el título)
    const col = (n) => decodeHtml((m[0].match(new RegExp(`id="${m[1]}_C${n}_R\\d+"[^>]*>([\\s\\S]*?)</td>`, 'i')) || [])[1] || '');
    const title = col(1), products = col(2), date = col(4);
    const version = /^\d+(\.\d+){1,3}$/.test(col(5)) ? col(5) : (title.match(/(\d+(?:\.\d+){2,3})\)?\s*$/) || [])[1];
    if (title && version) rows.push({ id: m[1], title, products, date, version });
  }
  return rows;
}

async function catalogDownloadUrl(updateId) {
  const body = 'updateIDs=' + encodeURIComponent(JSON.stringify([{ size: 0, languages: '', uidInfo: updateId, updateID: updateId }]));
  const res = await fetch(`${CATALOG}/DownloadDialog.aspx`, { method: 'POST', body, signal: AbortSignal.timeout(30000),
    headers: { ...UA, 'Content-Type': 'application/x-www-form-urlencoded' } });
  const m = (await res.text()).match(/https?:\/\/[^'"\s]+\.cab/i);
  if (!m) throw new Error('El catálogo no dio un enlace de descarga');
  const url = new URL(m[0].replace(/^http:/, 'https:'));
  if (!/(^|\.)(windowsupdate\.com|microsoft\.com)$/i.test(url.hostname)) throw new Error('Enlace de descarga no oficial');
  return url.href;
}

async function checkCatalog(devs) {
  const out = [];
  for (const d of devs) {
    if (!CATALOG_VENDORS.test(d.provider || '') || !d.hwid || !d.version) continue;
    const q = catalogQuery(d.hwid);
    if (!/SUBSYS_|VID_/.test(q) && !/^VEN_8086/.test(q)) continue;   // sin SUBSYS el driver podría ser de otro fabricante de placa
    const vendor = d.provider.split(/\s/)[0].toLowerCase();
    const branch = d.version.split('.')[0];
    const item = { id: `cat:${d.instanceId}`, source: 'catalog', device: d.name, class: d.class, provider: d.provider,
      currentProvider: d.provider, currentVersion: d.version, currentDate: d.date, inf: d.inf, instanceId: d.instanceId,
      hardwareId: q, risk: /^net$/i.test(d.class), safe: false };
    try {
      const rows = (await catalogSearch(q)).filter((r) => r.title.toLowerCase().startsWith(vendor) && rowFits(r.products)
        && r.version.split('.')[0] === branch && cmpVer(r.version, d.version) > 0);
      rows.sort((a, b) => cmpVer(b.version, a.version));
      if (!rows.length) { item.upToDate = true; out.push(item); continue; }
      Object.assign(item, { safe: true, updateId: rows[0].id, title: rows[0].title, newVersion: rows[0].version, newDate: rows[0].date });
      catalogPending.set(item.id, item);
    } catch (err) { item.reason = `No se pudo consultar el catálogo: ${err.message}`; }
    out.push(item);
  }
  return out;
}

async function scan() {
  const r = await powershell(['-File', path.join(PS_DIR, 'drivers-scan.ps1')]);
  const items = parseJson(r.stdout);
  lastScan = new Map(items.map((i) => [i.id, i]));
  const info = parseJson((await powershell(['-Command', `@{ devices = @(Get-PnpDevice -PresentOnly | ForEach-Object { $_.Manufacturer + ' ' + $_.FriendlyName });
    board = (Get-CimInstance Win32_BaseBoard).Manufacturer;
    gpus = @(Get-CimInstance Win32_VideoController | Where-Object { $_.Name -match 'NVIDIA' } | ForEach-Object { @{ name = $_.Name; version = $_.DriverVersion } });
    drivers = @(Get-CimInstance Win32_PnPSignedDriver | Where-Object { $_.DeviceClass -in 'MEDIA','NET','BLUETOOTH' -and $_.DriverProviderName -notmatch 'Microsoft' -and $_.HardWareID } |
      ForEach-Object { @{ name = $_.DeviceName; class = $_.DeviceClass; provider = $_.DriverProviderName; version = $_.DriverVersion;
        date = $(if ($_.DriverDate) { $_.DriverDate.ToString('yyyy-MM-dd') }); inf = $_.InfName; instanceId = $_.DeviceID; hwid = $_.HardWareID } });
    studio = [bool](Get-ItemProperty 'HKLM:\\SOFTWARE\\NVIDIA Corporation\\Global\\NVTweak' -ErrorAction SilentlyContinue).NvCplStudioDriver } | ConvertTo-Json -Depth 3 -Compress`])).stdout, '{');
  const names = (info.devices || []).join('\n') + '\n' + (info.board || '');
  const tools = VENDOR_TOOLS.filter((v) => v.re.test(names)).map(({ name, url }) => ({ name, url }));
  const nvidia = info.gpus && info.gpus[0] ? await checkNvidia(info.gpus[0].name, info.gpus[0].version, info.studio) : null;
  catalogPending.clear();
  const catalog = await checkCatalog(info.drivers || []);
  return { items, tools, nvidia, catalog };
}

// Descarga el instalador oficial de NVIDIA y lo abre normalmente (el usuario elige las opciones en el asistente de NVIDIA).
async function installNvidia(downloadsDir, settings = {}, onProgress = () => {}) {
  if (!nvidiaDownload) throw new Error('No hay una versión nueva de NVIDIA pendiente');
  onProgress({ step: 1, total: 3, text: 'Creando punto de restauración…' });
  if (settings.restorePoint !== false) await registry.createRestorePoint();
  const file = path.join(downloadsDir, path.basename(new URL(nvidiaDownload).pathname));
  const res = await fetch(nvidiaDownload, { headers: UA });
  if (!res.ok) throw new Error(`No se pudo descargar (HTTP ${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  const outStream = fs.createWriteStream(file);
  let got = 0, last = 0;
  for await (const chunk of res.body) {
    got += chunk.length;
    if (!outStream.write(chunk)) await new Promise((r) => outStream.once('drain', r));
    if (Date.now() - last > 300) { last = Date.now(); onProgress({ step: 2, total: 3, text: `Descargando driver de NVIDIA… ${total ? Math.round((got / total) * 100) + '%' : (got / 1048576).toFixed(0) + ' MB'}` }); }
  }
  await new Promise((r) => outStream.end(r));
  onProgress({ step: 3, total: 3, text: 'Abriendo el instalador de NVIDIA…' });
  return file;
}

async function downloadCab(it, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const res = await fetch(await catalogDownloadUrl(it.updateId), { headers: UA });
  if (!res.ok) throw new Error(`No se pudo descargar (HTTP ${res.status})`);
  const file = path.join(dir, 'paquete.cab');
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return file;
}

function stamp() {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

async function install(ids, settings = {}, onProgress = () => {}) {
  const items = ids.map((id) => lastScan.get(id) || catalogPending.get(id)).filter((i) => i && i.safe);
  if (!items.length) return { results: [] };
  onProgress({ step: 0, total: items.length, text: 'Creando punto de restauración…' });
  const restorePoint = settings.restorePoint !== false ? await registry.createRestorePoint() : null;
  const root = path.join(dataDir, 'Respaldos', `drivers-${stamp()}`);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'elementos.json'), JSON.stringify(items, null, 2), 'utf8');
  const results = [];
  for (const [n, it] of items.entries()) {
    onProgress({ step: n + 1, total: items.length, text: `Instalando ${it.device || it.title}…` });
    const dir = path.join(root, `${String(n + 1).padStart(2, '0')}_${(it.inf || 'windows').replace(/\.inf$/i, '')}`);
    let res, r;
    try {
      const src = it.source === 'catalog' ? ['-CabPath', await downloadCab(it, dir), '-MatchId', it.hardwareId] : ['-UpdateId', it.updateId];
      r = await powershell(['-File', path.join(PS_DIR, 'drivers-install.ps1'), ...src, '-InstanceId', it.instanceId,
        '-Inf', it.inf || '', '-Class', it.class || '', '-BackupDir', dir]);
    } catch (err) { r = { stdout: JSON.stringify({ ok: false, error: err.message }) }; }
    try { res = parseJson(r.stdout, '{'); } catch (err) { res = { ok: false, error: err.message }; }
    results.push({ id: it.id, device: it.device, title: it.title, ...res });
    if (!res.ok) break;   // si uno falla, no se sigue con los demás
  }
  lastScan = new Map(); catalogPending.clear();
  return { results, restorePoint, backupDir: root, pending: items.length - results.length };
}

module.exports = { scan, install, installNvidia, setDataDir, ALLOWED_URLS, nvidiaVersion };
