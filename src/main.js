'use strict';
const { app, BrowserWindow, ipcMain, shell, clipboard, dialog, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const cleaner = require('./core/cleaner');
const registry = require('./core/registry');
const settings = require('./core/settings');
const winget = require('./core/winget');
const devices = require('./core/devices');
const drivers = require('./core/drivers');
const startup = require('./core/startup');
const sysbackup = require('./core/sysbackup');
const optimize = require('./core/optimize');
const sensors = require('./core/sensors');
const fans = require('./core/fans');
const uninstaller = require('./core/uninstaller');
const files = require('./core/files');
const copy = require('./core/copy');
const snapshots = require('./core/snapshots');
const disks = require('./core/disks');
const finder = require('./core/finder');
const repair = require('./core/repair');
const unlock = require('./core/unlock');
const { run } = require('./core/fsutil');
const { nativeImage } = require('electron');

let win;
// La app se llamaba "Limpiador Dico": se sigue usando su misma carpeta de configuración para no perder nada.
app.setPath('userData', path.join(app.getPath('appData'), 'Limpiador Dico'));

// La app necesita permisos de administrador (registro HKLM, C:\Windows\Temp…).
// Si se abrió sin ellos, se vuelve a lanzar pidiendo elevación; si el usuario dice que no, sigue con permisos limitados.
function relaunchAsAdmin() {
  if (process.platform !== 'win32' || !app.isPackaged) return false;
  const { spawnSync } = require('child_process');
  if (spawnSync('net.exe', ['session'], { windowsHide: true }).status === 0) return false;
  const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `Start-Process -FilePath '${exe.replace(/'/g, "''")}' -Verb RunAs`], { windowsHide: true });
  return r.status === 0;
}
if (relaunchAsAdmin()) app.exit(0);

