// Herramientas traídas de DeepClean: desinstalar programas, duplicados, imágenes, copiar y respaldar,
// puntos de restauración y copias de Windows. Usan las mismas utilidades de la interfaz que app.js.
const api = window.api;
const { toast, confirmModal, progressHtml, setScene, esc, fmt } = window.ui;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const fmtDate = (v) => (v ? new Date(v).toLocaleString('es', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
const plural = (n, one, many) => `${n.toLocaleString('es')} ${n === 1 ? one : many}`;
const errHtml = (e) => `<div class="empty"><h3>No se pudo</h3><p>${esc(e)}</p></div>`;
const loaded = new Set();
const onView = (view, fn) => window.addEventListener('view-shown', (e) => { if (e.detail === view) fn(); });

// Lista de varios elementos para los avisos de confirmación
const listHtml = (items, max = 10) => `<ul>${items.slice(0, max).map((x) => `<li>${esc(x)}</li>`).join('')}${items.length > max ? `<li>… y ${items.length - max} más</li>` : ''}</ul>`;

// ---------- Elegir unidad o carpeta (chips de unidades + "Elegir carpeta…") ----------
const paths = { dup: '', img: '', cpSrc: '', cpDst: '' };
const pathChanged = {};
let drivesCache = null;
async function fillDrives() {
  if (!drivesCache) { const r = await api.drives(); drivesCache = r.ok ? r.data : []; }
  for (const box of $$('[data-drives]')) {
    const key = box.dataset.drives;
    box.innerHTML = drivesCache.map((d) => `<button class="ghost sm chip" data-drive="${esc(d)}">${esc(d.slice(0, 2))}</button>`).join('');
    $$('button', box).forEach((b) => b.addEventListener('click', () => setPath(key, b.dataset.drive)));
  }
}
function setPath(key, p) {
  paths[key] = p || '';
  const label = { dup: '#dupPath', img: '#imgPath', cpSrc: '#cpSrcPath', cpDst: '#cpDstPath' }[key];
  $(label).textContent = p || '';
  $$(`[data-drives="${key}"] .chip`).forEach((b) => b.classList.toggle('on', b.dataset.drive.toLowerCase() === (p || '').toLowerCase()));
  pathChanged[key] && pathChanged[key]();
}
$$('[data-pick]').forEach((b) => b.addEventListener('click', async () => {
  const titles = { dup: 'Dónde buscar duplicados', img: 'Dónde buscar imágenes', cpSrc: 'Qué quieres copiar', cpDst: 'Dónde guardar la copia' };
  const r = await api.pickFolder(titles[b.dataset.pick]);
  if (r.ok && r.data) setPath(b.dataset.pick, r.data);
}));

// Pestañas tipo "segmento"
function segTabs(attr, onChange) {
  $$(`[${attr}]`).forEach((b) => b.addEventListener('click', () => {
    $$(`[${attr}]`).forEach((x) => x.classList.toggle('on', x === b));
    onChange(b.getAttribute(attr));
  }));
}

// =====================================================================
//  DESINSTALAR PROGRAMAS / APPS DE WINDOWS
// =====================================================================
const un = { tab: 'programs', mode: 'list', progs: null, apps: null, sel: null, left: null, leftSel: new Set(), appSel: new Set(), busy: false, prog: null };

const fold = (s) => String(s).toLowerCase().replace(/[\u00c0-\u024f]/g, (c) => c.normalize('NFD')[0]);
function unFiltered(items, nameOf, extraOf) {
  const q = fold($('#unSearch').value.trim());
  const showSys = $('#unShowSys').checked;
  return items.filter((i) => (showSys || !i.essential) && (!q || fold(nameOf(i)).includes(q) || fold(extraOf(i) || '').includes(q)));
}
const iconHtml = (url, name) => url ? `<img class="tb-icon" src="${esc(url)}" alt="">` : `<span class="tb-icon letter">${esc((name || '?').trim().charAt(0).toUpperCase())}</span>`;

function unRender() {
  const list = $('#unList');
  const inLeft = un.mode === 'leftovers';
  $('#unBack').classList.toggle('hidden', !inLeft);
  $('#unScan').classList.toggle('hidden', inLeft || un.tab === 'apps');
  $('#unRestoreL').classList.toggle('hidden', inLeft || un.tab === 'apps');
  $('#unAllUsersL').classList.toggle('hidden', un.tab !== 'apps');
  $('#unSearch').parentElement.classList.toggle('hidden', inLeft);
  if (inLeft) return unRenderLeft();
  if (un.tab === 'apps') return unRenderApps();
  if (!un.progs) return;
  const items = unFiltered(un.progs, (p) => p.name, (p) => p.publisher);
  const hidden = un.progs.filter((p) => p.essential).length;
  $('#unTotal').innerHTML = `<b>${items.length}</b> programas${!$('#unShowSys').checked && hidden ? ` · ${hidden} del sistema, ocultos` : ''}${un.sel ? ` · elegido: <b>${esc(un.progs.find((p) => p.key === un.sel)?.name || '')}</b>` : ''}`;
  $('#unGo').textContent = 'Desinstalar';
  $('#unGo').className = 'primary';
  $('#unGo').disabled = $('#unScan').disabled = un.busy || !un.sel;
  if (!items.length) { list.innerHTML = '<div class="empty">Ningún programa coincide con la búsqueda.</div>'; return; }
  list.innerHTML = `<div class="tb" role="table">
    <div class="tb-tr tb-th un-cols" role="row"><span></span><span>Programa</span><span>Fabricante</span><span>Versión</span><span>Instalado</span><span class="r">Tamaño</span></div>
    ${items.map((p) => `<div class="tb-tr un-cols tb-pick ${un.sel === p.key ? 'sel' : ''}" role="row" data-key="${esc(p.key)}" title="${esc(p.scope)}">
      ${iconHtml(p.iconUrl, p.name)}<span class="tb-name">${esc(p.name)}</span><span class="tb-dim">${esc(p.publisher)}</span>
      <span class="tb-dim">${esc(p.version)}</span><span class="tb-dim">${esc(p.date)}</span><span class="r tb-dim">${p.size ? fmt(p.size) : ''}</span></div>`).join('')}
  </div>`;
  $$('.tb-pick', list).forEach((r) => {
    r.addEventListener('click', () => { un.sel = r.dataset.key; unRender(); });
    r.addEventListener('dblclick', () => { un.sel = r.dataset.key; $('#unGo').click(); });
  });
}

function unRenderApps() {
  const list = $('#unList');
  if (!un.apps) return;
  const items = unFiltered(un.apps, (a) => a.display, (a) => a.name);
  const hidden = un.apps.filter((a) => a.essential).length;
  $('#unTotal').innerHTML = `<b>${un.appSel.size}</b> marcadas de ${items.length} apps${!$('#unShowSys').checked && hidden ? ` · ${hidden} esenciales ocultas` : ''}`;
  $('#unGo').textContent = 'Desinstalar marcadas';
  $('#unGo').className = 'danger';
  $('#unGo').disabled = un.busy || !un.appSel.size;
  if (!items.length) { list.innerHTML = '<div class="empty">Ninguna app coincide con la búsqueda.</div>'; return; }
  list.innerHTML = `<div class="tb" role="table">
    <div class="tb-tr tb-th app-cols" role="row"><span></span><span></span><span>App</span><span>Fabricante</span><span>Versión</span></div>
    ${items.map((a) => `<label class="tb-tr app-cols" role="row" title="${esc(a.name)}">
      <input type="checkbox" class="st-check" data-app="${esc(a.fullName)}" ${un.appSel.has(a.fullName) ? 'checked' : ''}>
      ${iconHtml(a.iconUrl, a.display)}<span class="tb-name">${esc(a.display)}</span><span class="tb-dim">${esc(a.publisher)}</span><span class="tb-dim">${esc(a.version)}</span></label>`).join('')}
  </div>`;
  $$('[data-app]', list).forEach((c) => c.addEventListener('change', () => { c.checked ? un.appSel.add(c.dataset.app) : un.appSel.delete(c.dataset.app); unRenderApps(); }));
}

const KIND = { reg: 'Claves de registro', run: 'Inicio automático', svc: 'Servicios', task: 'Tareas programadas', dir: 'Carpetas', file: 'Archivos y accesos directos' };
function unRenderLeft() {
  const list = $('#unList'), items = un.left || [];
  const sel = items.filter((x) => un.leftSel.has(x.id));
  $('#unTotal').innerHTML = `Restos de <b>${esc(un.prog.name)}</b>: <b>${sel.length}</b> marcados de ${items.length}${sel.length ? ` · ${fmt(sel.reduce((a, x) => a + (x.size || 0), 0))}` : ''}`;
  $('#unGo').textContent = 'Borrar seleccionado';
  $('#unGo').className = 'danger';
  $('#unGo').disabled = un.busy || !sel.length;
  if (!items.length) { list.innerHTML = `<div class="empty"><h3>Todo limpio</h3><p>No quedan restos de ${esc(un.prog.name)}.</p></div>`; return; }
  const kinds = Object.keys(KIND).filter((k) => items.some((x) => x.kind === k));
  const installed = (un.progs || []).some((p) => p.key === un.prog.key);
  list.innerHTML = (installed ? `<div class="running"><span><b>${esc(un.prog.name)}</b> sigue instalado. Borrar estos restos lo quita a la fuerza y deja de funcionar: úsalo solo si su desinstalador no anda.</span></div>` : '') +
    `<p class="dv-head">Marcados = coincidencia segura · Sin marcar = revisar antes de borrar.</p>` + kinds.map((k) => {
    const g = items.filter((x) => x.kind === k);
    return `<div class="section-title">${KIND[k]} <span class="muted">(${g.length})</span></div><div class="tb">${g.map((x) => `
      <label class="tb-tr left-cols" title="${esc(x.path)}">
        <input type="checkbox" class="st-check" data-left="${esc(x.id)}" ${un.leftSel.has(x.id) ? 'checked' : ''}>
        <span class="tb-path"><code>${esc(x.kind === 'run' ? x.path.replace('|', ' → ') : x.path)}</code><small class="${x.sel ? '' : 'warn'}">${esc(x.detail)}</small></span>
        <span class="r tb-dim">${x.size ? fmt(x.size) : ''}</span></label>`).join('')}</div>`;
  }).join('');
  $$('[data-left]', list).forEach((c) => c.addEventListener('change', () => { c.checked ? un.leftSel.add(c.dataset.left) : un.leftSel.delete(c.dataset.left); unRenderLeft(); }));
}

function unBusy(on, text) {
  un.busy = on;
  ['#unGo', '#unScan', '#unRefresh', '#unBack'].forEach((s) => { $(s).disabled = on; });
  if (on && text) $('#unList').innerHTML = progressHtml(text);
  if (!on) unRender();
}

async function unLoad(force) {
  if (un.tab === 'apps') {
    if (un.apps && !force) return unRender();
    unBusy(true, 'Leyendo las apps instaladas…');
    const r = await api.appsList($('#unAllUsers').checked);
    un.busy = false;
    if (!r.ok) { $('#unList').innerHTML = errHtml(r.error); unBusy(false); $('#unList').innerHTML = errHtml(r.error); return; }
    un.apps = r.data; un.appSel.clear(); unBusy(false); return;
  }
  if (un.progs && !force) return unRender();
  unBusy(true, 'Leyendo los programas instalados…');
  const r = await api.uninstList();
  un.busy = false;
  if (!r.ok) { unBusy(false); $('#unList').innerHTML = errHtml(r.error); return; }
  un.progs = r.data;
  if (un.sel && !un.progs.some((p) => p.key === un.sel)) un.sel = null;
  unBusy(false);
}

async function unScanLeft(prog) {
  un.prog = prog; un.mode = 'leftovers';
  unBusy(true, `Buscando restos de ${prog.name} en el registro y el disco…`);
  setScene('scan');
  const r = await api.uninstLeftovers(prog.key);
  setScene('done');
  un.busy = false;
  if (!r.ok) { un.left = []; unBusy(false); $('#unList').innerHTML = errHtml(r.error); return; }
  un.left = r.data;
  un.leftSel = new Set(r.data.filter((x) => x.sel).map((x) => x.id));
  unBusy(false);
}

async function unUninstall() {
  const p = un.progs.find((x) => x.key === un.sel);
  if (!p) return;
  if (!(await confirmModal('Desinstalar', `<p>¿Desinstalar <b>${esc(p.name)}</b>?</p><p class="muted">Se abrirá su propio desinstalador: sigue sus pasos. Cuando termine, Dico PC Suite busca los restos en el registro y el disco para que elijas qué borrar.</p>`, 'Desinstalar'))) return;
  if ($('#unRestore').checked) {
    unBusy(true, 'Creando punto de restauración (puede tardar un minuto)…');
    const rp = await api.uninstRestorePoint(p.name);
    if (!rp.ok) {
      un.busy = false;
      const go = await confirmModal('Sin punto de restauración', `<p>No se pudo crear el punto de restauración.</p><p class="muted">${esc(rp.error)}<br>Puede que la Protección del sistema esté desactivada o que ya se haya creado uno en las últimas 24 horas.</p><p>¿Seguir con la desinstalación igualmente?</p>`, 'Seguir');
      if (!go) { unBusy(false); return; }
    }
  }
  unBusy(true, `Esperando a que termine el desinstalador de ${p.name}…`);
  setScene('clean');
  const r = await api.uninstRun(p.key);
  un.busy = false;
  if (!r.ok) { setScene('idle'); unBusy(false); toast(esc(r.error), 7000); return; }
  if (r.data.stillInstalled) {
    const go = await confirmModal('¿Sigue instalado?', `<p><b>${esc(p.name)}</b> parece seguir instalado (¿se canceló la desinstalación, o el desinstalador sigue abierto en otra ventana?).</p><p class="muted">Puedes buscar los restos igualmente, pero si sigue instalado <b>no borres su carpeta de instalación</b>.</p>`, 'Buscar restos');
    if (!go) { setScene('idle'); unBusy(false); return; }
  }
  await unScanLeft(p);
}

async function unRemoveLeft() {
  const sel = un.left.filter((x) => un.leftSel.has(x.id));
  const ok = await confirmModal('Borrar restos', `<p>Se borrarán <b>${plural(sel.length, 'elemento', 'elementos')}</b> de ${esc(un.prog.name)}.</p>
    <p class="muted">Las claves de registro se guardan antes en <b>Respaldos</b> (se pueden restaurar). Las carpetas y archivos van a la Papelera de reciclaje.</p>`, 'Borrar');
  if (!ok) return;
  unBusy(true, 'Borrando restos…');
  setScene('clean');
  const r = await api.uninstRemove(sel.map((x) => x.id), un.prog.name);
  un.busy = false;
  if (!r.ok) { setScene('idle'); unBusy(false); toast(`Error: ${esc(r.error)}`, 7000); return; }
  setScene('cleaned');
  const d = r.data;
  toast(`Borrados ${d.ok} de ${d.total}.${d.failed.length ? ` ${d.failed.length} no se pudieron (puede que estén en uso: reinicia y vuelve a intentarlo).` : ''}`, 8000);
  if (d.failed.length) console.warn('Restos no borrados', d.failed);
  un.progs = null;
  await unLoad(true);
  await unScanLeft(un.prog);
}

async function unRemoveApps() {
  const names = [...un.appSel];
  const all = $('#unAllUsers').checked;
  const labels = names.map((n) => un.apps.find((a) => a.fullName === n)?.display || n);
  const ok = await confirmModal('Desinstalar apps', `<p>Se desinstalarán <b>${plural(names.length, 'app', 'apps')}</b> ${all ? 'para <b>todos</b> los usuarios' : 'para tu usuario'}:</p>${listHtml(labels)}<p class="muted">Se pueden volver a instalar desde la Microsoft Store.</p>`, 'Desinstalar');
  if (!ok) return;
  unBusy(true, 'Desinstalando apps…');
  const off = progressInto('#unList');
  const r = await api.appsRemove(names, all);
  off(); un.busy = false;
  if (!r.ok) { unBusy(false); toast(`Error: ${esc(r.error)}`, 7000); return; }
  toast(`Desinstaladas ${r.data.ok} de ${names.length}.${r.data.failed.length ? ` No se pudieron: ${esc(r.data.failed.map((f) => f.name).join(', '))}.` : ''}`, 8000);
  un.apps = null; await unLoad(true);
}

// El canal general de progreso escribe en el anillo de carga visible
let progressSel = null;
api.onProgress((p) => { if (progressSel) window.setBar($(progressSel), p.total ? Math.max(0, ((p.step - 1) / p.total) * 100) : null, p.total ? `${p.text}  (${p.step}/${p.total})` : p.text); });
const progressInto = (sel) => { progressSel = sel; return () => { progressSel = null; }; };

segTabs('data-untab', (t) => { un.tab = t; un.mode = 'list'; $('#unShowSys').parentElement.lastChild.textContent = t === 'apps' ? ' Mostrar apps esenciales' : ' Mostrar componentes del sistema'; unLoad(); });
$('#unSearch').addEventListener('input', () => unRender());
$('#unShowSys').addEventListener('change', () => unRender());
$('#unAllUsers').addEventListener('change', () => unLoad(true));
$('#unRefresh').addEventListener('click', () => { un.mode = 'list'; unLoad(true); });
$('#unBack').addEventListener('click', () => { un.mode = 'list'; unRender(); });
$('#unScan').addEventListener('click', () => { const p = un.progs.find((x) => x.key === un.sel); if (p) unScanLeft(p); });
$('#unGo').addEventListener('click', () => {
  if (un.busy) return;
  if (un.mode === 'leftovers') return unRemoveLeft();
  if (un.tab === 'apps') return unRemoveApps();
  return unUninstall();
});
onView('uninstall', () => unLoad());

// =====================================================================
//  ARCHIVOS DUPLICADOS
// =====================================================================
const dup = { groups: null, sel: new Set(), busy: false };
api.onFiles((p) => {
  const target = dup.busy ? '#dupList' : img.busy ? '#imgList' : null;
  if (!target) return;
  window.setBar($(target), p.pct != null ? p.pct : null, p.pct != null ? p.text : `${p.text}${p.files ? ` · ${p.files.toLocaleString('es')} archivos` : ''}`);
});
function dupTotals() {
  const all = dup.groups ? dup.groups.flat() : [];
  const sel = all.filter((f) => dup.sel.has(f.path));
  const waste = dup.groups ? dup.groups.reduce((a, g) => a + g[0].size * (g.length - 1), 0) : 0;
  $('#dupTotal').innerHTML = dup.groups ? `${plural(dup.groups.length, 'grupo', 'grupos')} · ${fmt(waste)} repetidos · marcados: <b>${sel.length}</b> (${fmt(sel.reduce((a, f) => a + f.size, 0))})` : '—';
  $('#dupDelete').disabled = dup.busy || !sel.length;
  $('#dupAuto').disabled = $('#dupNone').disabled = dup.busy || !all.length;
  // Aviso si en algún grupo quedan todas marcadas
  const allMarked = dup.groups ? dup.groups.filter((g) => g.every((f) => dup.sel.has(f.path))).length : 0;
  if (allMarked) $('#dupTotal').innerHTML += ` · <span class="warn-text">${plural(allMarked, 'grupo tiene', 'grupos tienen')} todas las copias marcadas</span>`;
}
function dupRender() {
  const list = $('#dupList');
  if (!dup.groups.length) { list.innerHTML = '<div class="empty"><h3>Sin duplicados</h3><p>No se encontraron archivos repetidos.</p></div>'; dupTotals(); return; }
  const shown = dup.groups.slice(0, 400);
  list.innerHTML = shown.map((g, i) => `
    <div class="dup-group"><div class="section-title">Grupo ${i + 1} · ${plural(g.length, 'copia', 'copias')} de ${fmt(g[0].size)} · ${esc(g[0].path.split('\\').pop())}</div>
    <div class="tb">${g.map((f) => `
      <label class="tb-tr dup-cols" title="${esc(f.path)}">
        <input type="checkbox" class="st-check" data-dup="${esc(f.path)}" ${dup.sel.has(f.path) ? 'checked' : ''}>
        <span class="tb-path"><code>${esc(f.path)}</code></span>
        <span class="tb-dim">${fmtDate(f.mtime)}</span>
        <button class="dv-link" data-reveal="${esc(f.path)}">Mostrar</button></label>`).join('')}</div></div>`).join('') +
    (dup.groups.length > shown.length ? `<div class="empty">Se muestran los ${shown.length} grupos que más ocupan de ${dup.groups.length}.</div>` : '');
  $$('[data-dup]', list).forEach((c) => c.addEventListener('change', () => { c.checked ? dup.sel.add(c.dataset.dup) : dup.sel.delete(c.dataset.dup); dupTotals(); }));
  $$('[data-reveal]', list).forEach((b) => b.addEventListener('click', (e) => { e.preventDefault(); api.reveal(b.dataset.reveal); }));
  dupTotals();
}
function dupAutoMark() {
  const newest = $('#dupKeep').value === 'new';
  dup.sel.clear();
  for (const g of dup.groups) {
    let keep = g[0];
    for (const f of g) {
      const better = newest ? f.mtime > keep.mtime : f.mtime < keep.mtime;
      if (better || (f.mtime === keep.mtime && f.path.length < keep.path.length)) keep = f;
    }
    for (const f of g) if (f !== keep) dup.sel.add(f.path);
  }
  dupRender();
}
$('#dupScan').addEventListener('click', async () => {
  if (!paths.dup) { toast('Elige una unidad o carpeta.', 3000); return; }
  dup.busy = true; dup.groups = null; dup.sel.clear(); dupTotals();
  $('#dupScan').disabled = true; $('#dupCancel').classList.remove('hidden');
  $('#dupList').innerHTML = progressHtml('Buscando archivos…');
  setScene('scan');
  const r = await api.dupes({ root: paths.dup, minKB: Number($('#dupMin').value) || 0, excludeSystem: $('#dupSys').checked, skipPrograms: $('#dupProg').checked });
  dup.busy = false; setScene('done');
  $('#dupScan').disabled = false; $('#dupCancel').classList.add('hidden');
  if (!r.ok) { $('#dupList').innerHTML = errHtml(r.error); dupTotals(); return; }
  dup.groups = r.data.groups;
  if (r.data.cancelled) toast('Búsqueda cancelada: se muestran los duplicados encontrados hasta ahí.', 4000);
  dupRender();
});
$('#dupCancel').addEventListener('click', () => api.filesCancel());
$('#dupAuto').addEventListener('click', dupAutoMark);
$('#dupKeep').addEventListener('change', () => { if (dup.groups && dup.sel.size) dupAutoMark(); });
$('#dupNone').addEventListener('click', () => { dup.sel.clear(); dupRender(); });
$('#dupDelete').addEventListener('click', async () => {
  const sel = [...dup.sel];
  const all = dup.groups.filter((g) => g.every((f) => dup.sel.has(f.path))).length;
  const trash = $('#dupTrash').checked;
  const ok = await confirmModal('Borrar duplicados', `<p>Se ${trash ? 'enviarán a la Papelera' : '<b>borrarán definitivamente</b>'} <b>${plural(sel.length, 'archivo', 'archivos')}</b>.</p>
    ${all ? `<p style="color:var(--danger)">Atención: en ${plural(all, 'grupo', 'grupos')} están marcadas <b>todas</b> las copias, así que no quedará ninguna.</p>` : ''}
    ${trash ? '<p class="muted">Si te equivocas, los recuperas desde la Papelera.</p>' : ''}`, trash ? 'Enviar a la Papelera' : 'Borrar');
  if (!ok) return;
  dup.busy = true; dupTotals();
  $('#dupList').innerHTML = progressHtml('Borrando…');
  const off = progressInto('#dupList');
  setScene('clean');
  const r = await api.filesRemove(sel, trash);
  off(); dup.busy = false; setScene(r.ok ? 'cleaned' : 'idle');
  if (!r.ok) { toast(`Error: ${esc(r.error)}`, 6000); dupRender(); return; }
  toast(`${r.data.ok} archivos ${trash ? 'enviados a la Papelera' : 'borrados'} · ${fmt(r.data.freed)}${r.data.failed.length ? ` · ${r.data.failed.length} no se pudieron` : ''}.`, 6000);
  const gone = new Set(sel.filter((p) => !r.data.failed.some((f) => f.path === p)));
  dup.groups = dup.groups.map((g) => g.filter((f) => !gone.has(f.path))).filter((g) => g.length > 1);
  dup.sel.clear();
  dupRender();
});

// =====================================================================
//  BUSCAR IMÁGENES
// =====================================================================
const IMG_EXTS = [
  { label: 'JPG', exts: ['.jpg', '.jpeg', '.jfif'], on: true }, { label: 'PNG', exts: ['.png'], on: true },
  { label: 'BMP', exts: ['.bmp', '.dib'], on: true }, { label: 'GIF', exts: ['.gif'], on: false },
  { label: 'WEBP', exts: ['.webp'], on: false }, { label: 'TIFF', exts: ['.tif', '.tiff'], on: false },
  { label: 'HEIC', exts: ['.heic', '.heif'], on: false }, { label: 'ICO', exts: ['.ico'], on: false }];
$('#imgExts').innerHTML = IMG_EXTS.map((e, i) => `<label class="keep check"><input type="checkbox" data-ext="${i}" ${e.on ? 'checked' : ''}> ${e.label}</label>`).join('');
const img = { list: null, sel: new Set(), busy: false, observer: null };
function imgTotals() {
  const sel = (img.list || []).filter((f) => img.sel.has(f.path));
  $('#imgTotal').innerHTML = img.list ? `${plural(img.list.length, 'imagen', 'imágenes')}${img.hidden ? ` · ${img.hidden} iconos ocultos` : ''} · marcadas: <b>${sel.length}</b> (${fmt(sel.reduce((a, f) => a + f.size, 0))})` : '—';
  $('#imgDelete').disabled = img.busy || !sel.length;
  $('#imgAll').disabled = $('#imgNone').disabled = img.busy || !(img.list || []).length;
}
function imgRender() {
  const list = $('#imgList');
  if (!img.list.length) { list.innerHTML = '<div class="empty"><h3>Sin imágenes</h3><p>No se encontraron imágenes de esos tipos.</p></div>'; imgTotals(); return; }
  list.innerHTML = `<div class="img-grid">${img.list.map((f, i) => `
    <div class="img-card ${img.sel.has(f.path) ? 'sel' : ''}" data-i="${i}" title="${esc(f.path)}">
      <div class="img-thumb"><span class="img-ph"></span></div>
      <input type="checkbox" class="st-check img-check" ${img.sel.has(f.path) ? 'checked' : ''} aria-label="Marcar">
      <div class="img-name">${esc(f.path.split('\\').pop())}</div>
      <div class="img-info">${fmt(f.size)} · ${fmtDate(f.mtime).slice(0, 10)} · <a data-reveal="${esc(f.path)}">carpeta</a></div>
    </div>`).join('')}</div>`;
  // Miniaturas solo de lo que se ve (Windows las genera rápido, pero son miles)
  if (img.observer) img.observer.disconnect();
  img.observer = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      img.observer.unobserve(en.target);
      const f = img.list[Number(en.target.dataset.i)];
      api.thumb(f.path).then((r) => { if (r.ok && r.data) $('.img-thumb', en.target).innerHTML = `<img src="${esc(r.data)}" alt="">`; });
    }
  }, { root: list, rootMargin: '300px' });
  $$('.img-card', list).forEach((c) => {
    img.observer.observe(c);
    const f = img.list[Number(c.dataset.i)];
    const cb = $('.img-check', c);
    const toggle = (on) => { on ? img.sel.add(f.path) : img.sel.delete(f.path); cb.checked = on; c.classList.toggle('sel', on); imgTotals(); };
    cb.addEventListener('change', () => toggle(cb.checked));
    c.addEventListener('click', (e) => { if (e.target === cb || e.target.closest('a')) return; toggle(!img.sel.has(f.path)); });
    c.addEventListener('dblclick', () => api.openFile(f.path));
  });
  $$('[data-reveal]', list).forEach((a) => a.addEventListener('click', () => api.reveal(a.dataset.reveal)));
  imgTotals();
}
$('#imgScan').addEventListener('click', async () => {
  if (!paths.img) { toast('Elige una unidad o carpeta.', 3000); return; }
  const exts = $$('[data-ext]:checked').flatMap((c) => IMG_EXTS[Number(c.dataset.ext)].exts);
  img.busy = true; img.list = null; img.sel.clear(); imgTotals();
  $('#imgScan').disabled = true; $('#imgCancel').classList.remove('hidden');
  $('#imgList').innerHTML = progressHtml('Buscando imágenes…');
  setScene('scan');
  const r = await api.images({ root: paths.img, exts, excludeSystem: $('#imgSys').checked, skipPrograms: $('#imgProg').checked });
  img.busy = false; setScene('done');
  $('#imgScan').disabled = false; $('#imgCancel').classList.add('hidden');
  if (!r.ok) { $('#imgList').innerHTML = errHtml(r.error); imgTotals(); return; }
  img.list = r.data.images; img.hidden = r.data.hidden;
  if (r.data.limited) toast(`Se muestran las primeras ${r.data.images.length.toLocaleString('es')} imágenes. Elige una carpeta más concreta para ver el resto.`, 6000);
  imgRender();
});
$('#imgCancel').addEventListener('click', () => api.filesCancel());
$('#imgAll').addEventListener('click', () => { img.list.forEach((f) => img.sel.add(f.path)); imgRender(); });
$('#imgNone').addEventListener('click', () => { img.sel.clear(); imgRender(); });
$('#imgDelete').addEventListener('click', async () => {
  const sel = [...img.sel];
  if (!(await confirmModal('Enviar a la Papelera', `<p>Se enviarán <b>${plural(sel.length, 'imagen', 'imágenes')}</b> a la Papelera de reciclaje.</p><p class="muted">Si te equivocas, las recuperas desde la Papelera.</p>`, 'Enviar a la Papelera'))) return;
  img.busy = true; imgTotals();
  $('#imgList').innerHTML = progressHtml('Enviando a la Papelera…');
  const off = progressInto('#imgList');
  const r = await api.filesRemove(sel, true);
  off(); img.busy = false;
  if (!r.ok) { toast(`Error: ${esc(r.error)}`, 6000); imgRender(); return; }
  toast(`${r.data.ok} imágenes en la Papelera · ${fmt(r.data.freed)}${r.data.failed.length ? ` · ${r.data.failed.length} no se pudieron` : ''}.`, 6000);
  const gone = new Set(sel.filter((p) => !r.data.failed.some((f) => f.path === p)));
  img.list = img.list.filter((f) => !gone.has(f.path)); img.sel.clear();
  imgRender();
});

