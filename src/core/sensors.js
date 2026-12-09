'use strict';
// Monitor en vivo: lanza bin\sensores\sensores.exe (LibreHardwareMonitor) y reenvía una lectura por segundo.
// Desde la 2.1 también mueve ventiladores, solo cuando la sección Ventiladores se lo pide (ver core/fans.js).
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const EXE = path.join(__dirname, '..', 'bin', 'sensores', 'sensores.exe').replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked');
let proc = null;

function available() { return fs.existsSync(EXE); }

function start(onData, onError) {
  if (proc) return true;
  if (!available()) throw new Error('Falta el lector de sensores');
  proc = spawn(EXE, ['--loop', '1000'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      try { onData(JSON.parse(line)); } catch { /* línea incompleta */ }
    }
  });
  proc.on('exit', (code) => { if (proc && code) onError && onError(`El lector de sensores se cerró (código ${code})`); proc = null; });
  proc.on('error', (e) => { onError && onError(e.message); proc = null; });
  return true;
}

function send(line) { if (!proc) return false; try { proc.stdin.write(line + '\n'); return true; } catch { return false; } }
const running = () => !!proc;

function stop() {
  if (!proc) return;
  const p = proc; proc = null;
  try { p.stdin.write('auto all\n'); } catch { /* ya cerrado */ }   // los ventiladores vuelven a la placa madre
  try { p.stdin.end(); } catch { /* ya cerrado */ }
  setTimeout(() => { try { p.kill(); } catch { /* ya terminó */ } }, 4000);
}

// ---------- Instalar PawnIO (controlador para leer el procesador y la placa) ----------
// Se descarga siempre la última versión oficial (GitHub de su autor), se comprueba la firma digital
// de Windows y se abre su instalador normal: el usuario lo ve y lo confirma.
const os = require('os');
const { powershell } = require('./fsutil');
const PAWNIO_URL = 'https://github.com/namazso/PawnIO.Setup/releases/latest/download/PawnIO_setup.exe';

async function pawnioInstalled() {
  const r = await powershell(['-Command', "Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\PawnIO'"]);
  return /True/i.test(r.stdout);
}

// Si la ventana de un programa es más grande que la pantalla (p. ej. 1024x768), la achica manteniendo
// la proporción y la centra en el área útil, para que se vean sus botones.
function fitWindow(pid) {
  const ps = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System; using System.Runtime.InteropServices;
public class FitW {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int hh, bool rp);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public struct R { public int L, T, Ri, B; }
}
'@
[FitW]::SetProcessDPIAware() | Out-Null
$h = [IntPtr]::Zero
for ($i = 0; $i -lt 60 -and $h -eq [IntPtr]::Zero; $i++) { Start-Sleep -Milliseconds 250; $p = Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue; if (-not $p) { exit }; $h = $p.MainWindowHandle }
if ($h -eq [IntPtr]::Zero) { exit }
Start-Sleep -Milliseconds 500
$r = New-Object FitW+R; [FitW]::GetWindowRect($h, [ref]$r) | Out-Null
$wa = [System.Windows.Forms.Screen]::FromHandle($h).WorkingArea
$w0 = $r.Ri - $r.L; $h0 = $r.B - $r.T
if ($w0 -le $wa.Width -and $h0 -le $wa.Height -and $r.L -ge $wa.X -and $r.T -ge $wa.Y) { exit }
$k = [math]::Min([double]1, [math]::Min([double]($wa.Width - 20) / $w0, [double]($wa.Height - 20) / $h0))
$nw = [int]($w0 * $k); $nh = [int]($h0 * $k)
[FitW]::MoveWindow($h, $wa.X + [int](($wa.Width - $nw) / 2), $wa.Y + [int](($wa.Height - $nh) / 2), $nw, $nh, $true) | Out-Null`;
  powershell(['-Command', ps]).catch(() => {});
}

async function installPawnio(onStep = () => {}) {
  const dir = path.join(os.tmpdir(), 'LimpiadorDico');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'PawnIO_setup.exe');

  onStep('Descargando PawnIO desde su página oficial…');
  const res = await fetch(PAWNIO_URL, { redirect: 'follow' });
  if (!res.ok) throw new Error(`No se pudo descargar (HTTP ${res.status}). Prueba con el botón de la página oficial.`);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));

  onStep('Comprobando la firma digital…');
  const sig = await powershell(['-Command', `$s = Get-AuthenticodeSignature -LiteralPath '${file.replace(/'/g, "''")}'; "$($s.Status)|$($s.SignerCertificate.Subject)"`]);
  const [status, subject = ''] = sig.stdout.trim().split('|');
  if (status !== 'Valid') {
    fs.rmSync(file, { force: true });
    throw new Error(`El archivo descargado no tiene una firma válida (${status || 'sin firma'}). No se instaló nada.`);
  }

  onStep('Se abrió el instalador de PawnIO: sigue sus pasos.');
  stop(); // el lector tiene que reabrirse para usar el controlador nuevo
  // En pantallas pequeñas la ventana del instalador no cabe y no se ve el botón de cerrar:
  // en cuanto PawnIO queda instalado, se cierra sola.
  await new Promise((resolve, reject) => {
    const p = spawn(file, [], { windowsHide: false });
    fitWindow(p.pid);
    let done = false;
    const finish = () => { if (!done) { done = true; clearInterval(timer); resolve(); } };
    const timer = setInterval(async () => {
      if (await pawnioInstalled()) {
        clearInterval(timer);
        setTimeout(() => { try { p.kill(); } catch { /* ya cerrado */ } finish(); }, 3000);
      }
    }, 2000);
    p.on('exit', finish); p.on('error', (e) => { clearInterval(timer); reject(e); });
  });
  fs.rmSync(file, { force: true });
  return { installed: await pawnioInstalled(), signer: subject };
}

module.exports = { start, stop, send, running, available, pawnioInstalled, installPawnio };
