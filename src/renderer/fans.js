// Ventiladores (al estilo FanControl): controles, curvas con gráfico arrastrable y prueba de cada ventilador.
// El motor corre en el proceso principal (core/fans.js); esta pantalla edita la configuración y muestra el estado.
const api = window.api;
const { toast, esc } = window.ui;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const n0 = (v) => Math.round(v).toLocaleString('es');
const TYPES = [['graph', 'Gráfico (puntos)'], ['linear', 'Lineal'], ['fixed', 'Fija'], ['mix', 'Mezcla']];

let cfg = null, data = null, hw = null, structKey = '', showEmpty = false, visible = false;
const tests = {};   // id -> { name, rpm0, max }

// ---------- lectura (misma lógica que core/fans.js) ----------
const tempOk = (n, v) => v > 0 && v < 150 && !/distance|tjmax|limit|critical/i.test(n);
function readHw(d) {
  const h = { controls: [], fans: [], temps: [], cpu: -1, gpu: -1 }; let cp = -1, ca = -1, gc = -1, ga = -1;
  for (const x of (d && d.hw) || []) for (const s of x.sensors || []) {
    const v = s.value == null ? -1 : s.value;
    if (s.ctl) h.controls.push({ id: s.id, name: s.name, hw: x.name, hwType: x.type, value: v, index: s.index || 0 });
    else if (s.type === 'Fan') h.fans.push({ id: s.id, name: s.name, hw: x.name, value: Math.max(0, v), index: s.index || 0 });
    else if (s.type === 'Temperature' && tempOk(s.name, v)) {
      h.temps.push({ id: s.id, name: s.name, hw: x.name, value: v });
      if (x.type === 'Cpu') { ca = Math.max(ca, v); if (/package|tctl|tdie/i.test(s.name)) cp = Math.max(cp, v); }
      if (/^Gpu/.test(x.type)) { ga = Math.max(ga, v); if (/core/i.test(s.name)) gc = Math.max(gc, v); }
    }
  }
  h.cpu = cp >= 0 ? cp : ca; h.gpu = gc >= 0 ? gc : ga; return h;
}
const autoPair = (c) => { const a = hw.fans.find((f) => f.hw === c.hw && f.index === c.index); if (a) return a.id; const b = hw.fans.find((f) => f.hw === c.hw); return b ? b.id : ''; };
const isGpu = (c) => /^Gpu/.test(c.hwType);
const rpmOf = (c) => { const fc = cfg.controls[c.id] || {}; const fid = fc.fan || autoPair(c); const f = hw.fans.find((x) => x.id === fid); return f ? f.value : -1; };
function curveTemp(c) { if (c.src === 'cpu') return hw.cpu; if (c.src === 'gpu') return hw.gpu; if (!c.src || c.src === 'max') return Math.max(hw.cpu, hw.gpu); const t = hw.temps.find((x) => x.id === c.src); return t ? t.value : -1; }
function evalCurve(c, depth = 0) {
  if (c.type === 'fixed') return c.fixed;
  if (c.type === 'mix') { if (depth > 4) return 100; const v = c.mix.map((id) => cfg.curves.find((x) => x.id === id)).filter((o) => o && o.id !== c.id).map((o) => evalCurve(o, depth + 1)); return v.length ? (c.mixAvg ? v.reduce((a, b) => a + b, 0) / v.length : Math.max(...v)) : 50; }
  const t = curveTemp(c); if (t < 0) return 100;
  if (c.type === 'linear') { if (c.t2 <= c.t1) return t >= c.t2 ? c.p2 : c.p1; return Math.min(Math.max(c.p1 + (c.p2 - c.p1) * (t - c.t1) / (c.t2 - c.t1), Math.min(c.p1, c.p2)), Math.max(c.p1, c.p2)); }
  const p = [...c.pts].sort((a, b) => a[0] - b[0]); if (t <= p[0][0]) return p[0][1]; if (t >= p[p.length - 1][0]) return p[p.length - 1][1];
  for (let i = 1; i < p.length; i++) if (t <= p[i][0]) return p[i - 1][1] + (p[i][1] - p[i - 1][1]) * (t - p[i - 1][0]) / Math.max(1, p[i][0] - p[i - 1][0]);
  return 100;
}

