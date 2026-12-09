'use strict';
// Control de ventiladores (al estilo FanControl): curvas, controles y el motor que los mueve.
// Corre en el proceso principal con cada lectura del lector de sensores (≈1 s). Misma configuración que
// Dico PC Suite Pro: Documentos\LimpiadorDico\ventiladores.json.
const fs = require('fs');
const path = require('path');

let file = null;
const setDataDir = (d) => { file = path.join(d, 'ventiladores.json'); };

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const TYPES = ['graph', 'linear', 'fixed', 'mix'];

function preset(id) {
  return { id, name: 'Equilibrar', type: 'graph', src: 'max', pts: [[35, 30], [50, 40], [65, 65], [75, 85], [85, 100]],
    t1: 40, p1: 30, t2: 80, p2: 100, fixed: 50, mix: [], mixAvg: false, hyst: 2, up: 8, down: 3 };
}
function newCurve(id, name) { return { ...preset(id), name }; }
function normCurve(c) {
  const d = preset(c.id); const x = { ...d, ...c };
  if (!TYPES.includes(x.type)) x.type = 'graph';
  if (!Array.isArray(x.pts) || x.pts.length < 2) x.pts = d.pts;
  if (!Array.isArray(x.mix)) x.mix = [];
  return x;
}
function load() {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { on: !!j.on, curves: (j.curves || []).filter((c) => c && c.id).map(normCurve), controls: j.controls || {} };
  } catch { return { on: false, curves: [], controls: {} }; }
}
function save(c) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(c, null, 2), 'utf8'); }

// ---------- lo que hay en la PC ----------
const tempOk = (n, v) => v > 0 && v < 150 && !/distance|tjmax|limit|critical/i.test(n);
function readHw(data) {
  const h = { controls: [], fans: [], temps: [], cpu: -1, gpu: -1 };
  let cpuPkg = -1, cpuAny = -1, gpuCore = -1, gpuAny = -1;
  for (const hw of (data && data.hw) || []) {
    for (const s of hw.sensors || []) {
      const v = s.value == null ? -1 : s.value;
      if (s.ctl) h.controls.push({ id: s.id, name: s.name, hw: hw.name, hwType: hw.type, value: s.value == null ? -1 : s.value, mine: !!s.ctl.mine, index: s.index || 0 });
      else if (s.type === 'Fan') h.fans.push({ id: s.id, name: s.name, hw: hw.name, value: Math.max(0, v), index: s.index || 0 });
      else if (s.type === 'Temperature' && tempOk(s.name, v)) {
        h.temps.push({ id: s.id, name: s.name, hw: hw.name, value: v });
        if (hw.type === 'Cpu') { cpuAny = Math.max(cpuAny, v); if (/package|tctl|tdie/i.test(s.name)) cpuPkg = Math.max(cpuPkg, v); }
        if (/^Gpu/.test(hw.type)) { gpuAny = Math.max(gpuAny, v); if (/core/i.test(s.name)) gpuCore = Math.max(gpuCore, v); }
      }
    }
  }
  h.cpu = cpuPkg >= 0 ? cpuPkg : cpuAny; h.gpu = gpuCore >= 0 ? gpuCore : gpuAny;
  return h;
}
function autoPair(c, hw) {
  const a = hw.fans.find((f) => f.hw === c.hw && f.index === c.index); if (a) return a.id;
  const b = hw.fans.find((f) => f.hw === c.hw); return b ? b.id : '';
}