// =====================================================================
//  COPIAR Y RESPALDAR
// =====================================================================
const cp = { plan: null, planKey: '', running: false };
const cpOpts = () => ({ src: paths.cpSrc, dst: paths.cpDst, mirror: $('input[name=cpMode]:checked').value === 'mirror',
  parallel: $('#cpParallel').checked, excludeSystem: $('#cpSys').checked, excludeAppData: $('#cpAppData').checked, excludeDev: $('#cpDev').checked });
const cpKey = () => JSON.stringify(cpOpts());
function cpUpdate() {
  const ready = paths.cpSrc && paths.cpDst;
  $('#cpAnalyze').disabled = $('#cpGo').disabled = cp.running || !ready;
  $('#cpStop').classList.toggle('hidden', !cp.running);
  if (paths.cpSrc && paths.cpDst) {
    const o = cpOpts();
    $('#cpTarget').innerHTML = `Lo que hay dentro de <code>${esc(o.src)}</code> se copia en <code>${esc(o.dst)}</code>${o.mirror ? ' — <span class="warn-text">en modo espejo, lo que sobre en el destino se borra</span>' : ''}.`;
  } else $('#cpTarget').textContent = '';
  if (!cp.running && cp.planKey && cp.planKey !== cpKey()) { cp.plan = null; cp.planKey = ''; $('#cpResult').innerHTML = ''; $('#cpInfo').textContent = 'Cambiaste las opciones: vuelve a analizar.'; }
  else if (!cp.running && !cp.plan) $('#cpInfo').textContent = ready ? 'Pulsa Analizar para ver qué se copiará, o Copiar ahora.' : 'Elige el origen y el destino.';
}
pathChanged.cpSrc = pathChanged.cpDst = cpUpdate;
$$('input[name=cpMode], #cpParallel, #cpSys, #cpAppData, #cpDev').forEach((i) => i.addEventListener('change', cpUpdate));