async function save(rebuild = true) { const r = await api.fansSave(cfg); if (r.ok) cfg = r.data; else toast(`No se guardó: ${esc(r.error)}`, 6000); if (rebuild) { structKey = ''; render(); } }
const newId = () => { for (let i = 1; ; i++) if (!cfg.curves.some((c) => c.id === `c${i}`)) return `c${i}`; };
const preset = (id, name) => ({ id, name, type: 'graph', src: 'max', pts: [[35, 30], [50, 40], [65, 65], [75, 85], [85, 100]], t1: 40, p1: 30, t2: 80, p2: 100, fixed: 50, mix: [], mixAvg: false, hyst: 2, up: 8, down: 3 });
const ctl = (id) => (cfg.controls[id] = cfg.controls[id] || { curve: '', min: 0, max: 100, fan: '' });
const stepper = (key, v, unit) => `<span class="fan-step" data-step="${key}"><button class="ghost sm" data-d="-1">−</button><b>${n0(v)}${unit}</b><button class="ghost sm" data-d="1">+</button></span>`;

// ---------- dibujo ----------
function render() {
  const body = $('#fanBody'); if (!body || !cfg) return;
  if (!data) { body.innerHTML = '<div class="empty">Conectando con los sensores…</div>'; return; }
  if (data.error) { body.innerHTML = `<div class="empty">${esc(data.error)}</div>`; return; }
  if (!(data.v >= 2)) { body.innerHTML = '<div class="empty">Falta actualizar el lector de sensores para poder mover ventiladores.</div>'; return; }
  hw = readHw(data);
  const shown = [], empty = [];
  for (const c of hw.controls) { const e = !isGpu(c) && rpmOf(c) === 0 && !(data.fans && (c.id in data.fans.out || data.fans.testing.includes(c.id))); (e && !showEmpty ? empty : shown).push(c); if (e && showEmpty) empty.push(c); }
  const key = JSON.stringify([shown.map((c) => c.id), empty.map((c) => c.id), showEmpty, hw.temps.length, cfg.curves.map((c) => [c.id, c.type])]);
  if (key !== structKey) { structKey = key; build(body, shown, empty); }
  update(shown);
}

