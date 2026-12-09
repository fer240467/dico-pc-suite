// Lógica de la interfaz: analizar, mostrar qué y dónde, confirmar y limpiar.
const api = window.api;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (b) => {
  if (!b) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB']; let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${b.toFixed(i ? 1 : 0).replace('.', ',')} ${u[i]}`;
};
const setScene = (mode) => window.dispatchEvent(new CustomEvent('scene', { detail: mode }));

const state = {
  data: { privacy: null, junk: null, registry: null },
  sel: { privacy: new Set(), junk: new Set(), registry: new Set() },
  busy: false,
};

// ---------- Navegación ----------
function show(view) {
  document.body.dataset.view = view;
  $$('.nav').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
  if (view === 'backups') loadBackups();
  if (view === 'settings') loadSettings();
  if (view === 'sysbackup') loadSysbackup();
  if (view === 'monitor') monStart(); else monStop();
  if (view === 'optimize') loadDisks();
  window.dispatchEvent(new CustomEvent('view-shown', { detail: view }));   // para las herramientas de tools.js
}
$$('.nav').forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));
$$('[data-go]').forEach((c) => c.addEventListener('click', () => show(c.dataset.go)));
$('#openLogs').addEventListener('click', () => api.openData('Registros'));

// ---------- Utilidades de UI ----------
function toast(html, ms = 7000) {
  const t = $('#toast');
  t.innerHTML = html; t.classList.remove('hidden');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.add('hidden'), ms);
  return t;
}
function confirmModal(title, bodyHtml, okText = 'Confirmar', cancelText = 'Cancelar') {
  return new Promise((resolve) => {
    $('#modalTitle').textContent = title;
    $('#modalBody').innerHTML = bodyHtml;
    $('#modalOk').textContent = okText;
    $('#modalCancel').textContent = cancelText;
    $('#modal').classList.remove('hidden');
    const done = (v) => { $('#modal').classList.add('hidden'); $('#modalOk').onclick = $('#modalCancel').onclick = null; resolve(v); };
    $('#modalOk').onclick = () => done(true);
    $('#modalCancel').onclick = () => done(false);
  });
}
const progressHtml = (text) => `<div class="progress"><div class="ring"></div><span data-ptext>${esc(text)}</span><div class="pbar"><i data-pbar></i><b data-ppct></b></div></div>`;
let progressTarget = null;
// Una sola barra: el titulo queda fijo; el detalle cambiante va al globito (title) de la barra
function setBar(root, pct, detalle) {
  if (!root) return;
  const bar = root.id === 'view-home' || root.classList.contains('hero') ? $('#heroBar') : $('.pbar', root); if (!bar) return;
  if (detalle) bar.title = detalle;
  if (pct == null) return;
  bar.classList.add('con-pct');
  const i = $('[data-pbar]', bar); if (i) i.style.width = `${Math.max(3, Math.min(100, pct))}%`;
  const b = $('[data-ppct]', bar); if (b) b.textContent = `${Math.round(pct)}%`;
}
window.setBar = setBar;
function ocultarHeroBar() { const hb = $('#heroBar'); if (!hb) return; hb.classList.add('hidden'); hb.classList.remove('con-pct'); hb.title = ''; $('[data-pbar]', hb).style.width = ''; $('[data-ppct]', hb).textContent = ''; }
// Barra de avance de cada tarjeta del inicio (privacidad, registro, basura)
function cardBar(group, pct, label) {
  const bar = $(`[data-cardbar="${group}"]`);
  if (!bar) return;
  clearTimeout(bar._hide);
  bar.classList.remove('hidden', 'done');
  if (pct == null) return;
  $('i', bar).style.width = `${Math.max(2, Math.min(100, pct))}%`;
  $('span', bar).textContent = label || `${Math.round(pct)}%`;
  if (pct >= 100) { bar.classList.add('done'); bar._hide = setTimeout(() => bar.classList.add('hidden'), 4000); }
}
api.onProgress((p) => {
  const pct = p.total ? Math.max(0, ((p.step - 1) / p.total) * 100) : 0;
  const txt = `${p.text}  (${p.step}/${p.total})`;
  if (progressTarget) {
    setBar(progressTarget, p.total ? pct : null, txt);
  }
  // Avisos que llegan tarde no vuelven atrás una barra que ya terminó
  if (p.group) { const cb = $(`[data-cardbar="${p.group}"]`); if (cb && !cb.classList.contains('done')) cardBar(p.group, pct); }
  // Resumen: frase fija por etapa + porcentaje (sin rutas que cambian y saltan de renglon)
  if (state.busyAll) {
    const limpiando = $('#heroTitle').textContent.startsWith('Limpiando');
    const etapa = limpiando
      ? ({ privacy: 'Limpiando privacidad', junk: 'Borrando archivos basura', registry: 'Limpiando el registro' }[p.group] || 'Limpiando')
      : ({ privacy: 'Revisando privacidad', junk: 'Buscando archivos basura', registry: 'Revisando el registro' }[p.group] || 'Analizando');
    $('#heroSub').textContent = `${etapa}…`;
    // barra del Resumen: avance total de las tres etapas
    const orden = ['privacy', 'junk', 'registry'], k = orden.indexOf(p.group);
    const hb = $('#heroBar'); hb.classList.remove('hidden');
    if (k >= 0 && p.total) setBar(hb.parentElement, ((k + pct / 100) / orden.length) * 100, txt);
    else hb.title = txt;
  }
  // Puesta a punto: muestra el avance de cada paso en su propia lista
  if (state.tuRun && progressTarget !== $('#tuList')) {
    setBar($('#tuList'), p.total ? pct : null, `${state.tuRun}: ${txt}`);
  }
});
function lockUi(on) {
  state.busy = on;
  $$('[data-scan], #regScan, #scanAll, [data-clean], #regClean, #cleanAll, #devScan, #devClean, #drvScan, #drvInstall, #stScan, #optScan, #optApply, #tuScan, #tuFix, [data-selall], [data-selnone], #regAll, #regNone').forEach((b) => { b.disabled = on; });
  if (!on) { updateTotals('privacy'); updateTotals('junk'); updateRegTotals(); updateDevTotals(); updateDrvTotals(); updateOptTotals(); updateTuTotals(); }
}

// ---------- Privacidad y basura ----------
const view = (g) => $(`#view-${g}`);

async function scanGroup(group) {
  const v = view(group);
  progressTarget = $('[data-list]', v);
  progressTarget.innerHTML = progressHtml('Analizando…');
  cardBar(group, 0, 'Analizando… 0%');
  const r = await api.scan(group);
  progressTarget = null;
  cardBar(group, 100, r.ok ? '✓ Listo' : 'Error');
  if (!r.ok) { $('[data-list]', v).innerHTML = `<div class="empty">Error: ${esc(r.error)}</div>`; return; }
  state.data[group] = r.data;
  state.sel[group] = new Set(r.data.filter((i) => i.default && i.count > 0).map((i) => i.id));
  renderGroup(group);
}

function renderGroup(group) {
  const v = view(group), items = state.data[group], list = $('[data-list]', v);
  if (!items) return;
  const sections = [...new Set(items.map((i) => i.section))];
  list.innerHTML = sections.map((sec) => `
    <div class="section-title">${esc(sec)}</div>
    ${items.filter((i) => i.section === sec).map((i) => rowHtml(group, i)).join('')}`).join('');
  // Un solo manejador para toda la lista (antes había uno por fila y por archivo: miles en PCs con mucha basura)
  if (!list.dataset.wired) {
    list.dataset.wired = '1';
    list.addEventListener('click', (e) => {
      const a = e.target.closest('[data-reveal],[data-open]');
      if (a) { a.dataset.reveal ? api.reveal(a.dataset.reveal) : api.openPath(a.dataset.open); return; }
      const main = e.target.closest('.row-main');
      if (!main || e.target.type === 'checkbox') return;
      const row = main.parentElement;
      row.classList.toggle('open');
      const lazy = $('[data-lazy]', row);
      if (lazy && row.classList.contains('open')) {
        const it = (state.data[group] || []).find((x) => x.id === row.dataset.id);
        if (it) lazy.innerHTML = filesHtml(it);
        lazy.removeAttribute('data-lazy');
      }
    });
    list.addEventListener('change', (e) => {
      const cb = e.target; if (cb.type !== 'checkbox') return;
      const row = cb.closest('.row');
      cb.checked ? state.sel[group].add(row.dataset.id) : state.sel[group].delete(row.dataset.id);
      updateTotals(group);
    });
  }

  const running = [...new Set(items.filter((i) => i.count > 0).flatMap((i) => i.running))];
  const rb = $('[data-running]', v);
  rb.classList.toggle('hidden', !running.length);
  if (running.length) {
    rb.innerHTML = `<span>Abiertos ahora: <b>${esc(running.join(', '))}</b>. Lo que estén usando no se podrá borrar.</span>
      <button class="ghost sm">Cerrar y volver a analizar</button>`;
    $('button', rb).onclick = async () => { const r = await api.closeApps(running); if (r.ok && r.data) setTimeout(() => scanGroup(group), 1500); };
  }
  updateTotals(group);
}

function filesHtml(i) {
  return `${i.sample.map((f) => `
    <div class="file"><span class="grow"><code>${esc(f.path)}</code></span><span>${fmt(f.size)}</span><a data-reveal="${esc(f.path)}">Mostrar</a></div>`).join('')}
    ${i.count > i.sample.length && i.sample.length === 300 ? `<div class="file">… y ${(i.count - 300).toLocaleString('es')} más (el registro de limpieza los lista todos)</div>` : ''}`;
}

function rowHtml(group, i) {
  const locs = i.locations.map((l) => `
    <div class="loc"><span class="grow"><code>${esc(l.dir)}</code></span>
      <span class="muted">${l.count} ${l.registry ? 'valores' : 'archivos'}${l.size ? ' · ' + fmt(l.size) : ''}</span>
      ${l.registry || !/^[A-Za-z]:\\/.test(l.dir) ? '' : `<a data-open="${esc(l.dir)}">Abrir</a>`}</div>`).join('');
  const files = i.sample.length ? '<div class="files" data-lazy></div>' : '';
  const run = i.running.length && i.count ? `<span class="badge run">${esc(i.running.join(', '))} abierto</span>` : '';
  return `
  <div class="row ${i.count ? '' : 'zero'}" data-id="${esc(i.id)}">
    <div class="row-main">
      <input type="checkbox" ${state.sel[group].has(i.id) ? 'checked' : ''} ${i.count ? '' : 'disabled'}>
      <div><div class="name">${esc(i.name)} ${run}</div>${i.desc ? `<div class="desc">${esc(i.desc)}</div>` : ''}</div>
      <span class="num">${i.count ? i.count.toLocaleString('es') + ' elementos' : 'limpio'}</span>
      <span class="size">${i.size ? fmt(i.size) : ''}</span>
      <span class="chev">›</span>
    </div>
    <div class="detail">${locs || '<span class="muted">Nada que limpiar aquí.</span>'}${files}</div>
  </div>`;
}

function totalsOf(group) {
  const items = (state.data[group] || []).filter((i) => state.sel[group].has(i.id));
  return { count: items.reduce((a, i) => a + i.count, 0), size: items.reduce((a, i) => a + i.size, 0), items };
}

function updateTotals(group) {
  const v = view(group);
  if (!state.data[group]) return;
  const t = totalsOf(group);
  $('[data-total]', v).innerHTML = `<b>${t.count.toLocaleString('es')}</b> elementos seleccionados${t.size ? ` · <b>${fmt(t.size)}</b>` : ''}`;
  $('[data-clean]', v).disabled = state.busy || !t.count;
  const any = state.data[group].some((i) => i.count > 0);
  $('[data-selall]', v).disabled = state.busy || !any;
  $('[data-selnone]', v).disabled = state.busy || !t.count;
  const badge = $(`[data-badge="${group}"]`);
  badge.textContent = t.count ? t.count.toLocaleString('es') : '';
  $(`[data-sum="${group}"]`).textContent = group === 'junk' ? fmt(t.size) : t.count.toLocaleString('es');
  if (group === 'junk') $('[data-sumsub="junk"]').textContent = `${t.count.toLocaleString('es')} archivos que se pueden borrar`;
}

async function cleanGroup(group, { ask = true } = {}) {
  const t = totalsOf(group);
  if (!t.count) return null;
  if (ask) {
    const ok = await confirmModal(group === 'junk' ? 'Borrar archivos basura' : 'Barrer privacidad', `
      <p>Se borrarán <b>${t.count.toLocaleString('es')}</b> elementos${t.size ? ` (${fmt(t.size)})` : ''}:</p>
      <ul>${t.items.map((i) => `<li>${esc(i.section !== 'Sistema' && i.section !== 'Windows' ? i.section + ': ' : '')}${esc(i.name)} — ${i.count.toLocaleString('es')}${i.size ? ' · ' + fmt(i.size) : ''}</li>`).join('')}</ul>
      <p class="muted">Se guarda un registro con cada archivo borrado. Los que estén en uso se omiten.</p>`, 'Limpiar');
    if (!ok) return null;
  }
  const v = view(group);
  progressTarget = $('[data-list]', v);
  progressTarget.innerHTML = progressHtml('Limpiando…');
  const r = await api.clean(group, [...state.sel[group]]);
  cardBar(group, 100, r.ok ? '✓ Limpio' : 'Error');
  progressTarget = null;
  state.data[group] = null; state.sel[group].clear();
  $(`[data-badge="${group}"]`).textContent = '';
  $(`[data-sum="${group}"]`).textContent = '✓';
  $('[data-total]', v).textContent = '—';
  $('[data-clean]', v).disabled = true;
  $('[data-selall]', v).disabled = true; $('[data-selnone]', v).disabled = true;
  if (!r.ok) { $('[data-list]', v).innerHTML = `<div class="empty">Error: ${esc(r.error)}</div>`; return null; }
  const d = r.data;
  $('[data-list]', v).innerHTML = `<div class="empty"><h3>Listo</h3>
    <p>${d.deleted.toLocaleString('es')} elementos eliminados${d.freed ? ` · ${fmt(d.freed)} liberados` : ''}.<br>
    ${d.skipped ? `${d.skipped.toLocaleString('es')} omitidos porque estaban en uso.` : ''}</p>
    <button class="ghost sm" data-log>Ver qué se borró</button></div>`;
  $('[data-log]', v).onclick = () => api.openPath(d.logPath);
  return d;
}

['privacy', 'junk'].forEach((g) => {
  const v = view(g);
  // Marcar / desmarcar todo: solo lo que tiene algo para borrar
  const selAll = (on) => {
    if (!state.data[g]) return;
    for (const i of state.data[g]) { if (on && i.count > 0) state.sel[g].add(i.id); else if (!on) state.sel[g].delete(i.id); }
    $$('[data-list] .row', v).forEach((row) => { const cb = $('input[type=checkbox]', row); if (cb) cb.checked = state.sel[g].has(row.dataset.id); });
    updateTotals(g);
  };
  $('[data-selall]', v).addEventListener('click', () => selAll(true));
  $('[data-selnone]', v).addEventListener('click', () => selAll(false));
  $('[data-scan]', v).addEventListener('click', async () => { lockUi(true); setScene('scan'); await scanGroup(g); setScene('done'); lockUi(false); });
  $('[data-clean]', v).addEventListener('click', async () => {
    lockUi(true); setScene('clean');
    const d = await cleanGroup(g);
    setScene(d ? 'cleaned' : 'idle'); lockUi(false);
    if (d) toast(`${d.deleted.toLocaleString('es')} elementos eliminados${d.freed ? ' · ' + fmt(d.freed) + ' liberados' : ''}. <a id="tlog">Ver registro</a>`).querySelector('#tlog').onclick = () => api.openPath(d.logPath);
  });
});