function createWindow() {
  // En pantallas chicas (1024x768, 1366x768) la ventana se ajusta al área libre sobre la barra de tareas.
  const wa = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: Math.min(1180, wa.width),
    height: Math.min(760, wa.height),
    minWidth: Math.min(960, wa.width),
    minHeight: Math.min(640, wa.height),
    center: true,
    backgroundColor: '#070a14',
    title: 'Dico PC Suite',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#070a14', symbolColor: '#c9d3ff', height: 38 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setMenuBarVisibility(false);
  // La copia del sistema sigue aunque se cierre la app, pero mejor avisar.
  let closeOk = false;
  win.on('close', (e) => {
    if (closeOk) return;
    e.preventDefault();
    sysbackup.isRunning().catch(() => false).then(async (running) => {
      if (running) {
        // El aviso lo dibuja la propia app (mismo estilo que el resto), no el diálogo de Windows.
        const ok = await new Promise((resolve) => {
          ipcMain.once('app:closeAnswer', (_e, yes) => resolve(!!yes));
          win.webContents.send('app:askClose');
        });
        if (!ok) return;
      }
      closeOk = true; win.close();
    });
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

let dataDir = '';
app.whenReady().then(() => {
  dataDir = path.join(app.getPath('documents'), 'LimpiadorDico');
  cleaner.setDataDir(dataDir);
  registry.setDataDir(dataDir);
  settings.setDataDir(dataDir);
  devices.setDataDir(dataDir);
  drivers.setDataDir(dataDir);
  sysbackup.setDataDir(dataDir);
  optimize.setDataDir(dataDir);
  uninstaller.setDataDir(dataDir);
  finder.setDataDir(dataDir);
  fans.setDataDir(dataDir);
  repair.setDataDir(dataDir);
  createWindow();
  if (fans.config().on) { try { startSensors(); } catch { /* sin lector */ } }
});
app.on('window-all-closed', () => { fans.releaseAll(sensors.send); sensors.stop(); app.quit(); });

// ---------- Diagnóstico: Documentos\LimpiadorDico\diagnostico.log ----------
// Anota cada análisis (cuánto tardó y cuánto encontró) y si la ventana se trabó, para poder ver qué pasó en otra PC.
let phase = 'inicio';
function diag(text) {
  try {
    const dir = path.join(app.getPath('documents'), 'LimpiadorDico');
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, 'diagnostico.log');
    try { if (fs.statSync(f).size > 512 * 1024) fs.renameSync(f, f + '.anterior'); } catch { /* no existe */ }
    const d = new Date();
    fs.appendFileSync(f, `${d.toLocaleString('es-UY')}  ${text}\r\n`);
  } catch { /* nunca frenar la app por el log */ }
}
const timed = (name, fn) => async (...args) => {
  const t0 = Date.now(); phase = name; diag(`${name}: empieza`);
  try {
    const r = await fn(...args);
    const n = Array.isArray(r) ? r.length : '';
    const total = Array.isArray(r) ? r.reduce((a, x) => a + (x.count || 0), 0) : '';
    diag(`${name}: terminó en ${((Date.now() - t0) / 1000).toFixed(1)} s${n !== '' ? ` · ${n} grupos/elementos` : ''}${total ? ` · ${total} en total` : ''}`);
    return r;
  } catch (err) { diag(`${name}: ERROR en ${((Date.now() - t0) / 1000).toFixed(1)} s: ${err.message || err}`); throw err; } finally { phase = 'libre'; }
};
// Si el proceso principal se queda sin responder más de 2 s, se anota en qué estaba.
{ let last = Date.now(); setInterval(() => { const lag = Date.now() - last - 1000; if (lag > 2000) diag(`AVISO: el programa estuvo trabado ${(lag / 1000).toFixed(1)} s (en: ${phase})`); last = Date.now(); }, 1000).unref(); }
app.whenReady().then(() => {
  diag(`---- Dico PC Suite ${app.getVersion()} · Windows ${require('os').release()} · ${require('os').cpus().length} núcleos · ${(require('os').totalmem() / 2 ** 30).toFixed(1)} GB RAM`);
  app.on('browser-window-created', (_e, w) => {
    w.on('unresponsive', () => diag(`AVISO: la ventana dejó de responder (en: ${phase})`));
    w.on('responsive', () => diag('La ventana volvió a responder'));
    w.webContents.on('render-process-gone', (_e2, d) => diag(`ERROR: la pantalla se cerró (${d.reason})`));
  });
});

const progress = (p) => win && win.webContents.send('progress', p);

// ---------- Proceso de trabajo para lo pesado ----------
const { Worker } = require('worker_threads');
let heavy = null, heavySeq = 0;
const pending = new Map();
function heavyWorker() {
  if (heavy) return heavy;
  const file = path.join(__dirname, 'core', 'heavy-worker.js').replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked');
  heavy = new Worker(file, { workerData: { dataDir } });
  heavy.on('message', (m) => {
    if (m.clipboard) { clipboard.clear(); return; }
    const p = pending.get(m.id);
    if (!p) return;
    if ('progress' in m) { if (p.onProgress) p.onProgress(m.progress); return; }
    pending.delete(m.id);
    m.ok ? p.resolve(m.data) : p.reject(new Error(m.error));
  });
  const fail = (err) => {
    diag(`ERROR en el proceso de trabajo: ${err && err.message ? err.message : err}`);
    for (const p of pending.values()) p.reject(new Error('El análisis se interrumpió. Probá de nuevo.'));
    pending.clear(); heavy = null;
  };
  heavy.on('error', fail);
  heavy.on('exit', (code) => { if (heavy) fail(`salió con código ${code}`); });
  return heavy;
}
// Llama a mod.fn(...args) dentro del proceso de trabajo. '__progress__' en args = función de progreso.
function inWorker(mod, fn, args = [], onProgress = null) {
  return new Promise((resolve, reject) => {
    const id = ++heavySeq;
    pending.set(id, { resolve, reject, onProgress });
    heavyWorker().postMessage({ id, mod, fn, args });
  });
}
const guard = (fn) => async (...args) => {
  try { return { ok: true, data: await fn(...args) }; } catch (err) { return { ok: false, error: err.message || String(err) }; }
};

ipcMain.handle('app:isAdmin', guard(async () => (await run('net.exe', ['session'])).code === 0));
ipcMain.handle('app:reveal', guard(async (_e, p) => shell.showItemInFolder(p)));
ipcMain.handle('app:openPath', guard(async (_e, p) => shell.openPath(p)));
ipcMain.handle('app:openData', guard(async (_e, sub) => {
  const dir = path.join(app.getPath('documents'), 'LimpiadorDico', path.basename(sub || ''));
  fs.mkdirSync(dir, { recursive: true });
  return shell.openPath(dir);
}));

ipcMain.handle('clean:scan', guard((_e, group) => timed(`Análisis ${group === 'junk' ? 'archivos basura' : 'privacidad'}`, () => inWorker('cleaner', 'scan', [group, settings.get(), '__progress__'], progress))()));
ipcMain.handle('clean:run', guard((_e, group, ids) => timed(`Limpieza ${group}`, () => inWorker('cleaner', 'clean', [group, ids, '__cleanOpts__', '__progress__'], progress))()));

ipcMain.handle('browsers:close', guard(async (_e, names) => {
  const answer = await dialog.showMessageBox(win, {
    type: 'question', buttons: ['Cerrar', 'Cancelar'], defaultId: 0, cancelId: 1,
    title: 'Cerrar programas', message: `Se cerrarán: ${names.join(', ')}`, detail: 'Guarda lo que tengas abierto antes de continuar.',
  });
  if (answer.response !== 0) return false;
  for (const n of names) await run('taskkill.exe', ['/IM', n, '/F']);
  return true;
}));

ipcMain.handle('registry:scan', guard(timed('Análisis del registro', () => registry.scan(settings.get(), progress))));
ipcMain.handle('registry:clean', guard((_e, ids) => registry.clean(ids, settings.get())));
ipcMain.handle('registry:deleteBackup', guard((_e, dir) => registry.removeBackup(dir)));

ipcMain.handle('devices:scan', guard(() => devices.scan(settings.get())));
ipcMain.handle('devices:clean', guard((_e, ids) => devices.clean(ids, settings.get())));
ipcMain.handle('devices:ignore', guard(async (_e, instanceId) => settings.save({ deviceIgnore: [...new Set([...(settings.get().deviceIgnore || []), instanceId])] })));
ipcMain.handle('drivers:scan', guard(() => drivers.scan()));
ipcMain.handle('drivers:install', guard((_e, ids) => drivers.install(ids, settings.get(), progress)));
ipcMain.handle('drivers:nvidia', guard(async () => {
  const file = await drivers.installNvidia(app.getPath('downloads'), settings.get(), progress);
  const err = await shell.openPath(file);
  if (err) throw new Error(err);
  return file;
}));
ipcMain.handle('startup:scan', guard(() => startup.scan((p) => fileIcon(p))));
ipcMain.handle('startup:set', guard((_e, id, on) => startup.setEnabled(id, on)));
ipcMain.handle('optimize:scan', guard(() => optimize.scan(progress)));
ipcMain.handle('disks:list', guard(() => disks.list()));
ipcMain.handle('finder:status', guard(() => inWorker('finder', 'status')));
ipcMain.handle('finder:index', guard((_e, drives) => timed('Indexar buscador', () => inWorker('finder', 'build', [drives, '__progress__'], (p) => win && win.webContents.send('finder:progress', p)))()));
ipcMain.handle('finder:cancel', guard(() => inWorker('finder', 'cancel')));
ipcMain.handle('finder:search', guard((_e, q, drives, opts) => inWorker('finder', 'search', [q, drives, opts])));
// Buscar DENTRO de los archivos: un proceso por búsqueda; cancelar o buscar otra cosa lo cierra.
let inside = null;
function stopInside() {
  if (!inside) return;
  const { worker, resolve } = inside; inside = null;
  worker.terminate(); resolve({ cancelled: true });
}
ipcMain.handle('finder:insideCancel', guard(async () => stopInside()));
ipcMain.handle('finder:inside', guard((_e, id, o) => timed('Buscar dentro de los archivos', () => new Promise((resolve, reject) => {
  stopInside();
  const general = !o.folder;
  const roots = general ? (o.drives || []).filter((d) => /^[A-Z]$/.test(d)).map((d) => `${d}:\\`) : [String(o.folder)];
  const file = path.join(__dirname, 'core', 'content-worker.js').replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked');
  const worker = new Worker(file, { workerData: { query: o.query, type: o.type, roots, general } });
  const me = inside = { worker, resolve };
  const end = (fn, v) => { if (inside !== me) return; inside = null; worker.terminate(); fn(v); };
  worker.on('message', (m) => {
    if (inside !== me) return;
    if (m.progress) { if (win) win.webContents.send('finder:insideProgress', { id, ...m.progress }); return; }
    m.ok ? end(resolve, m.data) : end(reject, new Error(m.error));
  });
  worker.on('error', (err) => end(reject, err));
  worker.on('exit', () => end(reject, new Error('La búsqueda se interrumpió. Probá de nuevo.')));
}))()));
// Buscador: manda un archivo o carpeta a la Papelera (nunca borra definitivo). Protege Windows y raíces de disco.
ipcMain.handle('finder:trash', guard(async (_e, p) => {
  const full = path.resolve(String(p || ''));
  const low = full.toLowerCase();
  const sys = (process.env.SystemRoot || 'C:\\Windows').toLowerCase();
  const prot = [sys, 'c:\\program files', 'c:\\program files (x86)', 'c:\\programdata', 'c:\\users', (process.env.USERPROFILE || '').toLowerCase(), path.join(sys, '..', 'boot').toLowerCase()];
  if (/^[a-z]:\\?$/i.test(full)) throw new Error('No se puede borrar un disco entero.');
  if (prot.some((x) => low === x || low.startsWith(sys + '\\'))) throw new Error('Es una carpeta de Windows protegida.');
  if (/\\(\$recycle\.bin|system volume information)(\\|$)/i.test(full)) throw new Error('Es una carpeta del sistema.');
  const st = await fs.promises.stat(full);
  await shell.trashItem(full);
  return { isDir: st.isDirectory(), size: st.isFile() ? st.size : 0 };
}));
ipcMain.handle('optimize:apply', guard((_e, ids) => optimize.apply(ids, progress)));
// Puesta a punto: punto de restauración antes de arreglar (Windows crea como mucho uno cada 24 h: si ya hay uno reciente, no hace otro).
ipcMain.handle('tuneup:restorePoint', guard(async () => {
  const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "Checkpoint-Computer -Description 'Dico PC Suite: antes de la puesta a punto' -RestorePointType MODIFY_SETTINGS -ErrorAction Stop -WarningAction SilentlyContinue"]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split(/\r?\n/)[0] || 'Windows no creó el punto de restauración');
  return true;
}));
// Una sola lectura por segundo para todos: el motor de ventiladores decide y la pantalla la dibuja.
let sensorRetry = 0;
function startSensors() {
  return sensors.start(
    (d) => { sensorRetry = 0; try { fans.tick(d, sensors.send); } catch { /* sigue */ } d.fans = fans.state(); if (win) win.webContents.send('sensors:data', d); },
    (msg) => {
      if (win) win.webContents.send('sensors:data', { error: msg });
      // Si los ventiladores dependen de Dico y el lector se cayó, se vuelve a abrir.
      if (fans.active() && sensorRetry++ < 5) setTimeout(() => { try { startSensors(); } catch { /* nada */ } }, 2000);
    },
  );
}
ipcMain.handle('sensors:start', guard(async () => startSensors()));
ipcMain.handle('sensors:stop', guard(async () => { if (!fans.active()) sensors.stop(); }));   // con el control activo sigue leyendo
ipcMain.handle('fans:get', guard(async () => fans.config()));
ipcMain.handle('fans:save', guard(async (_e, c) => { const r = fans.setConfig(c, sensors.send); if (r.on && !sensors.running()) startSensors(); return r; }));
ipcMain.handle('fans:test', guard(async (_e, id) => { fans.test(String(id)); if (!sensors.running()) startSensors(); return true; }));
ipcMain.handle('sensors:pawnio', guard(async () => shell.openExternal('https://pawnio.eu/')));
ipcMain.handle('sensors:installPawnio', guard(() => sensors.installPawnio((text) => win && win.webContents.send('sensors:data', { installing: text }))));
ipcMain.handle('app:openUrl', guard(async (_e, url) => { if (drivers.ALLOWED_URLS.has(url)) await shell.openExternal(url); }));
ipcMain.handle('winget:upgrade', guard(() => winget.upgradeAll((text) => win && win.webContents.send('winget:data', text))));
ipcMain.handle('winget:stop', guard(async () => winget.stop()));
ipcMain.handle('repair:run', guard((_e, ids, rp) => timed('Reparar Windows', () => repair.runTasks(ids, !!rp, (text) => win && win.webContents.send('repair:data', text)))()));
ipcMain.handle('repair:stop', guard(async () => repair.stop()));
ipcMain.handle('repair:reboot', guard(async () => {
  const answer = await dialog.showMessageBox(win, {
    type: 'question', buttons: ['Reiniciar', 'Cancelar'], defaultId: 0, cancelId: 1,
    title: 'Reiniciar el equipo', message: 'El equipo se va a reiniciar en 10 segundos.', detail: 'Guarda lo que tengas abierto antes de continuar.',
  });
  if (answer.response !== 0) return false;
  await run('shutdown.exe', ['/r', '/t', '10', '/c', 'Dico PC Suite: reinicio para terminar la reparación']);
  return true;
}));
// Desbloquear archivos: quién traba un archivo o carpeta, y cerrar ese programa (siempre con confirmación).
ipcMain.handle('unlock:pick', guard(async (_e, folder) => {
  const r = await dialog.showOpenDialog(win, {
    title: folder ? 'Elegir la carpeta trabada' : 'Elegir el archivo trabado',
    properties: [folder ? 'openDirectory' : 'openFile'],
  });
  return r.canceled ? null : r.filePaths[0];
}));
ipcMain.handle('unlock:scan', guard((_e, p) => unlock.scan(p)));
ipcMain.handle('unlock:close', guard(async (_e, pids) => {
  const list = unlock.info(pids);
  if (!list.length) return [];
  const names = list.map((p) => p.app || p.name || `PID ${p.pid}`);
  const answer = await dialog.showMessageBox(win, {
    type: 'warning', buttons: ['Cerrar', 'Cancelar'], defaultId: 1, cancelId: 1,
    title: 'Cerrar programas', message: `Se cerrarán: ${names.join(', ')}`,
    detail: 'Guarda lo que tengas abierto en esos programas antes de continuar: lo que no esté guardado se pierde.'
      + (list.some((p) => p.kind === 'explorer') ? '\n\nEl Explorador de Windows se cierra y se vuelve a abrir solo (la barra de tareas desaparece unos segundos).' : ''),
  });
  if (answer.response !== 0) return null;
  return unlock.close(pids);
}));
ipcMain.handle('sysbackup:targets', guard(() => sysbackup.targets()));
ipcMain.handle('sysbackup:create', guard((_e, letter) => sysbackup.create(letter, (text) => win && win.webContents.send('sysbackup:data', text))));
ipcMain.handle('sysbackup:attach', guard(() => sysbackup.attach((text) => win && win.webContents.send('sysbackup:data', text))));
ipcMain.handle('sysbackup:running', guard(() => sysbackup.runningSince()));
ipcMain.handle('sysbackup:stop', guard(() => sysbackup.stop()));
ipcMain.handle('sysbackup:recoveryDrive', guard(async () => sysbackup.recoveryDrive()));
ipcMain.handle('sysbackup:schedule', guard((_e, cfg) => sysbackup.schedule(cfg)));
ipcMain.handle('sysbackup:unschedule', guard(() => sysbackup.unschedule()));
ipcMain.handle('sysbackup:scheduleInfo', guard(() => sysbackup.scheduleInfo()));