function build(body, shown, empty) {
  const curveOpts = (sel) => `<option value="">Placa madre (automático)</option>${cfg.curves.map((c) => `<option value="${esc(c.id)}"${c.id === sel ? ' selected' : ''}>Curva: ${esc(c.name)}</option>`).join('')}`;
  const srcOpts = (sel) => [['max', 'Lo más caliente (procesador o gráfica)'], ['cpu', 'Procesador'], ['gpu', 'Placa de video'], ...hw.temps.map((t) => [t.id, `${t.hw} · ${t.name}`])]
    .map(([v, t]) => `<option value="${esc(v)}"${v === (sel || 'max') ? ' selected' : ''}>${esc(t)}</option>`).join('');
  body.innerHTML = `
    <div class="fan-top glass"><label class="fan-switch"><input type="checkbox" data-on ${cfg.on ? 'checked' : ''}><i></i></label>
      <div><b data-ontext></b><div class="muted small" data-status></div></div></div>
    <div class="fan-emerg hidden" data-emerg>Temperatura muy alta: los ventiladores manejados por Dico van al 100 % hasta que baje.</div>
    <div class="fan-actions"><button class="primary sm" data-balance ${hw.controls.length ? '' : 'disabled'}>Equilibrar automáticamente</button>
      <button class="ghost sm" data-allauto ${hw.controls.length ? '' : 'disabled'}>Todo a la placa madre</button><button class="ghost sm" data-newcurve>Nueva curva</button></div>
    <h4 class="fan-h">Controles · ${hw.controls.length}</h4>
    ${hw.controls.length ? '' : `<div class="fan-card glass muted">${data.pawnio ? 'No se encontraron ventiladores que se puedan controlar desde Windows. Algunas placas solo dejan cambiarlos desde la BIOS.' : 'No se encontraron ventiladores controlables. Para los de la placa madre hace falta PawnIO: instalalo desde «Monitor en vivo».'}</div>`}
    <div class="fan-grid">${shown.map((c) => { const fc = ctl(c.id); return `
      <div class="fan-card glass" data-ctl="${esc(c.id)}">
        <div class="fan-head"><div><b>${esc(c.name)}</b><div class="muted small">${esc(c.hw)}</div></div><span class="fan-big" data-rpm>—</span></div>
        <div class="muted small" data-st></div>
        <div class="fan-row"><select data-curve>${curveOpts(fc.curve)}</select><button class="ghost sm" data-test>Probar</button></div>
        <div class="fan-row small"><span class="muted">Mín</span>${stepper('min', fc.min || 0, '%')}<span class="muted">Máx</span>${stepper('max', fc.max == null ? 100 : fc.max, '%')}</div>
      </div>`; }).join('')}</div>
    ${empty.length ? `<div class="fan-card glass fan-emptyline small"><span class="muted">${showEmpty ? 'Sin nada enchufado (0 RPM)' : 'Ocultos, sin nada enchufado (0 RPM)'}: ${esc(empty.map((c) => c.name).join(', '))}</span><button class="ghost sm" data-showempty>${showEmpty ? 'Ocultarlos' : 'Mostrarlos igual'}</button></div>` : ''}
    <h4 class="fan-h">Curvas · ${cfg.curves.length}</h4>
    ${cfg.curves.length ? '' : '<div class="fan-card glass muted">Todavía no hay curvas. Tocá «Equilibrar automáticamente» para empezar con una ya armada, o «Nueva curva».</div>'}
    ${cfg.curves.map((c) => `
      <div class="fan-curve glass" data-curveid="${esc(c.id)}">
        <div class="fan-cleft">
          <div class="fan-head"><input class="fan-name" data-name value="${esc(c.name)}" maxlength="30"><b class="fan-out" data-out></b></div>
          <select data-type>${TYPES.map(([v, t]) => `<option value="${v}"${v === c.type ? ' selected' : ''}>${t}</option>`).join('')}</select>
          ${c.type === 'graph' || c.type === 'linear' ? `<select data-src>${srcOpts(c.src)}</select>
            <div class="fan-row small"><span class="muted">Histéresis</span>${stepper('hyst', c.hyst, ' °C')}</div>
            <div class="fan-row small"><span class="muted">Sube por seg.</span>${stepper('up', c.up, ' %')}</div>
            <div class="fan-row small"><span class="muted">Baja por seg.</span>${stepper('down', c.down, ' %')}</div>` : ''}
          ${c.type === 'fixed' ? `<div class="fan-row small"><span class="muted">Velocidad</span>${stepper('fixed', c.fixed, ' %')}</div>` : ''}
          <button class="ghost sm" data-delcurve>Borrar curva</button>
        </div>
        <div class="fan-cright">${c.type === 'mix'
          ? `<p class="muted small">Usa la curva que pida más velocidad (o el promedio) entre:</p>${cfg.curves.filter((o) => o.id !== c.id).map((o) => `<label class="fan-chk"><input type="checkbox" data-mix="${esc(o.id)}" ${c.mix.includes(o.id) ? 'checked' : ''}> ${esc(o.name)}</label>`).join('')}
             <select data-mixfn><option value="max"${c.mixAvg ? '' : ' selected'}>Máximo</option><option value="avg"${c.mixAvg ? ' selected' : ''}>Promedio</option></select>`
          : '<canvas class="fan-chart" data-chart></canvas>'}</div>
      </div>`).join('')}
    ${cfg.curves.length ? '<p class="muted small">Arrastrá los puntos del gráfico para cambiar la curva. Si la temperatura del procesador pasa 95 °C o la de la gráfica 88 °C, los ventiladores manejados por Dico van al 100 %.</p>' : ''}`;
  wire(body);
}