// ---------- curvas ----------
function curveTemp(c, hw) {
  if (c.src === 'cpu') return hw.cpu; if (c.src === 'gpu') return hw.gpu;
  if (!c.src || c.src === 'max') return Math.max(hw.cpu, hw.gpu);
  const t = hw.temps.find((x) => x.id === c.src); return t ? t.value : -1;
}
function interp(p, t) {
  if (!p.length) return 100; if (t <= p[0][0]) return p[0][1]; if (t >= p[p.length - 1][0]) return p[p.length - 1][1];
  for (let i = 1; i < p.length; i++) if (t <= p[i][0]) { const [a, pa] = p[i - 1], [b, pb] = p[i]; return b > a ? pa + (pb - pa) * (t - a) / (b - a) : pb; }
  return p[p.length - 1][1];
}
function evalCurve(cfg, c, hw, used, depth = 0) {
  if (c.type === 'fixed') return clamp(c.fixed, 0, 100);
  if (c.type === 'mix') {
    if (depth > 4) return 100; let best = 0, sum = 0, n = 0;
    for (const id of c.mix) { const o = cfg.curves.find((x) => x.id === id); if (!o || o.id === c.id) continue; const v = evalCurve(cfg, o, hw, used, depth + 1); best = Math.max(best, v); sum += v; n++; }
    return n ? (c.mixAvg ? sum / n : best) : 50;
  }
  const t = curveTemp(c, hw); if (t < 0) return 100;   // sin temperatura: a fondo, por las dudas
  // Histéresis: sube enseguida; para bajar espera a que la temperatura baje «hyst» grados.
  let u = used[c.id] === undefined ? t : used[c.id]; if (t > u || t < u - c.hyst) u = t; used[c.id] = u;
  if (c.type === 'linear') { if (c.t2 <= c.t1) return t >= c.t2 ? c.p2 : c.p1; return clamp(c.p1 + (c.p2 - c.p1) * (u - c.t1) / (c.t2 - c.t1), Math.min(c.p1, c.p2), Math.max(c.p1, c.p2)); }
  return clamp(interp([...c.pts].sort((a, b) => a[0] - b[0]), u), 0, 100);
}

// ---------- motor ----------
let cfg = null;
const eng = { out: {}, used: {}, sentAt: {}, testUntil: {}, emergency: false, last: 0 };
const config = () => { if (!cfg) cfg = load(); return cfg; };
function active() { return config().on || Object.keys(eng.testUntil).length > 0; }

function step(hw, now, dt) {
  const c = config(); const cmds = ['ping'];
  eng.emergency = hw.cpu >= 95 || hw.gpu >= 88;
  for (const k of hw.controls) {
    const fc = c.controls[k.id]; const cv = fc && fc.curve ? c.curves.find((x) => x.id === fc.curve) : null;
    const testing = eng.testUntil[k.id] && now < eng.testUntil[k.id];
    if (!((c.on && cv) || testing)) { if (k.id in eng.out) { cmds.push(`auto ${k.id}`); delete eng.out[k.id]; delete eng.sentAt[k.id]; } continue; }
    let target = testing || eng.emergency ? 100 : clamp(evalCurve(c, cv, hw, eng.used), fc.min || 0, Math.max(fc.min || 0, fc.max == null ? 100 : fc.max));
    const cur = k.id in eng.out ? eng.out[k.id] : (k.value >= 0 ? k.value : target);
    let v = target;
    if (!testing && !eng.emergency && cv) { v = Math.min(v, cur + cv.up * dt); v = Math.max(v, cur - cv.down * dt); }
    v = Math.round(clamp(v, 0, 100));
    if (!(k.id in eng.out) || Math.abs(eng.out[k.id] - v) >= 1 || now - (eng.sentAt[k.id] || 0) >= 3000) { cmds.push(`set ${k.id} ${v}`); eng.sentAt[k.id] = now; }
    eng.out[k.id] = v;
  }
  for (const id of Object.keys(eng.testUntil)) if (now >= eng.testUntil[id]) delete eng.testUntil[id];
  return cmds;
}
function tick(data, send) {
  if (!data || !(data.v >= 2)) return;
  const now = Date.now(); const dt = eng.last ? clamp((now - eng.last) / 1000, 0.2, 3) : 1; eng.last = now;
  for (const c of step(readHw(data), now, dt)) send(c);
}
function releaseAll(send) { if (Object.keys(eng.out).length) send('auto all'); eng.out = {}; eng.sentAt = {}; eng.testUntil = {}; }
function setConfig(c, send) {
  cfg = { on: !!c.on, curves: (c.curves || []).map(normCurve), controls: c.controls || {} }; save(cfg);
  if (!cfg.on) releaseAll(send);
  return cfg;
}
function test(id, ms = 8000) { eng.testUntil[id] = Date.now() + ms; }
function state() { return { out: { ...eng.out }, testing: Object.keys(eng.testUntil), emergency: eng.emergency, on: config().on }; }

module.exports = { setDataDir, config, setConfig, tick, releaseAll, test, state, active, readHw, autoPair, evalCurve, curveTemp, newCurve, preset, step, eng };