// ---------- Herramientas traídas de DeepClean ----------
// Para un .ico Windows devuelve la hoja en blanco del "tipo de archivo": hay que abrir el dibujo (los de C:\Windows\Installer a veces no tienen extensión).
async function fileIcon(p) {
  if (/^(\.ico)?$/i.test(path.extname(p))) {
    const st = await fs.promises.stat(p);
    const b = st.size <= 3 * 1024 * 1024 ? await fs.promises.readFile(p) : Buffer.alloc(0);
    if (b.length > 22 && b.readUInt32LE(0) === 0x00010000) return `data:image/x-icon;base64,${b.toString('base64')}`;
    return null;
  }
  return (await app.getFileIcon(p, { size: 'normal' })).toDataURL();
}
const tool = (channel) => (p) => win && win.webContents.send(channel, p);
ipcMain.handle('uninst:list', guard(() => uninstaller.list(fileIcon)));
ipcMain.handle('uninst:restorePoint', guard((_e, name) => uninstaller.createRestorePoint(name)));
ipcMain.handle('uninst:run', guard((_e, key) => uninstaller.uninstall(key)));
ipcMain.handle('uninst:leftovers', guard((_e, key) => uninstaller.findLeftovers(key)));
ipcMain.handle('uninst:remove', guard((_e, ids, name) => uninstaller.removeLeftovers(ids, name)));
ipcMain.handle('apps:list', guard((_e, all) => uninstaller.listApps(!!all)));
ipcMain.handle('apps:remove', guard((_e, names, all) => uninstaller.removeApps(names, !!all, progress)));