function wire(body) {
  $('[data-on]', body).onchange = (e) => { cfg.on = e.target.checked; save(); };
  $('[data-balance]', body).onclick = () => {
    let c = cfg.curves.find((x) => x.name === 'Equilibrar'); if (!c) { c = preset(newId(), 'Equilibrar'); cfg.curves.push(c); }
    for (const k of hw.controls) { const fc = ctl(k.id); fc.curve = c.id; fc.min = Math.max(fc.min || 0, 25); }
    cfg.on = true; save(); toast('Listo: todos los ventiladores siguen la curva «Equilibrar» según lo más caliente (procesador o gráfica).', 6000);
  };
  $('[data-allauto]', body).onclick = () => { for (const k of Object.keys(cfg.controls)) cfg.controls[k].curve = ''; save(); };
  $('[data-newcurve]', body).onclick = () => { const id = newId(); cfg.curves.push(preset(id, `Curva ${id.slice(1)}`)); save(); };
  const se = $('[data-showempty]', body); if (se) se.onclick = () => { showEmpty = !showEmpty; structKey = ''; render(); };
  for (const card of $$('[data-ctl]', body)) {
    const id = card.dataset.ctl; const fc = ctl(id);
    $('[data-curve]', card).onchange = (e) => { fc.curve = e.target.value; if (fc.curve && !cfg.on) { cfg.on = true; toast('Se activó el control de ventiladores.', 4000); } save(); };
    $('[data-test]', card).onclick = async () => { const c = hw.controls.find((x) => x.id === id); const r0 = Math.max(0, rpmOf(c));
      tests[id] = { name: c.name, rpm0: r0, max: r0, hasRpm: rpmOf(c) >= 0 }; await api.fansTest(id); toast(`${esc(c.name)} va al 100 % durante 8 segundos. Al terminar te digo si cambió la velocidad.`, 6000); };
    for (const st of $$('[data-step]', card)) for (const b of $$('button', st)) b.onclick = () => {
      const k = st.dataset.step, d = Number(b.dataset.d) * 5; fc[k] = Math.min(100, Math.max(0, (k === 'max' ? (fc.max == null ? 100 : fc.max) : (fc.min || 0)) + d));
      if (k === 'min') fc.max = Math.max(fc.max == null ? 100 : fc.max, fc.min); else fc.min = Math.min(fc.min || 0, fc.max); save(); };
  }
  for (const box of $$('[data-curveid]', body)) {
    const c = cfg.curves.find((x) => x.id === box.dataset.curveid);
    $('[data-name]', box).onchange = (e) => { c.name = e.target.value.trim() || c.name; save(); };
    $('[data-type]', box).onchange = (e) => { c.type = e.target.value; save(); };
    const src = $('[data-src]', box); if (src) src.onchange = (e) => { c.src = e.target.value; save(); };
    const fn = $('[data-mixfn]', box); if (fn) fn.onchange = (e) => { c.mixAvg = e.target.value === 'avg'; save(); };
    for (const m of $$('[data-mix]', box)) m.onchange = () => { c.mix = m.checked ? [...new Set([...c.mix, m.dataset.mix])] : c.mix.filter((x) => x !== m.dataset.mix); save(); };
    $('[data-delcurve]', box).onclick = () => { cfg.curves = cfg.curves.filter((x) => x.id !== c.id); for (const k of Object.keys(cfg.controls)) if (cfg.controls[k].curve === c.id) cfg.controls[k].curve = ''; for (const o of cfg.curves) o.mix = o.mix.filter((x) => x !== c.id); save(); };
    const lim = { hyst: [0, 10, 1], up: [1, 100, 1], down: [1, 100, 1], fixed: [0, 100, 5] };
    for (const st of $$('[data-step]', box)) for (const b of $$('button', st)) b.onclick = () => { const k = st.dataset.step, [lo, hi, s] = lim[k]; c[k] = Math.min(hi, Math.max(lo, c[k] + Number(b.dataset.d) * s)); save(); };
    const cv = $('[data-chart]', box); if (cv) chartEvents(cv, c);
  }
}

// ---------- gráfico ----------
const G = { l: 42, t: 14, r: 14, b: 26 };
function geo(cv) { const w = cv.clientWidth, h = cv.clientHeight; return { w, h, X: (t) => G.l + (Math.min(100, Math.max(20, t)) - 20) / 80 * (w - G.l - G.r), Y: (p) => h - G.b - Math.min(100, Math.max(0, p)) / 100 * (h - G.t - G.b),
  T: (x) => 20 + (x - G.l) * 80 / (w - G.l - G.r), P: (y) => (h - G.b - y) * 100 / (h - G.t - G.b) }; }