// ---------- Registro ----------
async function scanRegistry() {
  progressTarget = $('#regList');
  $('#regList').innerHTML = progressHtml('Revisando el registro… puede tardar un minuto.');
  cardBar('registry', 0, 'Analizando… 0%');
  const r = await api.regScan();
  progressTarget = null;
  cardBar('registry', 100, r.ok ? '✓ Listo' : 'Error');
  if (!r.ok) { $('#regList').innerHTML = `<div class="empty">Error: ${esc(r.error)}</div>`; return; }
  state.data.registry = r.data;
  state.regShowAll = new Set();
  state.sel.registry = new Set(r.data.filter((i) => i.default).map((i) => i.id));
  renderRegistry();
}

function renderRegistry() {
  const items = state.data.registry, list = $('#regList');
  if (!items) return;
  if (!items.length) { list.innerHTML = '<div class="empty">No se encontraron restos. Tu registro está limpio.</div>'; updateRegTotals(); return; }
  const cats = [...new Set(items.map((i) => i.catName))];
  const LIM = 200;
  state.regShowAll = state.regShowAll || new Set();
  list.innerHTML = cats.map((c) => {
    const all = items.filter((i) => i.catName === c);
    const its = state.regShowAll.has(c) ? all : all.slice(0, LIM);
    const more = all.length - its.length;
    return `<div class="section-title">${esc(c)} · ${all.length.toLocaleString('es')}<span class="sec-acts"><a data-selcat="${esc(c)}" data-on="1">Marcar todo</a> · <a data-selcat="${esc(c)}" data-on="0">Desmarcar</a></span></div>` + its.map((i) => `
      <div class="row" data-id="${esc(i.id)}">
        <div class="row-main">
          <input type="checkbox" ${state.sel.registry.has(i.id) ? 'checked' : ''}>
          <div><div class="name">${esc(i.title)}</div></div>
          <span class="badge ${esc(i.confidence)}">${i.confidence === 'alta' ? 'seguro' : i.confidence === 'media' ? 'probable' : 'revisar'}</span>
          <span class="size">${i.size ? fmt(i.size) : ''}</span><span class="chev">›</span>
        </div>
        <div class="detail">
          <div class="loc"><span class="grow"><code>${esc(i.key)}${i.value ? `  →  ${esc(i.value)}` : ''}</code></span>${i.cat === 'folder' ? `<a data-open="${esc(i.key)}">Abrir</a>` : ''}</div>
          <div class="muted">${esc(i.detail)}</div>
        </div>
      </div>`).join('') + (more > 0 ? `<button class="ghost sm reg-more" data-more="${esc(c)}">Ver los ${more.toLocaleString('es')} restantes (ya están marcados según el análisis)</button>` : '');
  }).join('');
  if (!list.dataset.wired) {
    list.dataset.wired = '1';
    list.addEventListener('click', (e) => {
      const more = e.target.closest('[data-more]');
      if (more) { state.regShowAll.add(more.dataset.more); renderRegistry(); return; }
      const sc = e.target.closest('[data-selcat]');
      if (sc) { regSelect((i) => i.catName === sc.dataset.selcat, sc.dataset.on === '1'); return; }
      const a = e.target.closest('[data-open]');
      if (a) { api.openPath(a.dataset.open); return; }
      const main = e.target.closest('.row-main');
      if (main && e.target.type !== 'checkbox') main.parentElement.classList.toggle('open');
    });
    list.addEventListener('change', (e) => {
      const cb = e.target; if (cb.type !== 'checkbox') return;
      const row = cb.closest('.row');
      cb.checked ? state.sel.registry.add(row.dataset.id) : state.sel.registry.delete(row.dataset.id);
      updateRegTotals();
    });
  }
  updateRegTotals();
}

// Marca o desmarca los restos que cumplen el filtro (una categoría o todos), sin volver a dibujar la lista.
function regSelect(filter, on) {
  if (!state.data.registry) return;
  for (const i of state.data.registry.filter(filter)) on ? state.sel.registry.add(i.id) : state.sel.registry.delete(i.id);
  $$('#regList .row').forEach((row) => { const cb = $('input[type=checkbox]', row); if (cb) cb.checked = state.sel.registry.has(row.dataset.id); });
  updateRegTotals();
}
$('#regAll').addEventListener('click', () => regSelect(() => true, true));
$('#regNone').addEventListener('click', () => regSelect(() => true, false));

function updateRegTotals() {
  if (!state.data.registry) return;
  const n = state.sel.registry.size;
  const size = state.data.registry.filter((i) => state.sel.registry.has(i.id)).reduce((a, i) => a + (i.size || 0), 0);
  $('#regTotal').innerHTML = `<b>${n}</b> de ${state.data.registry.length} seleccionados${size ? ` · <b>${fmt(size)}</b> en carpetas` : ''}`;
  $('#regClean').disabled = state.busy || !n;
  $('#regAll').disabled = state.busy || n === state.data.registry.length;
  $('#regNone').disabled = state.busy || !n;
  $('[data-badge="registry"]').textContent = n || '';
  $('[data-sum="registry"]').textContent = n;
}

async function cleanRegistry({ ask = true } = {}) {
  const n = state.sel.registry.size;
  if (!n) return null;
  if (ask) {
    const ok = await confirmModal('Limpiar registro', `
      <p>Se eliminarán <b>${n}</b> restos.</p>
      <p class="muted">Antes se exporta cada clave a un archivo .reg y las carpetas se mueven a Respaldos${$('#restorePoint').checked ? ', y se crea un punto de restauración de Windows' : ''}. Si algo deja de funcionar, ve a <b>Respaldos</b> y pulsa Restaurar.</p>`, 'Respaldar y limpiar');
    if (!ok) return null;
  }
  progressTarget = $('#regList');
  $('#regList').innerHTML = progressHtml('Respaldando y limpiando…');
  const r = await api.regClean([...state.sel.registry]);
  cardBar('registry', 100, r.ok ? '✓ Limpio' : 'Error');
  progressTarget = null;
  state.data.registry = null; state.sel.registry.clear();
  $('[data-badge="registry"]').textContent = '';
  $('[data-sum="registry"]').textContent = '✓';
  $('#regTotal').textContent = '—'; $('#regClean').disabled = true; $('#regAll').disabled = true; $('#regNone').disabled = true;
  if (!r.ok) { $('#regList').innerHTML = `<div class="empty">Error: ${esc(r.error)}</div>`; return null; }
  const d = r.data;
  const rp = d.restorePoint === true ? ' y punto de restauración creado' : d.restorePoint === false ? ' (Windows no permitió crear el punto de restauración: suele ser porque ya se creó uno hoy o está desactivado)' : '';
  $('#regList').innerHTML = `<div class="empty"><h3>Listo</h3><p>${d.deleted} restos eliminados${d.failed ? `, ${d.failed} no se pudieron borrar` : ''}.<br>Respaldo guardado${rp}.</p>
    <button class="ghost sm" id="openBk">Abrir respaldo</button></div>`;
  $('#openBk').onclick = () => api.openPath(d.backupDir);
  return d;
}

$('#regScan').addEventListener('click', async () => { lockUi(true); setScene('scan'); await scanRegistry(); setScene('done'); lockUi(false); });
$('#regClean').addEventListener('click', async () => { lockUi(true); setScene('clean'); const d = await cleanRegistry(); setScene(d ? 'cleaned' : 'idle'); lockUi(false); });

// ---------- Respaldos ----------
const bkSel = new Set();
function updateBkSel() {
  const list = $('#backupList'), boxes = $$('[data-selbk]', list), all = $('#bkAll', list);
  if (!all) return;
  all.checked = boxes.length > 0 && bkSel.size === boxes.length;
  all.indeterminate = bkSel.size > 0 && !all.checked;
  $('#bkCount', list).textContent = bkSel.size ? `${bkSel.size} seleccionado${bkSel.size > 1 ? 's' : ''}` : 'Seleccionar todos';
  $('#bkDelSel', list).disabled = !bkSel.size;
}
async function loadBackups() {
  const list = $('#backupList');
  const r = await api.regBackups();
  if (!r.ok || !r.data.length) { bkSel.clear(); list.innerHTML = '<div class="empty">Todavía no hay respaldos.</div>'; return; }
  for (const d of [...bkSel]) if (!r.data.some((b) => b.dir === d)) bkSel.delete(d);
  list.innerHTML = `<div class="bk-bar">
      <label class="bk-all"><input type="checkbox" id="bkAll" aria-label="Seleccionar todos"> <span id="bkCount">Seleccionar todos</span></label>
      <button class="ghost sm" id="bkDelSel" disabled>Eliminar seleccionados</button></div>` + r.data.map((b) => {
    const [kind, date, time] = b.name.split(/[-_](?=\d{4}-|\d{6}$)/);
    const label = `${{ registro: 'Registro y restos', dispositivos: 'Dispositivos', drivers: 'Drivers (copia del anterior)' }[kind] || 'Privacidad (historiales de Windows)'} · ${date || ''} ${time ? time.replace(/(\d\d)(\d\d)(\d\d)/, '$1:$2') : ''}`;
    return `<div class="row"><div class="row-main" style="grid-template-columns:24px 1fr auto auto auto auto;cursor:default">
      <input type="checkbox" data-selbk="${esc(b.dir)}" ${bkSel.has(b.dir) ? 'checked' : ''} aria-label="${esc(label)}">
      <div class="name">${esc(label)}</div><span class="num">${b.count} elementos${b.folders ? ` (${b.folders} carpetas)` : ''}</span>
      <button class="ghost sm" data-openbk="${esc(b.dir)}">Abrir carpeta</button>
      <button class="ghost sm" data-delbk="${esc(b.dir)}">Eliminar</button>
      <button class="ghost sm" data-restore="${esc(b.dir)}">Restaurar</button></div></div>`;
  }).join('');
  $$('[data-selbk]', list).forEach((cb) => cb.onchange = () => { cb.checked ? bkSel.add(cb.dataset.selbk) : bkSel.delete(cb.dataset.selbk); updateBkSel(); });
  $('#bkAll', list).onchange = (e) => {
    $$('[data-selbk]', list).forEach((cb) => { cb.checked = e.target.checked; e.target.checked ? bkSel.add(cb.dataset.selbk) : bkSel.delete(cb.dataset.selbk); });
    updateBkSel();
  };
  $('#bkDelSel', list).onclick = async () => {
    const n = bkSel.size;
    let failed = 0;
    for (const dir of [...bkSel]) { const r2 = await api.regDeleteBackup(dir); r2.ok ? bkSel.delete(dir) : failed++; }
    toast(failed ? `${n - failed} eliminados, ${failed} no se pudieron eliminar.` : `${n} respaldo${n > 1 ? 's' : ''} eliminado${n > 1 ? 's' : ''}.`, 3000);
    loadBackups();
  };
  updateBkSel();
  $$('[data-openbk]', list).forEach((b) => b.onclick = () => api.openPath(b.dataset.openbk));
  $$('[data-delbk]', list).forEach((b) => b.onclick = async () => {
    await api.regDeleteBackup(b.dataset.delbk); bkSel.delete(b.dataset.delbk); loadBackups();
  });
  $$('[data-restore]', list).forEach((b) => b.onclick = async () => {
    if (!(await confirmModal('Restaurar respaldo', '<p>Se volverán a importar al registro las claves de este respaldo.</p>', 'Restaurar'))) return;
    const r2 = await api.regRestore(b.dataset.restore);
    toast(r2.ok ? `Restaurado: ${r2.data.ok} archivos importados${r2.data.failed ? `, ${r2.data.failed} con error` : ''}.` : `Error: ${esc(r2.error)}`);
  });
}

// ---------- Analizar / limpiar todo ----------
$('#scanAll').addEventListener('click', async () => {
  lockUi(true); state.busyAll = true; setScene('scan');
  ['privacy', 'registry', 'junk'].forEach((g) => cardBar(g, 0, 'En espera'));
  $('#heroTitle').textContent = 'Analizando…';
  await scanGroup('privacy');
  await scanGroup('junk');
  $('#heroSub').textContent = 'Revisando el registro…';
  await scanRegistry();
  state.busyAll = false; ocultarHeroBar(); setScene('done'); lockUi(false);
  const p = totalsOf('privacy'), j = totalsOf('junk'), rg = state.sel.registry.size;
  const total = p.count + j.count + rg;
  $('#heroTitle').textContent = total ? `${total.toLocaleString('es')} elementos para limpiar` : 'Todo limpio';
  $('#heroSub').textContent = total ? `${fmt(j.size)} de archivos basura, ${p.count.toLocaleString('es')} rastros de privacidad y ${rg} entradas de registro.` : 'No se encontró nada que limpiar.';
  $('#homeActions').classList.toggle('hidden', !total);
});

$('#cleanAll').addEventListener('click', async () => {
  const p = totalsOf('privacy'), j = totalsOf('junk'), rg = state.sel.registry.size;
  const ok = await confirmModal('Limpiar todo lo marcado', `
    <ul><li>Privacidad: ${p.count.toLocaleString('es')} rastros</li><li>Archivos basura: ${j.count.toLocaleString('es')} (${fmt(j.size)})</li><li>Registro: ${rg} entradas (con respaldo)</li></ul>
    <p class="muted">Puedes revisar cada sección antes si quieres desmarcar algo.</p>`, 'Limpiar todo');
  if (!ok) return;
  lockUi(true); state.busyAll = true; setScene('clean');
  $('#heroTitle').textContent = 'Limpiando…';
  const a = await cleanGroup('privacy', { ask: false });
  const b = await cleanGroup('junk', { ask: false });
  const c = await cleanRegistry({ ask: false });
  state.busyAll = false; ocultarHeroBar(); setScene('cleaned'); lockUi(false);
  $('#homeActions').classList.add('hidden');
  $('#heroTitle').textContent = 'Listo.';
  $('#heroSub').textContent = `${fmt((b && b.freed) || 0)} liberados · ${((a && a.deleted) || 0).toLocaleString('es')} rastros borrados · ${(c && c.deleted) || 0} entradas de registro eliminadas.`;
});