ipcMain.handle('files:pickFolder', guard(async (_e, title) => {
  const r = await dialog.showOpenDialog(win, { title: title || 'Elegir carpeta', properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
}));
ipcMain.handle('files:drives', guard(async () => 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => `${l}:\\`).filter((d) => fs.existsSync(d))));
ipcMain.handle('files:dupes', guard((_e, o) => timed('Duplicados', () => inWorker('files', 'duplicates', [o, '__progress__'], tool('files:progress')))()));
ipcMain.handle('files:images', guard((_e, o) => inWorker('files', 'images', [o, '__progress__'], tool('files:progress'))));
ipcMain.handle('files:cancel', guard(() => inWorker('files', 'cancel')));
ipcMain.handle('files:remove', guard((_e, paths, toTrash) => files.remove(paths, toTrash !== false, (p) => shell.trashItem(p), progress)));
ipcMain.handle('files:thumb', guard(async (_e, p) => {
  try { return (await nativeImage.createThumbnailFromPath(p, { width: 180, height: 180 })).toDataURL(); }
  catch { return fileIcon(p).catch(() => null); }
}));
ipcMain.handle('files:open', guard(async (_e, p) => shell.openPath(p)));

ipcMain.handle('copy:analyze', guard((_e, o) => copy.analyze(o)));
ipcMain.handle('copy:run', guard((_e, o, total) => {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0');
  const log = path.join(app.getPath('documents'), 'LimpiadorDico', 'Registros', `copia-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}.txt`);
  return copy.execute(o, total, tool('copy:progress'), log);
}));
ipcMain.handle('copy:stop', guard(async () => copy.stop()));

ipcMain.handle('snap:list', guard(() => snapshots.listShadows()));
ipcMain.handle('snap:delete', guard((_e, ids) => snapshots.deleteShadows(ids, progress)));
ipcMain.handle('snap:resize', guard((_e, drive, gb) => snapshots.resizeShadows(drive, gb)));
ipcMain.handle('wbk:list', guard(() => snapshots.listBackups(progress)));
ipcMain.handle('wbk:delete', guard((_e, paths) => snapshots.deleteBackups(paths, progress)));
ipcMain.handle('wbk:run', guard(() => snapshots.runWindowsBackup()));
ipcMain.handle('wbk:running', guard(() => snapshots.backupRunning()));
ipcMain.handle('wbk:open', guard(async (_e, configure) => snapshots.openWindowsBackup(!!configure)));

ipcMain.handle('settings:get', guard(async () => ({
  ...settings.get(),
  availableDrives: 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => `${l}:`).filter((d) => fs.existsSync(d + '\\')),
})));
ipcMain.handle('settings:save', guard((_e, values) => settings.save(values)));
ipcMain.handle('settings:reset', guard(() => settings.reset()));
ipcMain.handle('registry:backups', guard(() => registry.listBackups()));
ipcMain.handle('registry:restore', guard((_e, dir) => registry.restore(dir)));