const ptsOf = (c) => (c.type === 'graph' ? c.pts : c.type === 'linear' ? [[c.t1, c.p1], [c.t2, c.p2]] : [[20, c.fixed], [100, c.fixed]]);
function drawChart(cv, c, hover = -1, drag = -1) {
  const dpr = window.devicePixelRatio || 1; const { w, h, X, Y } = geo(cv); if (!w) return;
  if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
  g.font = '11px Segoe UI'; g.lineWidth = 1;
  for (let p = 0; p <= 100; p += 25) { g.strokeStyle = 'rgba(160,180,255,.10)'; g.beginPath(); g.moveTo(G.l, Y(p)); g.lineTo(w - G.r, Y(p)); g.stroke(); g.fillStyle = '#a7b0cc'; g.textAlign = 'right'; g.fillText(`${p}%`, G.l - 6, Y(p) + 4); }
  for (let t = 20; t <= 100; t += 20) { g.beginPath(); g.moveTo(X(t), G.t); g.lineTo(X(t), h - G.b); g.stroke(); g.textAlign = 'center'; g.fillText(`${t}°`, X(t), h - 8); }
  const p = [...ptsOf(c)].sort((a, b) => a[0] - b[0]);
  g.strokeStyle = '#6ee7ff'; g.lineWidth = 2.5; g.lineJoin = 'round'; g.beginPath(); g.moveTo(X(20), Y(p[0][1])); for (const q of p) g.lineTo(X(q[0]), Y(q[1])); g.lineTo(X(100), Y(p[p.length - 1][1])); g.stroke();
  const t = c.type === 'fixed' ? -1 : curveTemp(c);
  if (t > 0) { const o = evalCurve(c); g.strokeStyle = '#fbbf24'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(X(t), G.t); g.lineTo(X(t), h - G.b); g.stroke();
    g.fillStyle = '#fbbf24'; g.beginPath(); g.arc(X(t), Y(o), 5, 0, 7); g.fill(); g.textAlign = 'left'; g.fillText(`${n0(t)} °C → ${n0(o)} %`, X(t) + 8, G.t + 10); }
  if (c.type !== 'graph' && c.type !== 'linear') return;
  ptsOf(c).forEach((q, i) => { g.fillStyle = i === hover || i === drag ? '#ffffff' : '#6ee7ff'; g.strokeStyle = '#070a14'; g.lineWidth = 2; g.beginPath(); g.arc(X(q[0]), Y(q[1]), 6.5, 0, 7); g.fill(); g.stroke();
    if (i === hover || i === drag) { g.fillStyle = '#fff'; g.textAlign = 'center'; g.fillText(`${n0(q[0])} °C · ${n0(q[1])} %`, X(q[0]), Y(q[1]) - 14); } });
}
function chartEvents(cv, c) {
  let drag = -1, hover = -1;
  const near = (e) => { const r = cv.getBoundingClientRect(), { X, Y } = geo(cv), x = e.clientX - r.left, y = e.clientY - r.top; let best = -1, bd = 14;
    ptsOf(c).forEach((q, i) => { const d = Math.hypot(X(q[0]) - x, Y(q[1]) - y); if (d < bd) { bd = d; best = i; } }); return best; };
  cv.onpointermove = (e) => {
    if (drag < 0) { const h = near(e); if (h !== hover) { hover = h; cv.style.cursor = h >= 0 ? 'grab' : ''; drawChart(cv, c, hover); } return; }
    const r = cv.getBoundingClientRect(), { T, P } = geo(cv); let t = Math.round(T(e.clientX - r.left)), p = Math.round(Math.min(100, Math.max(0, P(e.clientY - r.top))));
    let lo = 20, hi = 100;
    if (c.type === 'graph') { const ord = c.pts.map((q, i) => [q[0], i]).sort((a, b) => a[0] - b[0]).map((x) => x[1]); const pos = ord.indexOf(drag); if (pos > 0) lo = c.pts[ord[pos - 1]][0] + 1; if (pos < ord.length - 1) hi = c.pts[ord[pos + 1]][0] - 1; c.pts[drag] = [Math.min(hi, Math.max(lo, t)), p]; }
    else if (drag === 0) { c.t1 = Math.min(c.t2 - 1, Math.max(20, t)); c.p1 = p; } else { c.t2 = Math.max(c.t1 + 1, Math.min(100, t)); c.p2 = p; }
    drawChart(cv, c, -1, drag);
  };
  cv.onpointerdown = (e) => { const h = near(e); if (h < 0) return; drag = h; cv.setPointerCapture(e.pointerId); cv.style.cursor = 'grabbing'; };
  cv.onpointerup = () => { if (drag < 0) return; drag = -1; cv.style.cursor = ''; save(false); };
  cv.onpointerleave = () => { if (drag < 0 && hover >= 0) { hover = -1; drawChart(cv, c); } };
  cv._redraw = () => { if (drag < 0) drawChart(cv, c, hover); };
}