// ---------- Inicio de Windows ----------
let stData = null;
const stClosed = new Set();
const ST_ORDER = ['Aplicaciones de Windows', 'Registry: HKCU Run', 'Registry: HKLM Run', 'Registry: HKLM Run (32 bits)', 'Carpeta Inicio (usuario)', 'Carpeta Inicio (todos)', 'Servicios', 'Tareas programadas al iniciar'];
function updateStTotals() {
  $('#stTotal').innerHTML = stData ? `<b>${stData.filter((i) => i.enabled).length}</b> activados de ${stData.length}` : '—';
}
function renderStartup() {
  const list = $('#stList');
  const showOff = $('#stShowOff').checked;
  const items = stData.filter((i) => showOff || i.enabled);
  const groups = [...new Set(items.map((i) => i.group))].sort((a, b) => ST_ORDER.indexOf(a) - ST_ORDER.indexOf(b));
  if (!items.length) { list.innerHTML = '<div class="empty">No hay nada que arranque con Windows.</div>'; updateStTotals(); return; }
  list.innerHTML = groups.map((g) => {
    const gi = items.filter((i) => i.group === g).sort((a, b) => a.label.localeCompare(b.label, 'es'));
    return `<div class="st-group ${stClosed.has(g) ? 'closed' : ''}" data-group="${esc(g)}"><span class="st-box">${stClosed.has(g) ? '+' : '−'}</span>Ubicación : ${esc(g)}<span class="st-count">${gi.filter((i) => i.enabled).length}/${gi.length}</span></div>` +
      (stClosed.has(g) ? '' : gi.map((i) => `
      <div class="st-row" data-id="${esc(i.id)}" title="${esc(i.command || i.path || '')}">
        <div class="st-main">
          ${i.icon ? `<img class="st-icon" src="${esc(i.icon)}" alt="">` : `<span class="st-icon letter">${esc((i.label || '?').trim().charAt(0).toUpperCase())}</span>`}
          <label class="st-hit"><input type="checkbox" class="st-check" ${i.enabled ? 'checked' : ''} ${i.locked ? 'disabled' : ''} title="${i.enabled ? 'Desactivar' : 'Activar'}"></label>
          <span class="st-name">${esc(i.label)}</span>
          ${i.exists ? '' : '<span class="badge baja">el archivo ya no existe</span>'} ${i.source === 'service' ? '<span class="badge media">servicio</span>' : ''}
        </div>
        <div class="detail">
          <div class="loc"><span class="grow"><code>${esc(i.command || i.path || '')}</code></span>${i.exists && i.path && i.source !== 'app' ? `<button class="ghost sm" data-reveal="${esc(i.path)}">Abrir ubicación</button>` : ''}</div>
          ${i.company ? `<div class="muted">${esc(i.company)}</div>` : ''}
          ${i.source === 'service' ? '<div class="muted" style="color:var(--warn)">Desactivar un servicio lo pasa a inicio manual: el programa todavía puede iniciarlo cuando lo necesite. Si algo deja de funcionar, vuelve a activarlo aquí.</div>' : ''}
          ${i.locked ? '<div class="muted">Lo controla una directiva del sistema; no se puede cambiar desde aquí.</div>' : ''}
        </div>
      </div>`).join(''));
  }).join('');
  $$('.st-group', list).forEach((h) => h.addEventListener('click', () => {
    stClosed.has(h.dataset.group) ? stClosed.delete(h.dataset.group) : stClosed.add(h.dataset.group); renderStartup();
  }));
  $$('.st-row', list).forEach((row) => {
    $('.st-main', row).addEventListener('click', (e) => { if (!e.target.closest('.st-hit')) row.classList.toggle('open'); });
    const cb = $('.st-check', row);
    cb.addEventListener('change', async () => {
      const it = stData.find((x) => x.id === row.dataset.id);
      if (it.source === 'service' && !cb.checked && !(await confirmModal('Desactivar servicio', `<p>¿Pasar <b>${esc(it.label)}</b> a inicio manual?</p><p class="muted">Si después falla algo de ese programa (por ejemplo el antivirus o la impresora), vuelve a activarlo aquí.</p>`, 'Desactivar'))) { cb.checked = true; return; }
      cb.disabled = true;
      const r = await api.startupSet(it.id, cb.checked);
      cb.disabled = false;
      if (!r.ok) { cb.checked = !cb.checked; toast(`No se pudo cambiar: ${esc(r.error)}`, 5000); return; }
      it.enabled = r.data.enabled;
      toast(`${esc(it.label)}: ${it.enabled ? 'arrancará con Windows' : 'ya no arrancará con Windows'}.`, 2500);
      renderStartup();
    });
  });
  $$('[data-reveal]', list).forEach((b) => b.addEventListener('click', () => api.reveal(b.dataset.reveal)));
  updateStTotals();
}
$('#stScan').addEventListener('click', async () => {
  lockUi(true); setScene('scan');
  $('#stList').innerHTML = progressHtml('Revisando qué arranca con Windows…');
  const r = await api.startupScan();
  setScene('done'); lockUi(false);
  if (!r.ok) { $('#stList').innerHTML = `<div class="empty">Error: ${esc(r.error)}</div>`; return; }
  stData = r.data; renderStartup();
});
$('#stShowOff').addEventListener('change', () => { if (stData) renderStartup(); });

// ---------- Dispositivos fantasma ----------
// Tabla compacta: casilla, "Clase - Nombre", estado e Ignorar. Las instantáneas de volumen ni llegan aquí.
const devSel = new Set();
let devData = null, devSortAsc = true;
const devShowRecent = true;
const devVisible = () => devData ? devData.items.concat(devShowRecent ? devData.recentItems || [] : []) : [];
const devLabel = (d) => `${d.class || 'Otros'} - ${d.name || d.instanceId}`;
function updateDevTotals() {
  const vis = devVisible();
  $('#devTotal').innerHTML = devData ? `<b>${devSel.size}</b> de ${vis.length} seleccionados` : '—';
  $('#devClean').disabled = state.busy || !devSel.size;
  const all = $('#devAll');
  if (all) {
    all.disabled = state.busy || !vis.length;
    all.checked = vis.length > 0 && vis.every((d) => devSel.has(d.id));
    all.indeterminate = devSel.size > 0 && !all.checked;
  }
}
function renderDevices() {
  const list = $('#devList'), vis = devVisible();
  if (!vis.length) { list.innerHTML = '<div class="empty"><h3>Todo en orden</h3><p>No hay datos inválidos de dispositivos.</p></div>'; updateDevTotals(); return; }
  const rows = [...vis].sort((a, b) => devLabel(a).localeCompare(devLabel(b), 'es') * (devSortAsc ? 1 : -1));
  list.innerHTML = `
    <p class="dv-head"><b>${vis.length}</b> datos inválidos de dispositivos pueden limpiarse.</p>
    <div class="dv-table" role="table">
      <div class="dv-tr dv-th" role="row">
        <label role="columnheader" class="dv-check"><input type="checkbox" class="st-check" id="devAll" aria-label="Seleccionar todos"></label>
        <button class="dv-sort" role="columnheader" aria-sort="${devSortAsc ? 'ascending' : 'descending'}">Nombre de dispositivo <span aria-hidden="true">${devSortAsc ? '▲' : '▼'}</span></button>
        <span role="columnheader">Estado</span><span role="columnheader">Operación</span>
      </div>
      ${rows.map((d) => `
      <div class="dv-row" data-id="${esc(d.id)}">
        <div class="dv-tr" role="row">
          <label role="cell" class="dv-check"><input type="checkbox" class="st-check" ${devSel.has(d.id) ? 'checked' : ''} aria-label="${esc(devLabel(d))}"></label>
          <span role="cell" class="dv-name" title="${esc(d.instanceId)}">${esc(devLabel(d))}</span>
          <span role="cell" class="dv-state">Necesita limpieza</span>
          <span role="cell"><button class="dv-link" data-ignore="${esc(d.instanceId)}">Ignorar</button></span>
        </div>
        <div class="dv-detail">
          ${d.note ? `<p>${esc(d.note)}</p>` : ''}
          <p class="muted">${d.lastSeen ? `Conectado por última vez el ${esc(d.lastSeen)} (hace ${d.days} días)` : 'Fecha de última conexión desconocida'} · <code>${esc(d.instanceId)}</code></p>
        </div>
      </div>`).join('')}
    </div>`;
  $('#devAll', list).addEventListener('change', (e) => {
    for (const d of vis) e.target.checked ? devSel.add(d.id) : devSel.delete(d.id);
    renderDevices();
  });
  $('.dv-sort', list).addEventListener('click', () => { devSortAsc = !devSortAsc; renderDevices(); });
  $$('.dv-row', list).forEach((row) => {
    $('.dv-name', row).addEventListener('click', () => row.classList.toggle('open'));
    const cb = $('.st-check', row);
    cb.addEventListener('change', () => { cb.checked ? devSel.add(row.dataset.id) : devSel.delete(row.dataset.id); updateDevTotals(); });
  });
  $$('[data-ignore]', list).forEach((b) => b.addEventListener('click', async () => {
    await api.devIgnore(b.dataset.ignore);
    const id = b.closest('.dv-row').dataset.id; devSel.delete(id);
    devData.items = devData.items.filter((d) => d.id !== id);
    devData.recentItems = (devData.recentItems || []).filter((d) => d.id !== id);
    renderDevices(); toast('No se volverá a mostrar ese dispositivo.', 3000);
  }));
  updateDevTotals();
}
$('#devScan').addEventListener('click', async () => {
  lockUi(true); setScene('scan');
  $('#devList').innerHTML = progressHtml('Buscando dispositivos desconectados…');
  const r = await api.devScan();
  setScene('done'); lockUi(false);
  if (!r.ok) { $('#devList').innerHTML = `<div class="empty">Error: ${esc(r.error)}</div>`; return; }
  devData = r.data; devSel.clear();
  for (const d of devVisible()) devSel.add(d.id);   // todos marcados, como los recientes (las instantáneas de volumen ni aparecen)
  renderDevices();
});
$('#devClean').addEventListener('click', async () => {
  const ok = await confirmModal('Quitar dispositivos', `<p>Se quitarán <b>${devSel.size}</b> entradas de dispositivos desconectados.</p>
    <p class="muted">Los controladores no se borran. Antes se crea un punto de restauración (si está activado) y se guarda la lista en Respaldos. Si vuelves a conectar alguno, Windows lo reconoce de nuevo.</p>`, 'Quitar');
  if (!ok) return;
  lockUi(true); setScene('clean');
  $('#devList').innerHTML = progressHtml('Quitando dispositivos…');
  const r = await api.devClean([...devSel]);
  setScene('cleaned'); lockUi(false); devSel.clear(); devData = null; updateDevTotals();
  $('#devList').innerHTML = r.ok
    ? `<div class="empty"><h3>Listo</h3><p>${r.data.deleted} dispositivos quitados${r.data.failed ? `, ${r.data.failed} no se pudieron quitar` : ''}.</p></div>`
    : `<div class="empty">Error: ${esc(r.error)}</div>`;
});

// ---------- Drivers (Windows Update) ----------
const drvSel = new Set();
let drvData = null;
const drvAll = () => drvData ? drvData.items.concat(drvData.catalog || []) : [];
function updateDrvTotals() {
  $('#drvTotal').innerHTML = drvData ? `<b>${drvSel.size}</b> seleccionados de ${drvAll().filter((i) => i.safe).length} disponibles` : '—';
  $('#drvInstall').disabled = state.busy || !drvSel.size;
}
function renderDrivers() {
  const list = $('#drvList');
  const tools = drvData.tools.length ? `<div class="row pad"><div class="name">Herramientas oficiales de tus fabricantes</div>
    <div class="desc">Para revisar a mano o buscar programas del fabricante (paneles de sonido, BIOS, chipset).</div>
    <div class="chips">${drvData.tools.map((t) => `<button class="ghost sm" data-url="${esc(t.url)}">${esc(t.name)}</button>`).join('')}</div></div>` : '';
  const nv = drvData.nvidia;
  const nvidia = !nv ? '' : `<div class="section-title">Tarjeta gráfica NVIDIA (desde nvidia.com)</div><div class="row pad">
    <div class="name">${esc(nv.gpu)}</div>
    <div class="desc">${nv.error ? `No se pudo consultar a NVIDIA: ${esc(nv.error)}. Puedes buscarlo en su página oficial.`
      : nv.newer ? `Hay versión nueva: <b>${esc(nv.latest)}</b> (${esc(nv.name)}). Tienes la ${esc(nv.installed)}.`
      : `Estás al día: tienes la ${esc(nv.installed)}, la última es la ${esc(nv.latest)}.`}</div>
    ${nv.error ? '<div class="chips"><button class="ghost sm" data-url="https://www.nvidia.com/es-la/drivers/">Abrir drivers de NVIDIA</button></div>' : ''}
    ${nv.newer ? '<div class="chips"><button class="primary" id="nvInstall">Descargar e instalar</button></div><div class="desc">Se crea un punto de restauración, se descarga el instalador oficial a tu carpeta Descargas y se abre el asistente de NVIDIA.</div>' : ''}</div>`;
  const safe = drvData.items.filter((i) => i.safe), blocked = drvData.items.filter((i) => !i.safe);
  const row = (i) => `
    <div class="row ${i.safe ? '' : 'zero'}" data-id="${esc(i.id)}">
      <div class="row-main">
        <input type="checkbox" ${drvSel.has(i.id) ? 'checked' : ''} ${i.safe ? '' : 'disabled'}>
        <div><div class="name">${esc(i.device || i.title)} ${i.risk ? '<span class="badge media">delicado</span>' : ''}</div>
          <div class="desc">${i.safe ? `${esc(i.provider)} · ${esc(i.currentDate || '?')} → <b>${esc(i.newDate)}</b>` : esc(i.reason)}</div></div>
        <span class="num">${esc(i.class || '')}</span><span></span><span class="chev">›</span>
      </div>
      <div class="detail">
        <div class="muted">${esc(i.title)}</div>
        <div class="loc"><span class="grow"><code>Actual: ${esc(i.currentProvider || '?')} ${esc(i.currentVersion || '')} (${esc(i.inf || '?')})</code></span></div>
        <div class="loc"><span class="grow"><code>${esc(i.hardwareId)}</code></span></div>
        ${i.risk ? '<div class="muted" style="color:var(--warn)">Clase delicada (monitor, chipset, discos o red): actualízala solo si tienes un problema con ese dispositivo.</div>' : ''}
      </div>
    </div>`;
  const cat = drvData.catalog || [];
  const catRow = (i) => `
    <div class="row ${i.safe ? '' : 'zero'}" data-id="${esc(i.id)}">
      <div class="row-main">
        <input type="checkbox" ${drvSel.has(i.id) ? 'checked' : ''} ${i.safe ? '' : 'disabled'}>
        <div><div class="name">${esc(i.device)} ${i.risk && i.safe ? '<span class="badge media">delicado</span>' : ''}</div>
          <div class="desc">${i.safe ? `${esc(i.provider)} · ${esc(i.currentVersion)} → <b>${esc(i.newVersion)}</b> (${esc(i.newDate)})`
            : i.upToDate ? `Al día: tienes la ${esc(i.currentVersion)}, no hay una más nueva de ${esc(i.provider)} para tu equipo.` : esc(i.reason || '')}</div></div>
        <span class="num">${esc(i.class || '')}</span><span></span><span class="chev">›</span>
      </div>
      <div class="detail">
        ${i.title ? `<div class="muted">${esc(i.title)}</div>` : ''}
        <div class="loc"><span class="grow"><code>Actual: ${esc(i.currentProvider)} ${esc(i.currentVersion)} (${esc(i.inf || '?')})</code></span></div>
        <div class="loc"><span class="grow"><code>${esc(i.hardwareId)}</code></span></div>
        ${i.risk && i.safe ? '<div class="muted" style="color:var(--warn)">Es tu tarjeta de red: si después no hay internet, se vuelve sola al driver anterior.</div>' : ''}
      </div>
    </div>`;
  const catalog = cat.length ? `<div class="section-title">Sonido, red y Bluetooth (catálogo oficial de Microsoft) · ${cat.filter((i) => i.safe).length}</div>
    <div class="row pad"><div class="desc">Solo drivers firmados por Microsoft, del mismo fabricante, para tu modelo exacto y de la misma rama de versión. Nunca uno más viejo.</div></div>
    ${cat.map(catRow).join('')}` : '';
  list.innerHTML = nvidia + catalog + tools +
    `<div class="section-title">Windows Update (incluye las actualizaciones opcionales) · ${safe.length}</div>` +
    (safe.length ? safe.map(row).join('') : '<div class="row pad"><div class="desc">No hay drivers nuevos y seguros en Windows Update.</div></div>') +
    (blocked.length ? `<div class="section-title">Descartados · ${blocked.length}</div>${blocked.map(row).join('')}` : '');
  $$('.row[data-id]', list).forEach((r) => {
    $('.row-main', r).addEventListener('click', (e) => { if (e.target.type !== 'checkbox') r.classList.toggle('open'); });
    const cb = $('input', r);
    cb.addEventListener('change', () => { cb.checked ? drvSel.add(r.dataset.id) : drvSel.delete(r.dataset.id); updateDrvTotals(); });
  });
  $$('[data-url]', list).forEach((b) => b.addEventListener('click', () => api.openUrl(b.dataset.url)));
  const nvb = $('#nvInstall', list);
  if (nvb) nvb.addEventListener('click', async () => {
    if (!(await confirmModal('Driver de NVIDIA', `<p>Se descargará el driver oficial <b>${esc(nv.latest)}</b> desde nvidia.com y se abrirá su instalador.</p><p class="muted">Antes se crea un punto de restauración. En el asistente de NVIDIA puedes elegir "Instalación limpia" si quieres.</p>`, 'Descargar'))) return;
    lockUi(true); setScene('scan');
    progressTarget = list; list.innerHTML = progressHtml('Preparando…');
    const r = await api.drvNvidia();
    progressTarget = null; setScene('done'); lockUi(false); drvData = null; updateDrvTotals();
    list.innerHTML = `<div class="empty">${r.ok ? `<h3>Instalador abierto</h3><p>Sigue los pasos del asistente de NVIDIA.<br><span class="muted">${esc(r.data)}</span></p>` : `Error: ${esc(r.error)}`}</div>`;
  });
  updateDrvTotals();
}
$('#drvScan').addEventListener('click', async () => {
  lockUi(true); setScene('scan');
  $('#drvList').innerHTML = progressHtml('Consultando Windows Update, NVIDIA y el catálogo de Microsoft…');
  const r = await api.drvScan();
  setScene('done'); lockUi(false);
  if (!r.ok) { $('#drvList').innerHTML = `<div class="empty">Error: ${esc(r.error)}</div>`; return; }
  drvData = r.data; drvSel.clear();   // nada se instala sin que lo elijas
  renderDrivers();
});
$('#drvInstall').addEventListener('click', async () => {
  const sel = drvAll().filter((i) => drvSel.has(i.id));
  const ok = await confirmModal('Instalar drivers', `<p>Se instalarán de a uno:</p><ul>${sel.map((i) => `<li>${esc(i.device || i.title)} (${esc(i.newVersion || i.newDate)})</li>`).join('')}</ul>
    <p class="muted">Antes se crea un punto de restauración y se copia cada driver actual. Si un dispositivo queda con error, se vuelve al anterior y no se sigue con los demás.</p>`, 'Instalar');
  if (!ok) return;
  lockUi(true); setScene('clean');
  progressTarget = $('#drvList');
  $('#drvList').innerHTML = progressHtml('Preparando…');
  const r = await api.drvInstall([...drvSel]);
  progressTarget = null;
  setScene('done'); lockUi(false); drvSel.clear(); drvData = null; updateDrvTotals();
  if (!r.ok) { $('#drvList').innerHTML = `<div class="empty">Error: ${esc(r.error)}</div>`; return; }
  const d = r.data, reboot = d.results.some((x) => x.rebootRequired);
  $('#drvList').innerHTML = `<div class="empty"><h3>${d.results.every((x) => x.ok) ? 'Listo' : 'Se detuvo'}</h3>
    ${d.results.map((x) => `<p>${x.ok ? '✓' : '✗'} ${esc(x.device || x.title)}${x.ok ? '' : ` — ${esc(x.error)}`}</p>`).join('')}
    ${d.pending ? `<p class="muted">${d.pending} no se instalaron porque el anterior falló.</p>` : ''}
    ${reboot ? '<p><b>Reinicia el equipo</b> para terminar.</p>' : ''}</div>`;
});