function cpPlanHtml(a) {
  const files = (list, extra) => list.length ? `<div class="files">${list.map((f) => `<div class="file"><span class="grow"><code>${esc(f.path)}</code></span><span>${fmt(f.size)}</span></div>`).join('')}${(extra ? a.extra : a.copy) > list.length ? `<div class="file">… y ${((extra ? a.extra : a.copy) - list.length).toLocaleString('es')} más</div>` : ''}</div>` : '';
  return `<div class="row pad"><div class="name">Análisis</div>
    <div class="desc">${a.copy ? `Se copiarán <b>${plural(a.copy, 'archivo', 'archivos')}</b> (${fmt(a.bytes)}).` : 'El destino ya está al día: no hay nada nuevo para copiar.'}
    ${a.extra ? ` En el destino se <b>borrarán ${plural(a.extra, 'archivo', 'archivos')}</b> (${fmt(a.extraBytes)}) que ya no están en el origen.` : ''}${a.errors ? ` ${a.errors} carpetas no se pudieron leer.` : ''}</div>
    ${a.copy ? `<details><summary class="link">Ver archivos a copiar</summary>${files(a.sample)}</details>` : ''}
    ${a.extra ? `<details><summary class="link">Ver archivos que se borrarán del destino</summary>${files(a.extraSample, true)}</details>` : ''}</div>`;
}
async function cpAnalyze() {
  cp.running = true; cpUpdate();
  $('#cpResult').innerHTML = progressHtml('Comparando origen y destino…');
  const r = await api.copyAnalyze(cpOpts());
  cp.running = false;
  if (!r.ok) { $('#cpResult').innerHTML = errHtml(r.error); cpUpdate(); return null; }
  if (r.data.cancelled) { $('#cpResult').innerHTML = ''; cpUpdate(); return null; }
  cp.plan = r.data; cp.planKey = cpKey();
  $('#cpResult').innerHTML = cpPlanHtml(r.data);
  $('#cpInfo').innerHTML = `Listo para copiar: <b>${fmt(r.data.bytes)}</b>`;
  cpUpdate();
  return r.data;
}
$('#cpAnalyze').addEventListener('click', cpAnalyze);
api.onCopy((p) => {
  const pct = p.total ? Math.min(100, Math.round(100 * p.done / p.total)) : 0;
  $('#cpBarFill').style.width = `${pct}%`;
  $('#cpProgPct').textContent = `${pct}%`;
  const speed = p.secs > 2 ? p.done / p.secs : 0;
  const left = speed && p.total > p.done ? Math.round((p.total - p.done) / speed / 60) : null;
  $('#cpProgLabel').textContent = `Copiando… ${fmt(p.done)} de ${fmt(p.total)}`;
  $('#cpProgSub').textContent = `${plural(p.files, 'archivo copiado', 'archivos copiados')}${p.deleted ? ` · ${p.deleted} borrados del destino` : ''}${speed ? ` · ${fmt(speed)}/s` : ''}${left != null ? ` · faltan unos ${left} min` : ''}${p.current ? ` · ${p.current.split('\\').pop()}` : ''}`;
});
$('#cpGo').addEventListener('click', async () => {
  const plan = cp.plan && cp.planKey === cpKey() ? cp.plan : await cpAnalyze();
  if (!plan) return;
  if (!plan.copy && !plan.extra) { toast('No hay nada nuevo para copiar.', 4000); return; }
  const o = cpOpts();
  const ok = await confirmModal('Copiar ahora', `<p>Se copiarán <b>${plural(plan.copy, 'archivo', 'archivos')}</b> (${fmt(plan.bytes)}) a <code>${esc(o.dst)}</code>.</p>
    ${plan.extra ? `<p style="color:var(--danger)">Modo espejo: se <b>borrarán ${plural(plan.extra, 'archivo', 'archivos')}</b> del destino que ya no están en el origen.</p>` : ''}
    <p class="muted">Puedes seguir usando el PC mientras tanto.</p>`, 'Copiar');
  if (!ok) return;
  cp.running = true; cpUpdate();
  $('#cpProg').className = 'row pad sb-progress'; $('#cpBarFill').style.width = '0%'; $('#cpProgPct').textContent = '';
  $('#cpProgLabel').textContent = 'Empezando…'; $('#cpProgSub').textContent = '';
  setScene('clean');
  const r = await api.copyRun(o, plan.bytes);
  cp.running = false; cp.plan = null; cp.planKey = '';
  const prog = $('#cpProg');
  if (!r.ok) { prog.classList.add('err'); $('#cpProgLabel').textContent = `Error: ${r.error}`; setScene('idle'); cpUpdate(); return; }
  const d = r.data;
  setScene(d.ok && !d.cancelled ? 'cleaned' : 'idle');
  prog.classList.add(d.ok && !d.cancelled ? 'ok' : 'err');
  $('#cpBarFill').style.width = d.cancelled ? $('#cpBarFill').style.width : '100%';
  $('#cpProgPct').textContent = d.cancelled ? 'Detenida' : d.ok ? '100%' : 'Con errores';
  $('#cpProgLabel').textContent = d.cancelled ? 'Copia detenida. Lo ya copiado queda en el destino; la próxima vez sigue desde ahí.'
    : `${d.ok ? 'Copia terminada' : 'Copia terminada con errores'}: ${plural(d.files, 'archivo', 'archivos')}, ${fmt(d.bytes)} en ${d.secs < 60 ? `${Math.max(1, Math.round(d.secs))} s` : `${Math.round(d.secs / 60)} min`}.`;
  $('#cpProgSub').innerHTML = `${d.deleted ? `${d.deleted} archivos borrados del destino. ` : ''}${d.errors.length ? `Algunos archivos no se pudieron copiar (en uso o sin permiso). ` : ''}<a class="link" id="cpLog">Ver el registro</a>`;
  $('#cpLog').onclick = () => api.openPath(d.logFile);
  $('#cpResult').innerHTML = '';
  $('#cpInfo').textContent = 'Elige otra copia o vuelve a copiar para actualizar el destino.';
  cpUpdate();
});
$('#cpStop').addEventListener('click', () => api.copyStop());