// ---------- valores en vivo ----------
function update(shown) {
  const body = $('#fanBody'); const st = data.fans || { out: {}, testing: [], emergency: false };
  $('[data-ontext]', body).textContent = cfg.on ? 'Control de ventiladores activado' : 'Control de ventiladores apagado';
  $('.fan-top', body).classList.toggle('on', cfg.on);
  const nm = hw.controls.filter((c) => c.id in st.out).length;
  $('[data-status]', body).textContent = `Procesador ${hw.cpu > 0 ? `${n0(hw.cpu)} °C` : '—'} · Gráfica ${hw.gpu > 0 ? `${n0(hw.gpu)} °C` : '—'} · ${cfg.on ? `${nm} de ${hw.controls.length} ventiladores manejados por Dico` : 'los maneja la placa madre'}`;
  $('[data-emerg]', body).classList.toggle('hidden', !(st.emergency && cfg.on));
  for (const c of shown) {
    const card = $(`[data-ctl="${CSS.escape(c.id)}"]`, body); if (!card) continue;
    const rv = rpmOf(c), mine = c.id in st.out, testing = st.testing.includes(c.id), fc = ctl(c.id);
    const big = rv < 0 ? (c.value >= 0 ? `${n0(c.value)} %` : '—') : rv === 0 ? (isGpu(c) ? 'Parado' : '0 RPM') : `${n0(rv)} RPM`;
    const rpmEl = $('[data-rpm]', card); rpmEl.textContent = big; rpmEl.classList.toggle('dim', rv <= 0); card.classList.toggle('mine', mine || testing);
    const pw = c.value >= 0 ? `potencia ${n0(c.value)} %` : 'potencia automática';
    $('[data-st]', card).textContent = testing ? 'probando al 100 %…' : rv === 0 && isGpu(c) ? 'la placa de video lo apaga cuando está fría' : rv === 0 ? 'no gira: parece que no hay nada enchufado'
      : mine ? `lo maneja Dico · ${pw}` : (!cfg.on && fc.curve) ? 'tiene curva, pero el interruptor de arriba está apagado' : `lo maneja la placa madre · ${pw}`;
    $('[data-test]', card).disabled = testing;
  }
  // resultado de «Probar»
  for (const id of Object.keys(tests)) {
    const c = hw.controls.find((x) => x.id === id); const t = tests[id]; const rv = c ? rpmOf(c) : -1; if (rv >= 0) t.max = Math.max(t.max, rv);
    if (!st.testing.includes(id) && Date.now() - (t.at || (t.at = Date.now())) > 1500) {
      toast(!t.hasRpm ? `${esc(t.name)}: se mandó al 100 %, pero no tiene sensor de RPM para confirmarlo.` : t.max > t.rpm0 * 1.15 + 50 ? `${esc(t.name)}: respondió bien, pasó de ${n0(t.rpm0)} a ${n0(t.max)} RPM.`
        : t.max < 100 ? `${esc(t.name)}: no giró (0 RPM). Lo más probable es que no haya nada enchufado en ese conector.` : `${esc(t.name)}: no cambió de velocidad (${n0(t.rpm0)} → ${n0(t.max)} RPM). Puede que ya estuviera al máximo o que la placa no deje controlarlo.`, 9000);
      delete tests[id];
    } else if (st.testing.includes(id)) t.at = 0;
  }
  for (const box of $$('[data-curveid]', body)) { const c = cfg.curves.find((x) => x.id === box.dataset.curveid); if (!c) continue;
    $('[data-out]', box).textContent = `${n0(evalCurve(c))} %`; const cv = $('[data-chart]', box); if (cv) (cv._redraw || (() => drawChart(cv, c)))(); }
}

api.onSensors((d) => { if (d.installing) return; data = d; if (visible) render(); });
window.addEventListener('view-shown', async (e) => {
  const was = visible; visible = e.detail === 'fans';
  if (!visible) { if (was && e.detail !== 'monitor') api.sensorsStop(); return; }   // el proceso principal sigue leyendo si el control está activo
  if (!cfg) { const r = await api.fansGet(); cfg = r.ok ? r.data : { on: false, curves: [], controls: {} }; }
  structKey = ''; render(); api.sensorsStart();
});
window.addEventListener('resize', () => { if (visible) for (const cv of $$('#fanBody [data-chart]')) cv._redraw && cv._redraw(); });