// ---------- Actualizar programas (winget) ----------
const out = $('#wingetOut');
let doneLines = [], liveLine = '';
const SPINNER = /^[\s\-\\|/]*$/;
function renderConsole() {
  const atBottom = out.scrollHeight - out.scrollTop - out.clientHeight < 40;
  out.textContent = doneLines.concat(liveLine ? [liveLine] : []).join('\n');
  if (atBottom) out.scrollTop = out.scrollHeight;
}
api.onWinget((text) => {
  // winget redibuja barras de progreso con \r: solo se conserva la última versión de cada línea
  for (const ch of text.split(/(\r\n|\n|\r)/)) {
    if (ch === '\n' || ch === '\r\n') { if (!SPINNER.test(liveLine)) doneLines.push(liveLine.trimEnd()); liveLine = ''; }
    else if (ch === '\r') liveLine = '';
    else liveLine += ch;
  }
  if (doneLines.length > 4000) doneLines = doneLines.slice(-3000);
  renderConsole();
});
$('#wingetRun').addEventListener('click', async () => {
  doneLines = ['Buscando actualizaciones de tus programas…', '']; liveLine = ''; renderConsole();
  $('#wingetRun').disabled = true; $('#wingetStop').classList.remove('hidden');
  setScene('scan');
  const r = await api.wingetUpgrade();
  $('#wingetRun').disabled = false; $('#wingetStop').classList.add('hidden');
  setScene('done');
  if (liveLine && !SPINNER.test(liveLine)) doneLines.push(liveLine); liveLine = '';
  const d = r.ok ? r.data : { code: -1, error: r.error };
  if (d.error) doneLines.push('', /ENOENT|no se reconoce|not recognized/i.test(d.error + doneLines.join(' ')) ? 'No se encontró winget. Instala "Instalador de aplicación" desde Microsoft Store.' : `Error: ${d.error}`);
  else doneLines.push('', d.code === 0 ? '✓ Terminado.' : `Terminado con avisos (código ${d.code}). Revisa arriba qué programas no se pudieron actualizar.`);
  renderConsole();
  toast(d.code === 0 ? 'Programas actualizados.' : 'Actualización terminada; revisa el detalle.', 5000);
});
$('#wingetStop').addEventListener('click', () => api.wingetStop());

// ---------- Reparar Windows (DISM, SFC, chkdsk, Windows Update, red, iconos) ----------
const rp = { lines: [], buf: '', reboot: false, results: [], logPath: null, running: false };
const RP_NAMES = { restore: 'Punto de restauración', dism: 'DISM', sfc: 'SFC', chkdsk: 'Disco C:', wu: 'Windows Update', net: 'Red', icons: 'Iconos' };
const RP_STATE = { ok: '✓ listo', warn: '⚠ revisar', fail: '✗ falló', run: 'en curso…' };
const PCT = /\d+(?:[.,]\d+)?\s*%/;
// repair-run.ps1 está escrito solo en ASCII: acá se le ponen los acentos a sus mensajes
const RP_ACC = { termino: 'terminó', codigo: 'código', encontro: 'encontró', reparo: 'reparó', danados: 'dañados', restauracion: 'restauración',
  ultimas: 'últimas', conexion: 'conexión', configuracion: 'configuración', cache: 'caché', proximo: 'próximo', algun: 'algún' };
const rpAcc = (t) => t.replace(/[A-Za-z]+/g, (w) => { const a = RP_ACC[w.toLowerCase()]; return a ? (w[0] === w[0].toUpperCase() ? a[0].toUpperCase() + a.slice(1) : a) : w; })
  .replace(/Windows ya creo/, 'Windows ya creó');
