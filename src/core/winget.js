'use strict';
// Actualiza todos los programas con winget y va mandando la salida a la interfaz.
const { spawn } = require('child_process');

let proc = null;

function upgradeAll(onData) {
  return new Promise((resolve) => {
    if (proc) return resolve({ code: -1, error: 'Ya hay una actualización en curso.' });
    // chcp 65001 para que los acentos lleguen bien
    proc = spawn('cmd.exe', ['/d', '/s', '/c',
      'chcp 65001 >nul & winget upgrade --all --accept-source-agreements --accept-package-agreements --disable-interactivity'],
    { windowsHide: true, windowsVerbatimArguments: true });
    proc.stdout.on('data', (b) => onData(b.toString('utf8')));
    proc.stderr.on('data', (b) => onData(b.toString('utf8')));
    proc.on('error', (err) => { proc = null; resolve({ code: -1, error: err.message }); });
    proc.on('close', (code) => { proc = null; resolve({ code }); });
  });
}

function stop() {
  if (!proc) return false;
  spawn('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true });
  return true;
}

module.exports = { upgradeAll, stop };