// =====================================================================
//  PUNTOS DE RESTAURACIÓN Y COPIAS DE WINDOWS
// =====================================================================
const sn = { tab: 'shadows', data: null, drive: null, sel: new Set(), wbk: null, wbkSel: new Set(), busy: false, watch: null };
const fmtMax = (b) => (!b || b <= 0 || b >= 2 ** 62 ? 'Sin límite' : fmt(b));

function snSetTab(t) {
  sn.tab = t;
  $('#snTools').classList.toggle('hidden', t !== 'shadows');
  $('#wbkTools').classList.toggle('hidden', t !== 'wbk');
  $('#snHint').textContent = t === 'shadows'
    ? 'Puntos de restauración y "Versiones anteriores" de Windows. Ocupan espacio oculto en cada disco.'
    : 'Copias hechas con "Copias de seguridad y restauración (Windows 7)" e imágenes del sistema. Con conservar las más recientes alcanza.';
  snLoad();
}
function snTotals() {
  const del = $('#snDelete');
  if (sn.tab === 'shadows') {
    $('#snTotal').innerHTML = sn.data ? `${plural(sn.data.shadows.length, 'instantánea', 'instantáneas')} · ocupan ${fmt(sn.data.storage.reduce((a, s) => a + s.used, 0))} · marcadas: <b>${sn.sel.size}</b>` : '—';
    del.disabled = sn.busy || !sn.sel.size;
  } else {
    const sel = (sn.wbk || []).filter((b) => sn.wbkSel.has(b.path));
    $('#snTotal').innerHTML = sn.wbk ? `${plural(sn.wbk.length, 'copia', 'copias')} · ${fmt(sn.wbk.reduce((a, b) => a + b.size, 0))} en total · marcadas: <b>${sel.length}</b> (${fmt(sel.reduce((a, b) => a + b.size, 0))})` : '—';
    del.disabled = sn.busy || !sel.length;
  }
  ['#snKeepGo', '#snMaxGo', '#snRefresh', '#wbkKeepGo', '#wbkNow', '#wbkRefresh'].forEach((s) => { $(s).disabled = sn.busy; });
}
function snRenderShadows() {
  const list = $('#snList'), d = sn.data;
  const drives = [...new Set([...d.storage.map((s) => s.drive), ...d.shadows.map((s) => s.drive)])].sort();
  if (!drives.length) { list.innerHTML = '<div class="empty"><h3>Sin instantáneas</h3><p>Ningún disco tiene puntos de restauración ni versiones anteriores.</p></div>'; snTotals(); return; }
  if (!sn.drive || !drives.includes(sn.drive)) sn.drive = [...drives].sort((a, b) => (d.storage.find((s) => s.drive === b)?.used || 0) - (d.storage.find((s) => s.drive === a)?.used || 0))[0];
  const mine = d.shadows.filter((s) => s.drive === sn.drive).sort((a, b) => b.date.localeCompare(a.date));
  list.innerHTML = `<div class="tb">
    <div class="tb-tr tb-th sn-cols"><span>Unidad</span><span class="r">Instantáneas</span><span class="r">Ocupan</span><span class="r">Reservado</span><span class="r">Límite</span><span>Más antigua</span><span>Más reciente</span></div>
    ${drives.map((dr) => {
      const st = d.storage.find((s) => s.drive === dr); const sh = d.shadows.filter((s) => s.drive === dr).sort((a, b) => a.date.localeCompare(b.date));
      return `<div class="tb-tr sn-cols tb-pick ${dr === sn.drive ? 'sel' : ''}" data-drive="${esc(dr)}"><span class="tb-name">${esc(dr.length === 1 ? dr + ':' : dr)}</span><span class="r">${sh.length}</span>
        <span class="r">${st ? fmt(st.used) : '—'}</span><span class="r tb-dim">${st ? fmt(st.allocated) : '—'}</span><span class="r tb-dim">${st ? fmtMax(st.max) : '—'}</span>
        <span class="tb-dim">${sh.length ? fmtDate(sh[0].date) : ''}</span><span class="tb-dim">${sh.length ? fmtDate(sh[sh.length - 1].date) : ''}</span></div>`;
    }).join('')}</div>
    <div class="section-title">Instantáneas de ${esc(sn.drive.length === 1 ? sn.drive + ':' : sn.drive)} (${mine.length})</div>
    ${mine.length ? `<div class="tb">${mine.map((s) => `<label class="tb-tr shadow-cols"><input type="checkbox" class="st-check" data-shadow="${esc(s.id)}" ${sn.sel.has(s.id) ? 'checked' : ''}>
      <span class="tb-name">${fmtDate(s.date)}</span><span class="tb-dim">${s.restore ? 'Punto de restauración / versiones anteriores' : 'Instantánea de copia de seguridad'}</span></label>`).join('')}</div>` : '<div class="empty">Esta unidad no tiene instantáneas.</div>'}`;
  $$('[data-drive]', list).forEach((r) => r.addEventListener('click', () => { sn.drive = r.dataset.drive; sn.sel.clear(); snRenderShadows(); }));
  $$('[data-shadow]', list).forEach((c) => c.addEventListener('change', () => { c.checked ? sn.sel.add(c.dataset.shadow) : sn.sel.delete(c.dataset.shadow); snTotals(); }));
  snTotals();
}
function snRenderWbk() {
  const list = $('#snList');
  if (!sn.wbk.length) { list.innerHTML = '<div class="empty"><h3>Sin copias</h3><p>No se encontraron copias de seguridad de Windows en tus discos.</p></div>'; snTotals(); return; }
  list.innerHTML = `<p class="dv-head">Marcada como <b>última</b>: la copia más nueva de cada tipo, equipo y disco. Los botones automáticos nunca la borran.</p><div class="tb">
    <div class="tb-tr tb-th wbk-cols"><span></span><span>Fecha</span><span>Tipo</span><span>Equipo</span><span>Disco</span><span class="r">Tamaño</span><span></span></div>
    ${sn.wbk.map((b) => `<label class="tb-tr wbk-cols" title="${esc(b.path)}"><input type="checkbox" class="st-check" data-wbk="${esc(b.path)}" ${sn.wbkSel.has(b.path) ? 'checked' : ''}>
      <span class="tb-name">${fmtDate(b.date)} ${b.newest ? '<span class="badge alta" title="La más nueva de este tipo, equipo y disco">última</span>' : ''}</span><span class="tb-dim">${esc(b.kind)}</span>
      <span class="tb-dim">${esc(b.owner)}</span><span class="tb-dim">${esc(b.drive)}</span><span class="r">${fmt(b.size)}</span>
      <button class="dv-link" data-reveal="${esc(b.path)}">Abrir</button></label>`).join('')}</div>`;
  $$('[data-wbk]', list).forEach((c) => c.addEventListener('change', () => { c.checked ? sn.wbkSel.add(c.dataset.wbk) : sn.wbkSel.delete(c.dataset.wbk); snTotals(); }));
  // Las carpetas de copias de Windows solo las abre el sistema ("Acceso denegado"):
  // se abre el disco con la carpeta raiz de la copia seleccionada, que si se puede ver.
  $$('[data-reveal]', list).forEach((b) => b.addEventListener('click', (e) => {
    e.preventDefault();
    const p = b.dataset.reveal, m = p.match(/^(.*?\\WindowsImageBackup)(\\|$)/i);
    if (m) api.reveal(m[1]);
    else { const raiz = p.split('\\').slice(0, 2).join('\\'); api.reveal(raiz && raiz !== p ? raiz : p); }
  }));
  snTotals();
}
async function snLoad(force) {
  if (sn.tab === 'shadows') {
    if (sn.data && !force) return snRenderShadows();
    sn.busy = true; snTotals();
    $('#snList').innerHTML = progressHtml('Leyendo instantáneas…');
    const r = await api.snapList();
    sn.busy = false;
    if (!r.ok) {
      const noAdmin = /inicializaci|denegado|denied|0x8004100/i.test(r.error);
      $('#snList').innerHTML = errHtml(noAdmin ? 'Para ver los puntos de restauración hay que abrir Dico PC Suite como administrador.' : r.error);
      snTotals(); return;
    }
    sn.data = r.data; sn.sel.clear();
    if (sn.tab === 'shadows') snRenderShadows();
  } else {
    if (sn.wbk && !force) return snRenderWbk();
    sn.busy = true; snTotals();
    $('#snList').innerHTML = progressHtml('Buscando copias de Windows en tus discos…');
    const off = progressInto('#snList');
    const r = await api.wbkList();
    off(); sn.busy = false;
    if (!r.ok) { $('#snList').innerHTML = errHtml(r.error); snTotals(); return; }
    sn.wbk = r.data; sn.wbkSel.clear();
    if (sn.tab === 'wbk') snRenderWbk();
  }
}
async function snDeleteShadows(ids, what) {
  if (!ids.length) { toast('No hay instantáneas para borrar.', 3000); return; }
  const ok = await confirmModal('Borrar instantáneas', `<p>Se borrarán <b>${plural(ids.length, 'instantánea', 'instantáneas')}</b> ${what}.</p><p class="muted">Ya no podrás volver Windows a esas fechas ni recuperar archivos de esas versiones anteriores.</p>`, 'Borrar');
  if (!ok) return;
  sn.busy = true; snTotals();
  $('#snList').innerHTML = progressHtml('Borrando instantáneas…');
  const off = progressInto('#snList');
  setScene('clean');
  const r = await api.snapDelete(ids);
  off(); sn.busy = false; setScene(r.ok ? 'cleaned' : 'idle');
  toast(r.ok ? `Borradas ${r.data.ok} de ${ids.length}.${r.data.failed.length ? ` ${r.data.failed.length} no se pudieron.` : ''}` : `Error: ${esc(r.error)}`, 6000);
  await snLoad(true);
}
async function snDeleteWbk(paths, extra = '') {
  const items = sn.wbk.filter((b) => paths.includes(b.path));
  if (!items.length) { toast('No hay copias para borrar.', 3000); return; }
  const size = items.reduce((a, b) => a + b.size, 0);
  const newest = items.some((b) => b.newest);
  const ok = await confirmModal('Borrar copias de Windows', `<p>Se borrarán <b>definitivamente</b> ${plural(items.length, 'copia', 'copias')} y se liberarán <b>${fmt(size)}</b>${extra}:</p>
    ${listHtml(items.map((b) => `${fmtDate(b.date)} · ${b.kind} · ${b.owner} (${fmt(b.size)})`))}
    ${newest ? '<p style="color:var(--danger)">Atención: incluye la copia <b>más reciente</b> de un equipo.</p>' : ''}<p class="muted">Ya no podrás restaurar desde esas fechas.</p>`, 'Borrar');
  if (!ok) return;
  sn.busy = true; snTotals();
  $('#snList').innerHTML = progressHtml('Borrando copias…');
  const off = progressInto('#snList');
  setScene('clean');
  const r = await api.wbkDelete(items.map((b) => b.path));
  off(); sn.busy = false; setScene(r.ok ? 'cleaned' : 'idle');
  toast(r.ok ? `Borradas ${r.data.ok} copias · ${fmt(r.data.freed)} liberados.${r.data.failed.length ? ` ${r.data.failed.length} no se pudieron.` : ''}` : `Error: ${esc(r.error)}`, 7000);
  await snLoad(true);
}
segTabs('data-sntab', snSetTab);
$('#snRefresh').addEventListener('click', () => snLoad(true));
$('#wbkRefresh').addEventListener('click', () => snLoad(true));
$('#snDelete').addEventListener('click', () => (sn.tab === 'shadows' ? snDeleteShadows([...sn.sel], 'marcadas') : snDeleteWbk([...sn.wbkSel])));
$('#snKeepGo').addEventListener('click', () => {
  const keep = Number($('#snKeep').value);
  if (!(keep >= 0)) { toast('Escribe cuántas quieres conservar (0 o más).', 3000); return; }
  const mine = sn.data.shadows.filter((s) => s.drive === sn.drive).sort((a, b) => b.date.localeCompare(a.date));
  if (mine.length <= keep) { toast(`${sn.drive}: tiene ${mine.length} instantáneas, no hay nada que borrar si conservas ${keep}.`, 4000); return; }
  snDeleteShadows(mine.slice(keep).map((s) => s.id), `de ${sn.drive.length === 1 ? sn.drive + ':' : sn.drive} (se conservan las ${keep} más recientes)`);
});
$('#snMaxGo').addEventListener('click', async () => {
  const gb = Number($('#snMax').value);
  if (!(gb >= 1)) { toast('Escribe un límite en GB (1 o más).', 3000); return; }
  const d = sn.drive.length === 1 ? sn.drive + ':' : sn.drive;
  if (!(await confirmModal('Limitar espacio', `<p>Limitar las instantáneas de <b>${esc(d)}</b> a <b>${gb} GB</b>.</p><p class="muted">Si hoy ocupan más, Windows borra solo las más viejas hasta entrar en el límite.</p>`, 'Limitar'))) return;
  const r = await api.snapResize(sn.drive, gb);
  toast(r.ok ? `Listo: el límite de ${esc(d)} ahora es ${gb} GB.` : esc(r.error), 6000);
  snLoad(true);
});
$('#wbkKeepGo').addEventListener('click', () => {
  const keep = Number($('#wbkKeep').value);
  if (!(keep >= 1)) { toast('Escribe cuántas conservar (mínimo 1: la más reciente nunca se borra).', 4000); return; }
  const groups = new Map();
  for (const b of sn.wbk) { const k = `${b.kind}|${b.owner}|${b.drive}`; (groups.get(k) || groups.set(k, []).get(k)).push(b); }
  const del = [...groups.values()].flatMap((g) => g.sort((a, b) => b.date.localeCompare(a.date)).slice(keep)).map((b) => b.path);
  if (!del.length) { toast(`No hay nada que borrar si conservas ${keep} de cada equipo.`, 4000); return; }
  sn.wbkSel = new Set(del); snRenderWbk();
  snDeleteWbk(del, ` (se conservan las ${keep} más recientes de cada equipo)`);
});
$('#wbkWin').addEventListener('click', () => api.wbkOpen(false));
$('#wbkNow').addEventListener('click', async () => {
  const run = await api.wbkRunning();
  if (run.ok && run.data) { toast('Windows ya está haciendo una copia de seguridad.', 4000); return; }
  if (!(await confirmModal('Hacer una copia ahora', '<p>Se hará una copia de seguridad de Windows con la configuración que ya tienes en "Copias de seguridad y restauración".</p><p class="muted">Puede tardar bastante (la primera es la más larga). Puedes seguir usando el PC.</p>', 'Empezar'))) return;
  const r = await api.wbkRun();
  if (!r.ok) { toast(`Error: ${esc(r.error)}`, 6000); return; }
  if (!r.data.configured) {
    if (await confirmModal('Sin configurar', '<p>Las copias de seguridad de Windows no están configuradas en este equipo.</p><p>¿Abrir la configuración de Windows para elegir el disco y qué copiar?</p>', 'Abrir configuración')) api.wbkOpen(true);
    return;
  }
  toast('Windows empezó la copia de seguridad. Te aviso cuando termine; el avance detallado está en "Ver en Windows".', 7000);
  // Vigilar el motor de copias (sdengin2) hasta que deje de estar activo un rato
  clearInterval(sn.watch);
  let seen = false, idle = 0; const t0 = Date.now();
  sn.watch = setInterval(async () => {
    const st = await api.wbkRunning();
    if (st.ok && st.data) { seen = true; idle = 0; $('#snHint').textContent = `Windows está haciendo la copia de seguridad… (${Math.floor((Date.now() - t0) / 60000)} min)`; return; }
    if (!seen && Date.now() - t0 < 10 * 60000) return;
    if (++idle < 6) return;
    clearInterval(sn.watch);
    toast(seen ? 'La copia de seguridad de Windows terminó.' : 'No pude confirmar que Windows empezara la copia. Revisa "Ver en Windows".', 8000);
    if (sn.tab === 'wbk') snLoad(true); else sn.wbk = null;
  }, 10000);
});
onView('snapshots', () => snLoad());

// ---------- Al abrir cada herramienta ----------
['dupes', 'images', 'copy'].forEach((v) => onView(v, () => { if (!loaded.has('drives')) { loaded.add('drives'); fillDrives(); } }));