const rpOut = $('#rpOut');
function rpRender() {
  const atBottom = rpOut.scrollHeight - rpOut.scrollTop - rpOut.clientHeight < 40;
  const live = rp.buf && !rp.buf.startsWith('##') ? [{ t: rp.buf }] : [];
  rpOut.innerHTML = rp.lines.concat(live).map((l) => l.cls ? `<span class="${l.cls}">${esc(l.t)}</span>` : esc(l.t)).join('\n');
  if (atBottom) rpOut.scrollTop = rpOut.scrollHeight;
}
function rpBadge(id, st) { const i = $(`#rpTasks [data-st="${id}"]`); if (i) { i.className = st; i.textContent = RP_STATE[st] || ''; } }
function rpLine(raw) {
  const line = raw.replace(/\s+$/, '');
  let m;
  if ((m = line.match(/^##TASK (\w+)/))) { rpBadge(m[1], 'run'); rp.lines.push({ t: `── ${RP_NAMES[m[1]] || m[1]} ──`, cls: 'ok' }); return; }
  if ((m = line.match(/^##END (\w+) (ok|warn|fail) ([01]) ?(.*)$/))) {
    rpBadge(m[1], m[2]);
    if (m[3] === '1') rp.reboot = true;
    const text = rpAcc(m[4]);
    rp.results.push({ id: m[1], state: m[2], text });
    rp.lines.push({ t: `${m[2] === 'ok' ? '✓' : m[2] === 'warn' ? '⚠' : '✗'} ${text}`, cls: m[2] === 'fail' ? 'err' : m[2] === 'ok' ? 'ok' : '' }, { t: '' });
    return;
  }
  if (line.startsWith('##')) return;
  if (!line.trim()) { if (rp.lines.length && rp.lines[rp.lines.length - 1].t !== '') rp.lines.push({ t: '' }); return; }
  // DISM, SFC y chkdsk muestran el avance en una sola línea que se va pisando
  const prev = rp.lines[rp.lines.length - 1];
  if (prev && PCT.test(line) && PCT.test(prev.t) && !prev.cls) prev.t = line; else rp.lines.push({ t: line });
}
api.onRepair((text) => {
  const parts = (rp.buf + text).split(/\r\n|\n|\r/);
  rp.buf = parts.pop();
  parts.forEach(rpLine);
  if (rp.lines.length > 4000) rp.lines = rp.lines.slice(-3000);
  rpRender();
});
function rpSelected() { return $$('#rpTasks input:checked').map((c) => c.value); }
function rpUpdate() {
  const n = rpSelected().length;
  $('#rpTotal').textContent = n ? `${n} ${n > 1 ? 'reparaciones marcadas' : 'reparación marcada'}` : 'Nada marcado';
  $('#rpRun').disabled = rp.running || !n;
}
$$('#rpTasks input').forEach((c) => c.addEventListener('change', rpUpdate));
rpUpdate();
$('#rpRun').addEventListener('click', async () => {
  const ids = rpSelected();
  if (!ids.length || rp.running) return;
  Object.assign(rp, { lines: [], buf: '', reboot: false, results: [], logPath: null, running: true });
  $$('#rpTasks [data-st]').forEach((i) => { i.className = ''; i.textContent = ''; });
  $$('#rpTasks input, #rpRestore').forEach((c) => { c.disabled = true; });
  $('#rpTasks').classList.add('locked');
  $('#rpStop').classList.remove('hidden'); $('#rpReboot').classList.add('hidden'); $('#rpLog').disabled = true;
  rpUpdate(); rpRender();
  setScene('scan');
  const r = await api.repairRun(ids, $('#rpRestore').checked);
  rp.running = false;
  if (rp.buf) { rpLine(rp.buf); rp.buf = ''; }
  $$('#rpTasks input, #rpRestore').forEach((c) => { c.disabled = false; });
  $('#rpTasks').classList.remove('locked');
  $('#rpStop').classList.add('hidden');
  setScene('done');
  const d = r.ok ? r.data : { code: -1, error: r.error };
  rp.logPath = d.logPath || null; $('#rpLog').disabled = !rp.logPath;
  $$('#rpTasks i.run').forEach((i) => { i.className = 'warn'; i.textContent = '■ detenido'; });
  const fails = rp.results.filter((x) => x.state === 'fail').length, warns = rp.results.filter((x) => x.state === 'warn').length;
  if (d.error) rp.lines.push({ t: `Error: ${d.error}`, cls: 'err' });
  else if (d.code !== 0) rp.lines.push({ t: 'Se detuvo antes de terminar.', cls: 'err' });
  else rp.lines.push({ t: fails ? `Terminado: ${fails} ${fails > 1 ? 'reparaciones' : 'reparación'} con problemas (mira arriba).` : warns ? 'Terminado con avisos (mira arriba).' : '✓ Reparación terminada.', cls: fails ? 'err' : warns ? '' : 'ok' });
  if (rp.reboot) { rp.lines.push({ t: 'Reinicia el equipo para terminar.' }); $('#rpReboot').classList.remove('hidden'); }
  rpRender(); rpUpdate();
  toast(d.error ? `Error: ${esc(d.error)}` : fails || warns ? 'Reparación terminada con avisos; revisa el detalle.' : rp.reboot ? 'Reparación terminada. Reinicia para completarla.' : 'Reparación terminada.', 6000);
});
$('#rpStop').addEventListener('click', () => api.repairStop());
$('#rpReboot').addEventListener('click', () => api.repairReboot());
$('#rpLog').addEventListener('click', () => rp.logPath && api.openPath(rp.logPath));

// ---------- Desbloquear archivos (qué programa traba un archivo, cerrarlo y mandarlo a la Papelera) ----------
const ul = { target: null, data: null, busy: false, gone: false };
const UL_KIND = {
  app: '',
  explorer: 'Explorador de Windows: se cierra y se vuelve a abrir solo',
  service: 'Servicio de Windows: no se cierra desde aquí; se libera reiniciando el PC',
  system: 'Parte de Windows: no se cierra; se libera reiniciando el PC',
  self: 'Es el propio Dico',
};
function ulButtons() {
  const d = ul.data;
  const sel = $$('#ulList input:checked').length;
  $('#ulRescan').disabled = ul.busy || !ul.target || ul.gone;
  $('#ulClose').disabled = ul.busy || !sel;
  $('#ulTrash').disabled = ul.busy || !d || ul.gone || d.procs.length > 0;
}
function ulRender() {
  const d = ul.data;
  const t = $('#ulTarget');
  if (!ul.target) { t.classList.add('hidden'); return ulButtons(); }
  t.classList.remove('hidden');
  t.innerHTML = `<b>${esc(ul.target)}</b>${d ? `<small>${d.isDir ? `Carpeta · ${d.files.toLocaleString('es')} archivos revisados${d.truncated ? ' (solo los primeros)' : ''}` : 'Archivo'}</small>` : ''}`;
  const list = $('#ulList');
  if (ul.gone) list.innerHTML = '<div class="empty"><h3>✓ Enviado a la Papelera</h3>Si te equivocaste, lo recuperas desde la Papelera de reciclaje.</div>';
  else if (!d) list.innerHTML = '<div class="empty">Revisando qué programa lo tiene abierto…</div>';
  else if (!d.procs.length) list.innerHTML = `<div class="empty"><h3>✓ Nada lo tiene abierto</h3>${d.isDir ? 'Ningún programa tiene abiertos archivos de esta carpeta.' : 'Ningún programa tiene abierto este archivo.'}<br>Ya puedes borrarlo, moverlo o cambiarle el nombre. Si Windows igual no te deja, reinicia el PC.</div>`;
  else {
    list.innerHTML = d.procs.map((p) => {
      const can = p.kind === 'app' || p.kind === 'explorer';
      const note = UL_KIND[p.kind] || '';
      return `<label class="row ul-row${can ? '' : ' off'}"><input type="checkbox" value="${p.pid}" ${can ? 'checked' : 'disabled'}>
        <span class="ul-main"><b>${esc(p.app || p.name || 'Programa')}</b><small>${esc(p.path || p.name || '')} · PID ${p.pid}</small>${note ? `<em>${esc(note)}</em>` : ''}</span></label>`;
    }).join('');
    $$('#ulList input').forEach((c) => c.addEventListener('change', ulButtons));
  }
  const n = d ? d.procs.length : 0;
  $('#ulTotal').textContent = ul.gone ? 'En la Papelera' : !d ? 'Revisando…' : n ? `${n} ${n > 1 ? 'programas lo tienen abierto' : 'programa lo tiene abierto'}` : 'Libre';
  ulButtons();
}
async function ulScan(p) {
  if (!p || ul.busy) return;
  Object.assign(ul, { target: p, data: null, busy: true, gone: false });
  ulRender();
  const r = await api.unlockScan(p);
  ul.busy = false;
  if (!r.ok) { ul.target = null; $('#ulList').innerHTML = `<div class="empty">${esc(r.error)}</div>`; $('#ulTotal').textContent = '—'; ulRender(); return toast(`Error: ${esc(r.error)}`, 6000); }
  ul.data = r.data;
  ulRender();
}
async function ulPick(folder) { const r = await api.unlockPick(folder); if (r.ok && r.data) ulScan(r.data); }
$('#ulPickFile').addEventListener('click', () => ulPick(false));
$('#ulPickDir').addEventListener('click', () => ulPick(true));
$('#ulRescan').addEventListener('click', () => ulScan(ul.target));
const ulDrop = $('#ulDrop');
['dragenter', 'dragover'].forEach((ev) => ulDrop.addEventListener(ev, (e) => { e.preventDefault(); ulDrop.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => ulDrop.addEventListener(ev, () => ulDrop.classList.remove('over')));
ulDrop.addEventListener('drop', (e) => {
  e.preventDefault();
  const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  const p = f ? api.pathForFile(f) : '';
  if (p) ulScan(p); else toast('No se pudo leer lo que arrastraste. Usa los botones de arriba.', 5000);
});
$('#ulClose').addEventListener('click', async () => {
  const pids = $$('#ulList input:checked').map((c) => Number(c.value));
  if (!pids.length || ul.busy) return;
  ul.busy = true; ulButtons();
  const r = await api.unlockClose(pids);
  ul.busy = false;
  if (!r.ok) { ulButtons(); return toast(`Error: ${esc(r.error)}`, 6000); }
  if (r.data === null) { ulButtons(); return; }   // canceló
  const bad = r.data.filter((x) => !x.ok);
  toast(bad.length ? `No se pudo cerrar: ${esc(bad.map((x) => x.label || x.pid).join(', '))}. ${esc(bad[0].error || '')}` : 'Programas cerrados.', 6000);
  await ulScan(ul.target);
});
$('#ulTrash').addEventListener('click', async () => {
  if (!ul.target || ul.busy) return;
  ul.busy = true; ulButtons();
  const r = await api.finderTrash(ul.target);
  ul.busy = false;
  if (!r.ok) { ulButtons(); return toast(`No se pudo mandar a la Papelera: ${esc(r.error)}`, 7000); }
  ul.gone = true; ulRender();
  toast('Enviado a la Papelera.', 4000);
});

// ---------- Copia del sistema (imagen de Windows) ----------
const SB_DAYS = { MON: 'lunes', TUE: 'martes', WED: 'miércoles', THU: 'jueves', FRI: 'viernes', SAT: 'sábado', SUN: 'domingo' };
const sb = { info: null, sched: null, target: null, running: false, lines: [], live: '' };
$('#sbMonthday').innerHTML = Array.from({ length: 28 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('');
queueMicrotask(() => sbUpdate()); // "Solo ahora" por defecto: sin día ni hora a la vista
const fmtDate = (iso) => iso ? new Date(iso).toLocaleString('es', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : '—';
function whenText(c) {
  const at = `a las ${c.time}`;
  return c.freq === 'daily' ? `todos los días ${at}` : c.freq === 'weekly' ? `cada ${SB_DAYS[c.day] || c.day} ${at}` : `el día ${c.day} de cada mes ${at}`;
}
function sbForm() {
  const freq = $('#sbFreq').value;
  return { target: sb.target, freq, time: $('#sbTime').value, day: freq === 'weekly' ? $('#sbWeekday').value : $('#sbMonthday').value };
}
function sbUpdate() {
  const f = $('#sbFreq').value, once = f === 'once';
  $('#sbDayW').classList.toggle('hidden', f !== 'weekly');
  $('#sbDayM').classList.toggle('hidden', f !== 'monthly');
  $('#sbTimeL').classList.toggle('hidden', once);
  $('#sbWhenHint').textContent = once ? 'La copia empieza al pulsar el botón. Puedes seguir usando el PC mientras tanto.'
    : 'Si el PC está apagado a esa hora, la copia se hace en cuanto lo enciendas. No hace falta tener abierta esta app.';
  $('#sbGo').textContent = sb.running ? 'Copia en curso…' : once ? 'Hacer copia ahora' : (sb.sched && sb.sched.active ? 'Guardar programación' : 'Programar copia');
  $('#sbGo').disabled = sb.running || !sb.target;
  $('#sbStop').classList.toggle('hidden', !sb.running);
  $('#sbUnschedule').classList.toggle('hidden', !(sb.sched && sb.sched.active) || sb.running);
  const t = sb.info && sb.info.targets.find((x) => x.letter === sb.target);
  if (!sb.running) $('#sbInfo').innerHTML = t ? `Se guardará en <b>${esc(t.letter)}</b>${once ? ' ahora' : ` · <b>${esc(whenText(sbForm()))}</b>`}` : 'Elige un disco';
  const st = $('#sbStatus'), s = sb.sched;
  st.classList.toggle('hidden', !(s && s.active));
  if (s && s.active) {
    const res = s.lastRun ? (s.lastResult === 0 ? '<span class="badge alta">correcta</span>' : s.lastResult === 267009 ? '<span class="badge media">en curso</span>' : `<span class="badge baja">falló (código ${esc(s.lastResult)})</span>`) : '';
    st.innerHTML = `<div class="name">Copia programada: ${esc(whenText(s))} en ${esc(s.target)}</div>
      <div class="desc">Próxima: <b>${esc(fmtDate(s.next))}</b> · Última: ${s.lastRun ? esc(fmtDate(s.lastRun)) + ' ' + res : 'todavía ninguna'}</div>`;
  }
}
// wbadmin nombra la carpeta "Backup 2026-10-31 045537" -> "31/10/2026 a las 04:55"
const lastCopy = (s) => { const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2})(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]} a las ${m[4]}:${m[5]}` : s; };
function renderTargets() {
  const box = $('#sbTargets'), d = sb.info;
  if (!d.targets.length) {
    box.innerHTML = '<div class="sb-warn">No hay otro disco donde guardarla. Conecta un disco externo (formato NTFS) y pulsa <a id="sbRefresh">Volver a buscar</a>.</div>';
    $('#sbRefresh').onclick = loadSysbackup; sbUpdate(); return;
  }
  box.innerHTML = `<div class="desc">La copia ocupa unos <b>${fmt(d.needed)}</b> (lo usado en ${esc(d.system)} y las particiones de arranque).</div>` + d.targets.map((t) => {
    const fits = t.free > d.needed * 1.1;
    const badge = !fits ? '<span class="badge baja">no cabe</span>' : t.sameDisk ? '<span class="badge media">mismo disco que Windows</span>'
      : /USB/i.test(t.bus) ? '<span class="badge alta">externo</span>' : '<span class="badge alta">otro disco</span>';
    return `<label class="sb-target ${sb.target === t.letter ? 'sel' : ''}">
      <input type="radio" name="sbTarget" value="${esc(t.letter)}" ${sb.target === t.letter ? 'checked' : ''}>
      <div><div class="name">${esc(t.letter)} ${esc(t.label || '')}</div>
        <div class="desc">${fmt(t.free)} libres de ${fmt(t.size)} · ${esc(t.disk || '')}${t.bus ? ` (${esc(t.bus)})` : ''}${t.last ? ` · última copia: ${esc(lastCopy(t.last))}` : ''}</div></div>
      ${badge}
    </label>`;
  }).join('') + '<a class="sb-refresh" id="sbRefresh">Volver a buscar discos</a>';
  $$('input[name=sbTarget]', box).forEach((r) => r.addEventListener('change', () => { sb.target = r.value; renderTargets(); }));
  $('#sbRefresh').onclick = loadSysbackup;
  sbUpdate();
}
async function loadSysbackup() {
  if (sb.running) return;
  const [t, s, live] = await Promise.all([api.sbTargets(), api.sbScheduleInfo(), api.sbRunning()]);
  if (!t.ok) { $('#sbTargets').innerHTML = `<span class="muted">Error: ${esc(t.error)}</span>`; return; }
  sb.info = t.data; sb.sched = s.ok ? s.data : null;
  const fits = (x) => x.free > sb.info.needed * 1.1;
  if (sb.sched && sb.sched.active) {
    sb.target = sb.sched.target;
    $('#sbFreq').value = sb.sched.freq; $('#sbTime').value = sb.sched.time;
    if (sb.sched.freq === 'weekly') $('#sbWeekday').value = sb.sched.day;
    if (sb.sched.freq === 'monthly') $('#sbMonthday').value = sb.sched.day;
  }
  if (!sb.info.targets.some((x) => x.letter === sb.target)) {
    const best = sb.info.targets.find((x) => fits(x) && !x.sameDisk) || sb.info.targets.find(fits);
    sb.target = best ? best.letter : null;
  }
  renderTargets();
  if (live.ok && live.data) {
    const since = new Date(live.data);
    sbRun(`Copia del sistema en marcha desde las ${since.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })} (empezada antes):`, () => api.sbAttach(), since);
  }
}
['#sbFreq', '#sbWeekday', '#sbMonthday', '#sbTime'].forEach((id) => $(id).addEventListener('change', sbUpdate));

const sbOut = $('#sbOut');
function sbRender() {
  sbOut.textContent = sb.lines.concat(sb.live ? [sb.live] : []).join('\n');
  sbOut.scrollTop = sbOut.scrollHeight;
}
// Barra de progreso. wbadmin copia un volumen tras otro (EFI, C:, recuperación) y de cada uno escribe
// "Creando una copia de seguridad del volumen (C:); porcentaje copiado (37%)." / "Creating a backup of volume (C:), copied (37%)."
const elapsed = (ms) => { const m = Math.floor(ms / 60000); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min ${Math.floor(ms / 1000) % 60} s`; };
function sbProgress(end) {
  const box = $('#sbProg');
  if (end) box.classList.add(end);
  for (const l of [...sb.lines, sb.live]) {
    const m = l.match(/(?:volumen|volume)\s+(.*?)[,;]\s*(?:porcentaje\s+)?(?:copiado|copied)\s*\((\d{1,3})(?:[.,]\d+)?\s*%\)/i);
    if (!m) continue;
    const name = m[1].trim().replace(/^\((.*)\)$/, '$1');
    const v = sb.vols.find((x) => x.name === name) || (sb.vols.push({ name, pct: 0 }), sb.vols[sb.vols.length - 1]);
    v.pct = Math.max(v.pct, Number(m[2]));
  }
  const cur = sb.vols[sb.vols.length - 1];
  const pct = end === 'ok' ? 100 : cur ? cur.pct : null;
  $('#sbBarFill').style.width = pct == null ? '' : `${pct}%`;
  box.classList.toggle('indeterminate', pct == null && !end);
  $('#sbProgPct').textContent = pct == null ? '' : `${pct} %`;
  $('#sbProgLabel').textContent = end === 'ok' ? 'Copia terminada' : end === 'err' ? 'La copia no terminó bien'
    : cur ? `Copiando ${/^[A-Z]:$/i.test(cur.name) ? 'el disco ' + cur.name : cur.name}` : sb.attached ? `Copia en marcha desde las ${new Date(sb.start).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })} · esperando el avance de Windows…`
    : 'Preparando la copia (instantánea del disco)…';
  const done = sb.vols.filter((v) => v.pct >= 100 && v !== cur).map((v) => v.name);
  $('#sbProgSub').textContent = [`Tiempo: ${elapsed(Date.now() - sb.start)}`, sb.vols.length > 1 ? `volumen ${sb.vols.length}` : '',
    done.length ? `ya copiado: ${done.join(', ')}` : ''].filter(Boolean).join(' · ');
  if (sb.running && pct != null) $('#sbInfo').innerHTML = `Haciendo la copia… <b>${pct} %</b> <span class="muted">(puedes cerrar la app: sigue sola)</span>`;
}
api.onSysbackup((text) => {
  for (const ch of text.split(/(\r\n|\n|\r)/)) {
    if (ch === '\n' || ch === '\r\n') { const l = sb.live.trimEnd(); if (l.trim() && l !== sb.lines[sb.lines.length - 1]) sb.lines.push(l); sb.live = ''; }
    else if (ch === '\r') sb.live = '';
    else sb.live += ch;
  }
  sbProgress();
  sbRender();
});
// Sigue una copia de principio a fin: la que se acaba de empezar o una que ya estaba en marcha al abrir la app.
async function sbRun(header, call, since) {
  sb.running = true; sb.lines = [header, '']; sb.live = '';
  sb.start = since ? since.getTime() : Date.now(); sb.attached = !!since; sb.vols = []; sb.timer = setInterval(sbProgress, 1000);
  $('#sbProg').classList.remove('hidden', 'ok', 'err'); $('#sbProg').scrollIntoView({ block: 'nearest' });
  $('#sbLog').classList.remove('hidden'); sbRender(); sbUpdate(); sbProgress(); setScene('scan');
  $('#sbInfo').innerHTML = 'Haciendo la copia… <span class="muted">(puedes cerrar la app: sigue sola)</span>';
  const r = await call();
  sb.running = false;
  const d = r.ok ? (r.data || { code: 1 }) : { code: -1, error: r.error };
  if (sb.live.trim()) sb.lines.push(sb.live); sb.live = '';
  if (d.running) {
    clearInterval(sb.timer); sb.lines.push('', d.error); sbRender(); setScene('idle');
    $('#sbProg').classList.remove('indeterminate'); $('#sbProgLabel').textContent = 'La copia sigue en marcha (no se puede ver el avance)';
    toast(esc(d.error), 6000); sbUpdate(); return;
  }
  sb.lines.push('', d.error ? `Error: ${d.error}` : d.code === 0 ? '✓ Copia terminada.' : 'La copia no terminó bien. Revisa el mensaje de arriba.');
  clearInterval(sb.timer); sbProgress(d.code === 0 ? 'ok' : 'err');
  sbRender(); setScene(d.code === 0 ? 'cleaned' : 'idle');
  toast(d.code === 0 ? 'Copia del sistema terminada.' : 'La copia no terminó bien; revisa el detalle.', 6000);
  loadSysbackup();
}
$('#sbGo').addEventListener('click', async () => {
  const f = sbForm(), t = sb.info.targets.find((x) => x.letter === f.target);
  const warn = t.free <= sb.info.needed * 1.1 ? `<p style="color:var(--danger)">Parece que no hay sitio suficiente en ${esc(t.letter)} (${fmt(t.free)} libres, la copia ocupa unos ${fmt(sb.info.needed)}).</p>`
    : t.sameDisk ? '<p style="color:var(--warn)">Ese disco está en el mismo disco físico que Windows: si el disco se estropea, perderías también la copia.</p>' : '';
  if (f.freq !== 'once') {
    if (!(await confirmModal('Programar copia del sistema', `<p>Se hará una copia completa ${esc(whenText(f))} en <b>${esc(f.target)}</b>.</p>${warn}<p class="muted">Cada copia nueva actualiza la anterior en ese disco.</p>`, 'Programar'))) return;
    const r = await api.sbSchedule(f);
    if (!r.ok) { toast(`No se pudo programar: ${esc(r.error)}`, 6000); return; }
    sb.sched = r.data; sbUpdate();
    toast(`Copia programada ${esc(whenText(r.data))}. Próxima: ${esc(fmtDate(r.data.next))}.`, 6000);
    return;
  }
  if (!(await confirmModal('Hacer copia del sistema ahora', `<p>Se copiará el disco del sistema completo en <b>${esc(f.target)}</b>. Puede tardar de 20 minutos a más de una hora.</p>${warn}`, 'Empezar'))) return;
  sbRun(`> wbadmin start backup -backupTarget:${f.target} -allCritical`, () => api.sbCreate(f.target));
});
$('#sbStop').addEventListener('click', async () => {
  if (await confirmModal('Detener la copia', '<p>Una copia a medias no sirve para restaurar.</p>', 'Detener')) api.sbStop();
});
$('#sbUnschedule').addEventListener('click', async () => {
  if (!(await confirmModal('Quitar programación', '<p>Ya no se harán copias automáticas. Las copias que ya hay en el disco no se borran.</p>', 'Quitar'))) return;
  const r = await api.sbUnschedule();
  if (r.ok) { sb.sched = r.data; sbUpdate(); toast('Programación quitada.', 3000); } else toast(`Error: ${esc(r.error)}`, 5000);
});
$('#sbRecovery').addEventListener('click', async () => {
  if (!(await confirmModal('USB de recuperación', '<p>Se abre el asistente de Windows para crear un USB de arranque (necesitas un pendrive de 16 GB o más; se borrará entero).</p><p class="muted">Con ese USB puedes arrancar el PC y restaurar la copia aunque el disco esté formateado o Windows no arranque.</p>', 'Abrir asistente'))) return;
  const r = await api.sbRecoveryDrive(); if (!r.ok) toast(`Error: ${esc(r.error)}`, 5000);
});

api.onAskClose(async () => {
  const yes = await confirmModal('La copia del sistema se está haciendo',
    '<p>Si cierras la app, la copia sigue igual hasta terminar.</p><p class="muted">Al volver a abrirla verás cómo va.</p>', 'Cerrar', 'Seguir viendo');
  api.answerClose(yes);
});

// ---------- Ajustes ----------
const lines = (id) => $(id).value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
async function loadSettings() {
  const r = await api.getSettings();
  if (!r.ok) return toast(`Error: ${esc(r.error)}`);
  const st = r.data;
  $('#drives').innerHTML = st.availableDrives.map((d) => `<label class="keep check"><input type="checkbox" value="${esc(d)}" ${st.drives.map((x) => x.toUpperCase()).includes(d) ? 'checked' : ''}> ${esc(d)}</label>`).join('');
  $('#setDiskScan').checked = st.diskScan !== false;
  $('#setMinAge').value = st.minAgeHours;
  $('#setPatterns').value = st.patterns.join('\n');
  $('#setExclude').value = st.exclude.join('\n');
  $('#setNeverTouch').value = st.registryNeverTouch.join('\n');
  return st;
}
$('#saveSettings').addEventListener('click', async () => {
  const r = await api.saveSettings({
    drives: $$('#drives input:checked').map((c) => c.value),
    diskScan: $('#setDiskScan').checked,
    minAgeHours: Math.max(0, Number($('#setMinAge').value) || 0),
    patterns: lines('#setPatterns'), exclude: lines('#setExclude'), registryNeverTouch: lines('#setNeverTouch'),
  });
  if (r.ok) syncQuickSettings(r.data);
  toast(r.ok ? 'Ajustes guardados. Se aplican en el próximo análisis.' : `Error: ${esc(r.error)}`, 4000);
});
$('#resetSettings').addEventListener('click', async () => {
  if (!(await confirmModal('Valores por defecto', '<p>Se vuelven a los patrones, exclusiones y claves protegidas originales.</p>', 'Restablecer'))) return;
  const r = await api.resetSettings(); if (r.ok) { syncQuickSettings(r.data); loadSettings(); }
});
function syncQuickSettings(st) {
  const sel = $('#minAge');
  if (![...sel.options].some((o) => Number(o.value) === st.minAgeHours)) sel.add(new Option(String(st.minAgeHours), String(st.minAgeHours)));
  sel.value = String(st.minAgeHours);
  $('#restorePoint').checked = st.restorePoint !== false;
}
$('#minAge').addEventListener('change', (e) => api.saveSettings({ minAgeHours: Number(e.target.value) }));
$('#restorePoint').addEventListener('change', (e) => api.saveSettings({ restorePoint: e.target.checked }));
api.getSettings().then((r) => r.ok && syncQuickSettings(r.data));

// ---------- Discos (dentro de Diagnóstico) ----------
const DISK_KIND = { interno: 'Interno', usb: 'USB', red: 'Red', cd: 'CD/DVD' };
let diskTimer = null;
function diskHtml(d) {
  const pct = d.size ? Math.round((d.used / d.size) * 100) : 0;
  const level = pct >= 90 ? 'bad' : pct >= 75 ? 'warn' : 'ok';
  const tipo = [DISK_KIND[d.kind] || 'Disco', d.media && d.media !== 'Unspecified' ? d.media : '', d.bus && !/usb/i.test(d.bus) && d.kind === 'interno' ? d.bus : '']
    .filter(Boolean).join(' · ');
  const nombre = d.label || (d.system ? 'Windows' : d.kind === 'usb' ? 'Unidad USB' : 'Disco local');
  return `<div class="disk ${level}">
    <div class="disk-top"><span class="disk-letter">${esc(d.letter)}</span>
      <div class="disk-name"><b>${esc(nombre)}</b>${d.system ? ' <span class="disk-tag sys">Sistema</span>' : ''}
        <span class="disk-tag ${d.kind}">${esc(tipo)}</span>
        ${d.model ? `<div class="disk-model">${esc(d.model)}</div>` : ''}</div>
      <span class="disk-pct">${pct}%</span></div>
    <div class="disk-bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>
    <div class="disk-nums"><span>Ocupado <b>${fmt(d.used)}</b></span><span>Libre <b>${fmt(d.free)}</b></span><span>Total <b>${fmt(d.size)}</b></span></div>
  </div>`;
}
async function loadDisks() {
  const grid = $('#diskGrid');
  if (!grid) return;
  const r = await api.disksList();
  if (!r.ok) { $('#diskSummary').textContent = 'No se pudieron leer los discos: ' + r.error; return; }
  const ds = r.data;
  const usb = ds.filter((d) => d.kind === 'usb').length;
  const tot = ds.reduce((s, d) => s + d.size, 0), libre = ds.reduce((s, d) => s + d.free, 0);
  $('#diskSummary').textContent = `${ds.length} unidad${ds.length === 1 ? '' : 'es'}${usb ? ` · ${usb} por USB` : ''} · ${fmt(libre)} libres de ${fmt(tot)}`;
  grid.innerHTML = ds.map(diskHtml).join('') || '<div class="muted">No se encontraron discos.</div>';
  clearTimeout(diskTimer);
  // Mientras se ve Diagnóstico, se actualiza solo (por si conectás o sacás un USB)
  diskTimer = setTimeout(() => { if (document.body.dataset.view === 'optimize') loadDisks(); }, 5000);
}
$('#diskRefresh').addEventListener('click', loadDisks);

// ---------- Diagnóstico y optimización ----------
let optData = null;
const optSel = new Set();
const OPT_LEVEL = { bad: ['baja', 'Importante'], warn: ['media', 'Revisar'], info: ['alta', 'Opcional'] };
const VIEW_NAMES = { drivers: 'Drivers', junk: 'Archivos basura', sysbackup: 'Copia del sistema', startup: 'Inicio de Windows' };

function updateOptTotals() {
  const btn = $('#optApply');
  if (!optData) { $('#optTotal').textContent = '—'; btn.disabled = true; return; }
  const sel = optData.actions.filter((a) => optSel.has(a.id));
  const gain = sel.reduce((s, a) => s + (a.gain || 0), 0);
  $('#optTotal').innerHTML = `<b>${sel.length}</b> de ${optData.actions.length} seleccionadas${gain ? ` · unos <b>${fmt(gain)}</b> a liberar` : ''}`;
  btn.disabled = state.busy || !sel.length;
}

function optInfoHtml(i) {
  const rows = i.rows && i.rows.length;
  return `<div class="row opt-info ${rows ? '' : 'flat'}">
    <div class="opt-head"><span class="opt-dot ${i.status}"></span>
      <div><div class="name">${esc(i.title)}</div>${i.sub ? `<div class="desc">${esc(i.sub)}</div>` : ''}</div>
      <span class="opt-val">${esc(i.value)}</span><span class="chev">${rows ? '›' : ''}</span></div>
    ${rows ? `<div class="detail">${i.rows.map((r) => `<div class="loc"><span class="grow">${esc(r)}</span></div>`).join('')}</div>` : ''}
  </div>`;
}

function renderOptimize() {
  const d = optData, list = $('#optList');
  const advice = [...d.advice].sort((a, b) => ['bad', 'warn', 'info'].indexOf(a.level) - ['bad', 'warn', 'info'].indexOf(b.level));
  list.innerHTML = `
    ${advice.length ? `<div class="section-title">Recomendaciones</div>${advice.map((a) => `
      <div class="row pad opt-advice">
        <div class="name"><span class="badge ${OPT_LEVEL[a.level][0]}">${OPT_LEVEL[a.level][1]}</span> ${esc(a.title)}</div>
        <div class="desc">${esc(a.text)}</div>
        ${a.steps ? `<details><summary>Cómo hacerlo (en la BIOS)</summary><ol class="sb-steps">${a.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol></details>` : ''}
        ${a.go ? `<div><button class="ghost sm" data-goto="${esc(a.go)}">Ir a ${esc(VIEW_NAMES[a.go] || a.go)}</button></div>` : ''}
      </div>`).join('')}` : ''}
    <div class="section-title">Optimizaciones</div>
    ${d.actions.length ? d.actions.map((a) => `
      <div class="row" data-id="${esc(a.id)}">
        <div class="row-main">
          <input type="checkbox" ${optSel.has(a.id) ? 'checked' : ''} aria-label="${esc(a.name)}">
          <div><div class="name">${esc(a.name)}</div><div class="desc">${esc(a.desc)}</div></div>
          <span class="num"></span>
          <span class="size">${a.gain ? fmt(a.gain) : ''}</span>
          <span class="chev">›</span>
        </div>
        <div class="detail"><div>${esc(a.detail || '')}</div>${(a.rows || []).map((r) => `<div class="loc"><span class="grow"><code>${esc(r)}</code></span></div>`).join('')}</div>
      </div>`).join('') : '<div class="row pad"><div class="desc">No hay nada que optimizar: todo está en orden.</div></div>'}
    <div class="section-title">Tu equipo</div>${d.hw.map(optInfoHtml).join('')}
    <div class="section-title">Estabilidad (últimos 30 días)</div>${d.stab.map(optInfoHtml).join('')}
    <div class="section-title">Software</div>${d.soft.map(optInfoHtml).join('')}
    <div class="row pad"><div class="desc">Para lo que arranca con Windows, mira <button class="dv-link" data-goto="startup">Inicio de Windows</button>.</div></div>`;

  $$('.row[data-id]', list).forEach((row) => {
    $('.row-main', row).addEventListener('click', (e) => { if (e.target.type !== 'checkbox') row.classList.toggle('open'); });
    const cb = $('input', row);
    cb.addEventListener('change', () => { cb.checked ? optSel.add(row.dataset.id) : optSel.delete(row.dataset.id); updateOptTotals(); });
  });
  $$('.opt-info:not(.flat)', list).forEach((row) => $('.opt-head', row).addEventListener('click', () => row.classList.toggle('open')));
  $$('[data-goto]', list).forEach((b) => b.addEventListener('click', () => show(b.dataset.goto)));
  const important = d.advice.filter((a) => a.level !== 'info').length;
  $('[data-badge="optimize"]').textContent = important ? String(important) : '';
  updateOptTotals();
}

async function scanOptimize() {
  lockUi(true); setScene('scan');
  progressTarget = $('#optList');
  $('#optList').innerHTML = progressHtml('Revisando hardware, discos y registros de errores…');
  const r = await api.optScan();
  progressTarget = null; setScene('done'); lockUi(false);
  if (!r.ok) { $('#optList').innerHTML = `<div class="empty">Error: ${esc(r.error)}</div>`; return; }
  optData = r.data; optSel.clear();
  for (const a of optData.actions) if (a.default) optSel.add(a.id);
  renderOptimize();
}
$('#optScan').addEventListener('click', scanOptimize);

$('#optApply').addEventListener('click', async () => {
  const sel = optData.actions.filter((a) => optSel.has(a.id));
  const ok = await confirmModal('Aplicar optimizaciones', `<p>Se aplicará:</p>
    <ul>${sel.map((a) => `<li>${esc(a.name)}${a.gain ? ` — ${fmt(a.gain)}` : ''}</li>`).join('')}</ul>
    ${sel.some((a) => a.id === 'windowsOld') ? '<p class="muted">Aparecerá la ventana del Liberador de espacio de Windows: déjala, se cierra sola.</p>' : ''}
    <p class="muted">Se guarda un registro con lo que se hizo.</p>`, 'Aplicar');
  if (!ok) return;
  lockUi(true); setScene('clean');
  progressTarget = $('#optList');
  $('#optList').innerHTML = progressHtml('Aplicando…');
  const r = await api.optApply(sel.map((a) => a.id));
  progressTarget = null; setScene(r.ok ? 'cleaned' : 'idle');
  optData = null; optSel.clear(); lockUi(false);
  $('[data-badge="optimize"]').textContent = '';
  if (!r.ok) { $('#optList').innerHTML = `<div class="empty">Error: ${esc(r.error)}</div>`; return; }
  const d = r.data;
  $('#optList').innerHTML = `<div class="empty opt-done"><h3>Listo</h3>
    ${d.freed > 50 * 1024 ** 2 ? `<p>Recuperaste <b>${fmt(d.freed)}</b> en el disco del sistema.</p>` : ''}
    <div class="opt-results">${d.results.map((x) => `<div class="opt-res"><span class="opt-dot ${x.ok ? 'ok' : 'warn'}"></span><b>${esc(x.name)}</b><span>${esc(x.text)}</span></div>`).join('')}</div>
    <p><button class="ghost sm" data-log>Ver registro</button> <button class="ghost sm" data-rescan>Volver a analizar</button></p></div>`;
  $('[data-log]', $('#optList')).onclick = () => d.logPath && api.openPath(d.logPath);
  $('[data-rescan]', $('#optList')).onclick = scanOptimize;
  toast(d.freed > 50 * 1024 ** 2 ? `Optimización aplicada · ${fmt(d.freed)} recuperados.` : 'Optimización aplicada.', 4000);
});

// ---------- Puesta a punto ----------
// Revisa todo (basura, privacidad, registro, inicio, diagnóstico), pone una nota y arma la lista de qué hacer.
// "Arreglar lo recomendado" hace solo lo seguro (lo de la lista "Se arregla solo"), con punto de restauración y respaldos.
// Lo dudoso queda como sugerencia con un botón para ir a su sección.
// Optimizaciones seguras y reversibles. Las cachés de programación no: borrarlas hace la próxima compilación mucho más lenta.
const TU_AUTO_OPT = ['trim', 'crashDump', 'restoreSpace'];
const tu = { data: null, sel: new Set(), done: null };

function tuBuild(st, opt, disks) {
  const auto = [], manual = [];
  const pen = (k, n) => ({ key: k, pts: n });
  const penalties = [];
  // Archivos basura y privacidad: lo que sale marcado por defecto
  const j = totalsOf('junk'), p = totalsOf('privacy');
  if (j.count) {
    const pts = j.size > 2 * 2 ** 30 ? 15 : j.size > 500 * 2 ** 20 ? 10 : j.size > 100 * 2 ** 20 ? 5 : 2;
    penalties.push(pen('junk', pts));
    auto.push({ id: 'junk', title: `Borrar ${fmt(j.size)} de archivos basura`, text: `${j.count.toLocaleString('es')} archivos temporales, cachés, restos de actualizaciones y la Papelera. Lo que esté en uso se salta.`, go: 'junk' });
  }
  if (p.count) {
    penalties.push(pen('privacy', p.count > 500 ? 5 : 3));
    auto.push({ id: 'privacy', title: `Limpiar ${p.count.toLocaleString('es')} rastros de privacidad`, text: 'Historiales y cachés de los navegadores y de Windows. No cierra tus sesiones: las cookies no se tocan.', go: 'privacy' });
  }
  const regSafe = (state.data.registry || []).filter((i) => i.confidence === 'alta');
  if (regSafe.length) {
    penalties.push(pen('registry', regSafe.length > 50 ? 6 : 3));
    auto.push({ id: 'registry', title: `Quitar ${regSafe.length.toLocaleString('es')} restos seguros del registro`, text: 'Solo los que el análisis marca como seguros. Cada clave se exporta a un .reg antes de borrarla (sección Respaldos).', go: 'registry' });
  }
  const regOther = (state.data.registry || []).length - regSafe.length;
  if (regOther > 0) manual.push({ level: 'info', title: `${regOther.toLocaleString('es')} restos del registro para revisar a mano`, text: 'El análisis no está seguro de que sobren: míralos antes de borrarlos.', go: 'registry' });

  // Inicio de Windows
  if (st) {
    const progs = st.filter((i) => i.enabled && ['run', 'folder', 'app'].includes(i.source));
    const broken = st.filter((i) => i.enabled && !i.exists && !i.locked && ['run', 'folder', 'task'].includes(i.source));
    if (broken.length) {
      penalties.push(pen('startupBroken', Math.min(6, broken.length * 2)));
      auto.push({ id: 'startupBroken', title: `Desactivar ${broken.length} ${broken.length === 1 ? 'arranque que apunta' : 'arranques que apuntan'} a programas que ya no existen`, text: broken.map((i) => i.label).join(', ') + '. No hacen nada útil; solo se desactivan (no se borran).', go: 'startup', ids: broken.map((i) => i.id) });
    }
    if (progs.length > 5) {
      penalties.push(pen('startup', progs.length > 12 ? 12 : progs.length > 8 ? 8 : 4));
      manual.push({ level: progs.length > 8 ? 'warn' : 'info', title: `${progs.length} programas arrancan con Windows`, text: 'Cuantos más arrancan, más tarda en encender y más memoria se ocupa. Desactiva los que no uses siempre (se pueden volver a activar).', go: 'startup' });
    }
  }

  // Diagnóstico: hardware, estabilidad y optimizaciones
  if (opt) {
    for (const a of opt.actions) {
      if (!TU_AUTO_OPT.includes(a.id) || !a.default) continue;
      penalties.push(pen(`opt:${a.id}`, 3));
      auto.push({ id: `opt:${a.id}`, title: a.name + (a.gain ? ` (${fmt(a.gain)})` : ''), text: a.desc, go: 'optimize' });
    }
    const other = opt.actions.filter((a) => !(TU_AUTO_OPT.includes(a.id) && a.default) && a.id !== 'memDiag');
    if (other.length) manual.push({ level: 'info', title: `${other.length} ${other.length === 1 ? 'optimización opcional' : 'optimizaciones opcionales'}`, text: other.map((a) => a.name).join(' · ') + `. ${other.length === 1 ? 'Cambia' : 'Cambian'} cómo funciona Windows: elige tú en Diagnóstico.`, go: 'optimize' });
    const memDiag = opt.actions.find((a) => a.id === 'memDiag' && a.default);
    if (memDiag) manual.push({ level: 'warn', title: 'Conviene probar la memoria RAM', text: memDiag.desc + ' Se programa en Diagnóstico y se hace al reiniciar.', go: 'optimize' });
    for (const a of opt.advice) {
      penalties.push(pen(`adv:${a.id}`, a.level === 'bad' ? 15 : a.level === 'warn' ? 6 : 1));
      manual.push({ level: a.level, title: a.title, text: a.text, go: a.go || (a.steps ? 'optimize' : null) });
    }
    const s = opt.sys || {};
    if (s.stability != null && s.stability < 5) penalties.push(pen('stability', 10)); else if (s.stability != null && s.stability < 8) penalties.push(pen('stability', 4));
    if (s.bsods || s.appCrashes > 10 || (s.stability != null && s.stability < 5)) {
      manual.push({ level: 'warn', title: 'Revisar los archivos de Windows', text: `Hubo ${s.bsods ? 'pantallazos azules' : 'muchos cierres de programas'} en el último mes. "Reparar Windows" revisa y arregla los archivos del sistema (tarda entre 15 y 40 minutos).`, go: 'repair' });
    }
    if (s.uptimeH > 24 * 7) {
      penalties.push(pen('uptime', s.uptimeH > 24 * 14 ? 5 : 3));
      manual.push({ level: 'info', title: `La PC lleva ${Math.floor(s.uptimeH / 24)} días sin reiniciarse`, text: 'Reiniciar libera memoria y termina de instalar las actualizaciones. Ojo: "Apagar" con el inicio rápido no cuenta, tiene que ser "Reiniciar".' });
    }
    if (s.ramGB && s.ramGB < 7.5) {
      penalties.push(pen('ram', s.ramGB < 3.5 ? 10 : 5));
      manual.push({ level: s.ramGB < 3.5 ? 'warn' : 'info', title: `Tiene ${String(Math.round(s.ramGB)).replace('.', ',')} GB de memoria RAM`, text: 'Para Windows 10/11 con navegador y algunos programas abiertos lo cómodo son 8 GB o más. Sumar memoria es de las mejoras más baratas.' });
    }
  }
  const sysDisk = (disks || []).find((d) => d.system);
  if (sysDisk && /hdd/i.test(sysDisk.media || '')) {
    penalties.push(pen('hdd', 10));
    manual.push({ level: 'warn', title: 'Windows está en un disco mecánico (HDD)', text: 'Es lo que más frena a una PC hoy: pasar Windows a un SSD la hace varias veces más rápida al encender y al abrir programas. Ninguna limpieza se le acerca.' });
  }
  if (sysDisk && sysDisk.size && sysDisk.free / sysDisk.size < 0.15 && !(opt && opt.advice.some((a) => a.id.startsWith('space')))) {
    penalties.push(pen('space', 6));
    manual.push({ level: 'warn', title: `Queda poco espacio en ${sysDisk.letter}`, text: `${fmt(sysDisk.free)} libres de ${fmt(sysDisk.size)}. Con menos del 15 % libre Windows se pone lento. Mira Duplicados y Desinstalar programas.`, go: 'dupes' });
  }
  const order = { bad: 0, warn: 1, info: 2 };
  manual.sort((a, b) => order[a.level] - order[b.level]);
  return { auto, manual, penalties };
}

const tuScore = (penalties, skip = new Set()) => Math.max(0, Math.min(100, Math.round(100 - penalties.filter((x) => !skip.has(x.key)).reduce((a, x) => a + x.pts, 0))));
const tuLabel = (n) => (n >= 85 ? ['Muy bien', 'ok'] : n >= 70 ? ['Bien', 'ok'] : n >= 50 ? ['Mejorable', 'warn'] : ['Necesita atención', 'bad']);
// La nota "después" descuenta lo que se arregla: las claves de lo automático coinciden con su id
const tuKeys = (ids) => new Set(ids);

function tuRingHtml(n, label, cls) {
  const c = 2 * Math.PI * 52;
  return `<div class="tu-ring ${cls}"><svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="52" class="bg"/><circle cx="60" cy="60" r="52" class="fg" stroke-dasharray="${(c * n / 100).toFixed(1)} ${c.toFixed(1)}"/></svg><div><b>${n}</b><small>de 100</small></div></div>`;
}

function renderTuneup() {
  const d = tu.data, list = $('#tuList');
  const score = tuScore(d.penalties);
  const after = tuScore(d.penalties, tuKeys([...tu.sel]));
  const [label, cls] = tuLabel(score);
  const LV = { bad: ['baja', 'Importante'], warn: ['media', 'Revisar'], info: ['alta', 'Sugerencia'] };
  list.innerHTML = `
    <div class="tu-head glass">${tuRingHtml(score, label, cls)}
      <div class="tu-sum"><h3>${label}</h3>
        <p>${d.auto.length ? `Hay <b>${d.auto.length}</b> ${d.auto.length === 1 ? 'cosa que se arregla sola' : 'cosas que se arreglan solas'}` : 'No hay nada que arreglar solo'}${d.manual.length ? ` y <b>${d.manual.length}</b> ${d.manual.length === 1 ? 'sugerencia' : 'sugerencias'} para ver con calma` : ''}.</p>
        ${d.auto.length ? `<p class="muted">Arreglando lo marcado, la nota sube a unos <b data-after>${after}</b>.</p>` : ''}
      </div></div>
    ${d.auto.length ? `<div class="section-title">Se arregla solo <span class="sec-acts">Antes se crea un punto de restauración</span></div>
      ${d.auto.map((a) => `<div class="row" data-id="${esc(a.id)}"><div class="row-main">
        <input type="checkbox" ${tu.sel.has(a.id) ? 'checked' : ''} aria-label="${esc(a.title)}">
        <div><div class="name">${esc(a.title)}</div><div class="desc">${esc(a.text)}</div></div>
        ${a.go ? `<button class="ghost sm" data-goto="${esc(a.go)}">Ver</button>` : '<span></span>'}</div></div>`).join('')}` : ''}
    ${d.manual.length ? `<div class="section-title">Para ver con calma</div>
      ${d.manual.map((a) => `<div class="row pad opt-advice">
        <div class="name"><span class="badge ${LV[a.level][0]}">${LV[a.level][1]}</span> ${esc(a.title)}</div>
        <div class="desc">${esc(a.text)}</div>
        ${a.go ? `<div><button class="ghost sm" data-goto="${esc(a.go)}">Ir a ${esc(VIEW_NAMES_TU[a.go] || a.go)}</button></div>` : ''}
      </div>`).join('')}` : ''}
    ${!d.auto.length && !d.manual.length ? '<div class="empty"><h3>Todo en orden</h3><p>No se encontró nada para mejorar.</p></div>' : ''}`;
  $$('.row[data-id]', list).forEach((row) => {
    const cb = $('input', row);
    cb.addEventListener('change', () => { cb.checked ? tu.sel.add(row.dataset.id) : tu.sel.delete(row.dataset.id); updateTuTotals(); });
  });
  $$('[data-goto]', list).forEach((b) => b.addEventListener('click', () => show(b.dataset.goto)));
  const important = d.manual.filter((a) => a.level !== 'info').length + d.auto.length;
  $('[data-badge="tuneup"]').textContent = important ? String(important) : '';
  updateTuTotals();
}
const VIEW_NAMES_TU = { drivers: 'Drivers', junk: 'Archivos basura', privacy: 'Privacidad', registry: 'Registro y restos', sysbackup: 'Copia del sistema', startup: 'Inicio de Windows', optimize: 'Diagnóstico', repair: 'Reparar Windows', dupes: 'Duplicados' };

function updateTuTotals() {
  const btn = $('#tuFix');
  if (!btn) return;
  if (!tu.data) { $('#tuTotal').textContent = '—'; btn.disabled = true; return; }
  const n = tu.data.auto.filter((a) => tu.sel.has(a.id)).length;
  $('#tuTotal').innerHTML = `<b>${n}</b> de ${tu.data.auto.length} arreglos marcados`;
  const after = $('[data-after]'); if (after) after.textContent = tuScore(tu.data.penalties, tuKeys([...tu.sel]));
  btn.disabled = state.busy || !n;
}

async function scanTuneup() {
  lockUi(true); setScene('scan'); state.busyAll = true;
  const list = $('#tuList');
  const step = (t) => { list.innerHTML = progressHtml(t); progressTarget = list; state.tuRun = t.replace(/…$/, ''); };
  try {
    step('Buscando rastros de privacidad…'); await scanGroup('privacy');
    step('Buscando archivos basura…'); await scanGroup('junk');
    step('Revisando el registro…'); await scanRegistry();
    step('Revisando lo que arranca con Windows…');
    const st = await api.startupScan();
    if (st.ok) { stData = st.data; try { renderStartup(); } catch { /* la vista se dibuja al entrar */ } }
    step('Revisando hardware, discos y errores del último mes…');
    const op = await api.optScan();
    if (op.ok) { optData = op.data; optSel.clear(); for (const a of optData.actions) if (a.default) optSel.add(a.id); renderOptimize(); }
    const dk = await api.disksList();
    progressTarget = null;
    tu.data = tuBuild(st.ok ? st.data : null, op.ok ? op.data : null, dk.ok ? dk.data : []);
    tu.sel = new Set(tu.data.auto.map((a) => a.id));
    tu.errors = [st.ok ? null : `Inicio de Windows: ${st.error}`, op.ok ? null : `Diagnóstico: ${op.error}`].filter(Boolean);
    renderTuneup();
    if (tu.errors.length) list.insertAdjacentHTML('afterbegin', `<div class="row pad"><div class="desc">No se pudo revisar todo: ${esc(tu.errors.join(' · '))}</div></div>`);
  } catch (err) {
    progressTarget = null;
    list.innerHTML = `<div class="empty">Error: ${esc(err.message || err)}</div>`;
  } finally { state.busyAll = false; ocultarHeroBar(); state.tuRun = null; setScene('done'); lockUi(false); }
}
$('#tuScan').addEventListener('click', scanTuneup);

$('#tuFix').addEventListener('click', async () => {
  const d = tu.data;
  const sel = d.auto.filter((a) => tu.sel.has(a.id));
  if (!sel.length) return;
  const ok = await confirmModal('Arreglar lo recomendado', `<p>Se hará, en este orden:</p>
    <ul><li>Crear un punto de restauración de Windows</li>${sel.map((a) => `<li>${esc(a.title)}</li>`).join('')}</ul>
    <p class="muted">Todo queda respaldado (registro en .reg, programas de inicio solo desactivados) y con un registro de lo que se hizo. Lo de "Para ver con calma" no se toca.</p>`, 'Arreglar');
  if (!ok) return;
  const before = tuScore(d.penalties);
  lockUi(true); setScene('clean'); state.busyAll = true;
  const list = $('#tuList');
  const step = (t) => { list.innerHTML = progressHtml(t); progressTarget = list; state.tuRun = t.replace(/…$/, ''); };
  const res = [];   // { name, ok, text }
  const done = new Set();
  let freed = 0;
  try {
    step('Creando un punto de restauración…');
    const rp = await api.tuRestorePoint();
    res.push({ name: 'Punto de restauración', ok: rp.ok, text: rp.ok ? 'Creado (si ya había uno de hoy, Windows no hace otro).' : `No se pudo: ${rp.error}. Igual todo lo demás queda respaldado.` });
    for (const g of ['privacy', 'junk']) {
      if (!tu.sel.has(g)) continue;
      step(g === 'junk' ? 'Borrando archivos basura…' : 'Limpiando rastros de privacidad…');
      const r = await cleanGroup(g, { ask: false });
      progressTarget = list;
      if (r) { freed += r.freed || 0; done.add(g); }
      res.push({ name: g === 'junk' ? 'Archivos basura' : 'Privacidad', ok: !!r, text: r ? `${r.deleted.toLocaleString('es')} eliminados${r.freed ? ` · ${fmt(r.freed)} liberados` : ''}${r.skipped ? ` · ${r.skipped.toLocaleString('es')} en uso, se saltaron` : ''}.` : 'No se pudo limpiar.', log: r && r.logPath });
    }
    if (tu.sel.has('registry')) {
      step('Respaldando y quitando restos del registro…');
      state.sel.registry = new Set((state.data.registry || []).filter((i) => i.confidence === 'alta').map((i) => i.id));
      const r = await cleanRegistry({ ask: false });
      progressTarget = list;
      if (r) done.add('registry');
      res.push({ name: 'Registro', ok: !!r && !r.failed, text: r ? `${r.deleted} restos quitados${r.failed ? `, ${r.failed} no se pudieron` : ''}. Respaldo en la sección Respaldos.` : 'No se pudo.', log: r && r.backupDir });
    }
    const sb = d.auto.find((a) => a.id === 'startupBroken');
    if (sb && tu.sel.has('startupBroken')) {
      step('Desactivando arranques rotos…');
      let okN = 0;
      for (const id of sb.ids) { const r = await api.startupSet(id, false); if (r.ok) okN++; }
      if (okN === sb.ids.length) done.add('startupBroken');
      res.push({ name: 'Inicio de Windows', ok: okN === sb.ids.length, text: `${okN} de ${sb.ids.length} desactivados.` });
    }
    const optIds = d.auto.filter((a) => a.id.startsWith('opt:') && tu.sel.has(a.id)).map((a) => a.id.slice(4));
    if (optIds.length) {
      step('Aplicando optimizaciones…');
      const r = await api.optApply(optIds);
      progressTarget = list;
      if (r.ok) {
        freed += r.data.freed || 0;
        for (const x of r.data.results) { res.push({ name: x.name, ok: x.ok, text: x.text }); if (x.ok) done.add(`opt:${x.id}`); }
        optData = null; optSel.clear(); updateOptTotals();
        $('#optList').innerHTML = '<div class="empty">Se aplicaron optimizaciones desde Puesta a punto. Pulsa <b>Analizar</b> para ver el estado actual.</div>';
        $('[data-badge="optimize"]').textContent = '';
      } else res.push({ name: 'Optimizaciones', ok: false, text: r.error });
    }
  } catch (err) {
    res.push({ name: 'Error', ok: false, text: err.message || String(err) });
  } finally { progressTarget = null; state.busyAll = false; ocultarHeroBar(); state.tuRun = null; lockUi(false); }
  const afterScore = tuScore(d.penalties, done);
  setScene('cleaned');
  tu.data = null; tu.sel.clear(); updateTuTotals();
  $('[data-badge="tuneup"]').textContent = '';
  const [label, cls] = tuLabel(afterScore);
  list.innerHTML = `<div class="tu-head glass">${tuRingHtml(afterScore, label, cls)}
      <div class="tu-sum"><h3>Listo</h3><p>La nota pasó de <b>${before}</b> a <b>${afterScore}</b>${freed ? ` y se liberaron <b>${fmt(freed)}</b>` : ''}.</p>
      <p class="muted">Lo de "Para ver con calma" sigue pendiente: vuelve a revisar para verlo.</p></div></div>
    <div class="opt-results">${res.map((x) => `<div class="opt-res"><span class="opt-dot ${x.ok ? 'ok' : 'warn'}"></span><b>${esc(x.name)}</b><span>${esc(x.text)}</span>${x.log ? `<a data-open="${esc(x.log)}">Ver</a>` : ''}</div>`).join('')}</div>
    <p><button class="ghost sm" id="tuAgain">Volver a revisar</button></p>`;
  $$('[data-open]', list).forEach((a) => a.addEventListener('click', () => api.openPath(a.dataset.open)));
  $('#tuAgain').addEventListener('click', scanTuneup);
  toast(`Puesta a punto lista: nota ${before} → ${afterScore}${freed ? ` · ${fmt(freed)} liberados` : ''}.`, 5000);
});

// ---------- Monitor en vivo ----------
let monOn = false;
async function monStart() {
  if (monOn) return;
  monOn = true;
  const r = await api.sensorsStart();
  if (!r.ok) { monOn = false; $('#monBody').innerHTML = `<div class="empty">No se pudo leer los sensores: ${esc(r.error)}</div>`; }
}
function monStop() { if (!monOn) return; monOn = false; api.sensorsStop(); }

const num1 = (v, d = 0) => (v == null ? '—' : Number(v).toLocaleString('es', { maximumFractionDigits: d, minimumFractionDigits: d }));
const sens = (h, type, re) => (h ? h.sensors.filter((s) => s.type === type && (!re || re.test(s.name))) : []);
const first = (h, type, ...res) => { for (const re of res) { const s = sens(h, type, re)[0]; if (s) return s; } return null; };
// Semáforo de temperatura: verde, amarillo, rojo
const tempLevel = (v, warn, bad) => (v == null ? '' : v >= bad ? 'bad' : v >= warn ? 'warn' : 'ok');

// Medidor semicircular en SVG: arco de 0 a max, valor en el centro.
function gauge(id, label, value, max, unit, level, sub = '') {
  const pct = value == null ? 0 : Math.max(0, Math.min(1, value / max));
  const len = Math.PI * 80;
  return `<div class="gauge ${level}" id="${id}">
    <svg viewBox="0 0 200 120" aria-hidden="true">
      <path class="g-track" d="M20 105 A80 80 0 0 1 180 105"/>
      <path class="g-fill" d="M20 105 A80 80 0 0 1 180 105" stroke-dasharray="${len}" stroke-dashoffset="${len * (1 - pct)}"/>
    </svg>
    <div class="g-val"><b>${value == null ? '—' : num1(value, unit === 'GHz' ? 2 : 0)}</b><span>${value == null ? '' : unit}</span></div>
    <div class="g-label">${esc(label)}</div>
    <div class="g-sub">${sub}</div>
  </div>`;
}

function barRow(name, value, max, text, level) {
  const pct = value == null ? 0 : Math.max(2, Math.min(100, (value / max) * 100));
  return `<div class="m-row"><span class="m-name">${esc(name)}</span><span class="m-bar"><i class="${level}" style="width:${pct}%"></i></span><span class="m-val">${text}</span></div>`;
}

function renderMonitor(d) {
  const body = $('#monBody');
  if (d.error) { body.innerHTML = `<div class="empty">${esc(d.error)}</div>`; return; }
  const hw = d.hw || [];
  const cpu = hw.find((h) => h.type === 'Cpu');
  const gpu = hw.find((h) => /^Gpu(Nvidia|Amd)$/.test(h.type)) || hw.find((h) => h.type === 'GpuIntel');
  const mem = hw.find((h) => h.type === 'Memory' && /total|physical|generic/i.test(h.name)) || hw.find((h) => h.type === 'Memory');
  const boards = hw.filter((h) => h.type === 'SuperIO' || h.type === 'EmbeddedController');
  const disks = hw.filter((h) => h.type === 'Storage');

  const cpuTemp = first(cpu, 'Temperature', /package/i, /core max/i, /core average/i, /./);
  const cpuLoad = first(cpu, 'Load', /cpu total/i);
  const coreClocks = sens(cpu, 'Clock', /core|p-core|e-core/i).filter((s) => !/bus/i.test(s.name) && s.value > 0);
  const ghz = coreClocks.length ? Math.max(...coreClocks.map((s) => s.value)) / 1000 : d.cpuMhz ? d.cpuMhz / 1000 : null;
  const gpuTemp = first(gpu, 'Temperature', /gpu core/i, /./);
  const gpuLoad = first(gpu, 'Load', /gpu core/i);
  const memLoad = first(mem, 'Load', /memory/i);
  const memUsed = first(mem, 'Data', /used/i);

  const gauges = [
    gauge('g-ct', 'Temperatura del procesador', cpuTemp && cpuTemp.value, 100, '°C', tempLevel(cpuTemp && cpuTemp.value, 80, 90), cpuTemp ? `máx. ${num1(cpuTemp.max)} °C` : 'necesita PawnIO'),
    gauge('g-cs', 'Velocidad del procesador', ghz, 5, 'GHz', 'ok', coreClocks.length ? 'el núcleo más rápido' : 'promedio según Windows'),
    gauge('g-cl', 'Uso del procesador', cpuLoad && cpuLoad.value, 100, '%', tempLevel(cpuLoad && cpuLoad.value, 80, 95)),
    gauge('g-gt', 'Temperatura de la gráfica', gpuTemp && gpuTemp.value, 100, '°C', tempLevel(gpuTemp && gpuTemp.value, 80, 87), gpuLoad ? `uso ${num1(gpuLoad.value)} %` : ''),
    gauge('g-ml', 'Memoria RAM en uso', memLoad && memLoad.value, 100, '%', tempLevel(memLoad && memLoad.value, 85, 95), memUsed ? `${num1(memUsed.value, 1)} GB` : ''),
  ].join('');

  const card = (title, rows) => (rows ? `<div class="row pad m-card"><div class="name">${esc(title)}</div>${rows}</div>` : '');

  // Procesador: temperatura y velocidad por núcleo
  const coreTemps = sens(cpu, 'Temperature', /^(cpu |p-|e-)?core #\d+$/i);
  const cpuRows = [
    ...coreTemps.map((s) => barRow(s.name.replace(/^CPU /, ''), s.value, 100, `${num1(s.value)} °C`, tempLevel(s.value, 80, 90))),
    ...coreClocks.map((s) => barRow(`${s.name.replace(/^CPU /, '')} · velocidad`, s.value, 5000, `${num1(s.value / 1000, 2)} GHz`, 'ok')),
  ].join('');

  // Placa base: temperaturas y ventiladores del chip de sensores
  const boardRows = boards.map((b) => {
    // El chip da nombres genéricos ("Temperature #3", "Fan #1"): se traducen y los conectores vacíos se resumen.
    const nice = (n) => n.replace(/^Temperature #(\d+)$/i, 'Sensor $1').replace(/^Fan #(\d+)$/i, 'Ventilador $1');
    const temps = sens(b, 'Temperature').filter((s) => s.value > 0 && s.value < 125);
    const fans = sens(b, 'Fan');
    const spinning = fans.filter((s) => s.value > 0), empty = fans.length - spinning.length;
    return [
      ...temps.map((s) => barRow(nice(s.name), s.value, 100, `${num1(s.value)} °C`, tempLevel(s.value, 70, 85))),
      ...spinning.map((s) => barRow(nice(s.name), s.value, 2500, `${num1(s.value)} RPM`, 'ok')),
      empty ? `<div class="m-row"><span class="m-name muted">${empty} ${empty === 1 ? 'conector' : 'conectores'} de ventilador sin nada conectado</span></div>` : '',
    ].join('');
  }).join('');

  const gpuRows = gpu ? [
    ...sens(gpu, 'Temperature').map((s) => barRow(s.name, s.value, 100, `${num1(s.value)} °C`, tempLevel(s.value, 80, 87))),
    ...sens(gpu, 'Fan').map((s) => barRow(`Ventilador · ${s.name}`, s.value, 3000, s.value > 0 ? `${num1(s.value)} RPM` : 'parado (normal en reposo)', s.value > 0 ? 'ok' : '')),
    ...sens(gpu, 'Clock', /core|memory/i).map((s) => barRow(`Velocidad · ${s.name}`, s.value, /memory/i.test(s.name) ? 12000 : 3000, `${num1(s.value)} MHz`, 'ok')),
    ...sens(gpu, 'Load', /gpu core|memory controller/i).map((s) => barRow(`Uso · ${s.name}`, s.value, 100, `${num1(s.value)} %`, 'ok')),
    ...sens(gpu, 'Power', /package|board|total/i).slice(0, 1).map((s) => barRow('Consumo', s.value, 300, `${num1(s.value)} W`, 'ok')),
  ].join('') : '';

  const diskRows = disks.map((h) => {
    const t = first(h, 'Temperature', /composite/i, /./);
    const warn = first(h, 'Temperature', /warning/i);
    return t ? barRow(h.name, t.value, 100, `${num1(t.value)} °C`, tempLevel(t.value, warn ? warn.value - 10 : 60, warn ? warn.value : 70)) : '';
  }).join('');

  const note = d.pawnio ? '' : `<div class="row pad m-note">
      <div class="name">Faltan la temperatura del procesador y los ventiladores de la placa</div>
      <div class="desc">Windows no deja leer esos sensores. Hace falta <b>PawnIO</b>, un controlador gratuito y de código abierto (es el que usa LibreHardwareMonitor). Se instala una sola vez.</div>
      <div class="m-note-actions"><button class="primary sm" id="monPawnInstall">Instalar PawnIO</button><button class="ghost sm" id="monPawn">Ver la página oficial</button></div>
    </div>`;

  body.innerHTML = `${note}<div class="gauges">${gauges}</div>
    ${card(cpu ? cpu.name : 'Procesador', cpuRows)}
    ${card(boards.length ? `Placa base (${boards.map((b) => b.name).join(', ')})` : 'Placa base', boardRows)}
    ${card(gpu ? gpu.name : 'Tarjeta gráfica', gpuRows)}
    ${card('Discos', diskRows)}`;
  const pb = $('#monPawn'); if (pb) pb.onclick = () => api.openPawnio();
  const pi = $('#monPawnInstall'); if (pi) pi.onclick = installPawnio;
}

let monInstalling = false;
async function installPawnio() {
  const ok = await confirmModal('Instalar PawnIO', `
    <p>Se descargará la última versión oficial de <b>PawnIO</b> desde la página de su autor (unos 3 MB), se comprobará su firma digital y se abrirá su instalador.</p>
    <p class="muted">Solo permite <b>leer</b> los sensores del procesador y de la placa: la app nunca cambia los ventiladores. Si tu antivirus pregunta por un controlador, permítelo. Se desinstala desde Configuración → Aplicaciones como cualquier programa.</p>`, 'Descargar e instalar');
  if (!ok) return;
  monInstalling = true;
  const note = $('.m-note');
  if (note) note.innerHTML = progressHtml('Descargando PawnIO desde su página oficial…');
  const r = await api.installPawnio();
  monInstalling = false;
  if (!r.ok) { toast(`No se instaló PawnIO: ${esc(r.error)}`, 9000); }
  else if (r.data.installed) toast('PawnIO instalado. Ya se leen la temperatura del procesador y los ventiladores.', 6000);
  else toast('El instalador se cerró sin instalar PawnIO.', 5000);
  monOn = false; $('#monBody').innerHTML = '<div class="empty">Conectando con los sensores…</div>';
  if (document.body.dataset.view === 'monitor') monStart();
}

api.onSensors((d) => {
  if (d.installing) { const t = $('.m-note [data-ptext]'); if (t) t.textContent = d.installing; return; }
  if (monOn && !monInstalling) renderMonitor(d);
});

// Utilidades compartidas con tools.js (herramientas traídas de DeepClean)
window.ui = { toast, confirmModal, progressHtml, setScene, esc, fmt, show };

// ---------- Inicio ----------
api.isAdmin().then((r) => { if (r.ok && !r.data) $('#adminNote').classList.remove('hidden'); });
