// Buscador en discos: elegí las unidades, armá el índice una vez y buscá al instante mientras escribís.
const api = window.api;
const { toast, esc, fmt, confirmModal } = window.ui;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const fmtDate = (v) => (v ? new Date(v).toLocaleString('es', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
const DAY = 24 * 3600 * 1000;
const ageMs = (iso) => (iso ? Date.now() - new Date(iso).getTime() : Infinity);
function hace(iso) {
  const m = Math.floor(ageMs(iso) / 60000);
  if (m < 1) return 'recién';
  if (m < 60) return `hace ${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `hace ${h} h`;
  const d = Math.floor(h / 24);
  return d === 1 ? 'hace 1 día' : `hace ${d} días`;
}
let auto = true;
try { auto = localStorage.getItem('finderAuto') !== '0'; } catch { /* por defecto sí */ }
const KIND = { interno: 'Interno', usb: 'USB', red: 'Red', cd: 'CD/DVD' };

const sel = new Set();
let disks = [], idx = {}, building = false, bgMode = false, timer = null, seq = 0;
try { (JSON.parse(localStorage.getItem('finderDrives') || '[]')).forEach((d) => sel.add(d)); } catch { /* sin guardar */ }

function saveSel() { try { localStorage.setItem('finderDrives', JSON.stringify([...sel])); } catch { /* nada */ } }

async function loadDrives() {
  const [r, s] = await Promise.all([api.disksList(), api.finderStatus()]);
  disks = r.ok ? r.data.filter((d) => d.kind !== 'cd') : [];
  idx = s.ok ? s.data : {};
  if (!sel.size) disks.filter((d) => idx[d.letter[0]]).forEach((d) => sel.add(d.letter[0]));
  renderDrives();
}

function renderDrives() {
  $('#fdDrives').innerHTML = disks.map((d) => {
    const L = d.letter[0], i = idx[L];
    return `<label class="fd-drive ${sel.has(L) ? 'on' : ''}">
      <input type="checkbox" data-l="${L}" ${sel.has(L) ? 'checked' : ''}>
      <b>${esc(d.letter)}</b> <span>${esc(d.label || (d.system ? 'Windows' : 'Disco'))}</span>
      <span class="disk-tag ${d.kind}">${esc(KIND[d.kind] || '')}</span>
      <small class="${i && ageMs(i.builtAt) > 7 * DAY ? 'old' : i && ageMs(i.builtAt) > DAY ? 'stale' : ''}" title="${i ? 'Indexado el ' + fmtDate(i.builtAt) : ''}">${i ? `${i.count.toLocaleString('es')} elementos · indexado ${hace(i.builtAt)}` : 'Sin indexar'}</small>
    </label>`;
  }).join('') || '<span class="muted">No se encontraron discos.</span>';
  $$('#fdDrives input').forEach((cb) => cb.addEventListener('change', () => {
    cb.checked ? sel.add(cb.dataset.l) : sel.delete(cb.dataset.l);
    saveSel(); renderDrives(); doSearch();
  }));
  const falta = [...sel].filter((L) => !idx[L]);
  $('#fdIndex').textContent = falta.length ? `Indexar ${falta.map((L) => L + ':').join(' ')}` : 'Actualizar índice';
  $('#fdIndex').disabled = building || !sel.size;
  $('#fdHint').textContent = !sel.size ? 'Marcá al menos un disco.'
    : falta.length ? 'Primero indexá los discos marcados (se hace una sola vez; después la búsqueda es instantánea).' : '';
}

async function buildIndex(drives, bg = false) {
  const list = Array.isArray(drives) ? drives : [...sel];
  if (!list.length || building) return;
  building = true; bgMode = bg; renderDrives();
  $('#fdCancel').classList.remove('hidden');
  $('#fdStatus').textContent = bg ? 'Actualizando el índice solo, en segundo plano… (podés seguir buscando)' : 'Indexando…';
  const fb = $('#fdBar'); fb.classList.remove('hidden', 'con-pct'); $('[data-ppct]', fb).textContent = ''; fb.title = '';
  const r = await api.finderIndex(list);
  bgMode = false;
  building = false;
  $('#fdBar').classList.add('hidden');
  $('#fdCancel').classList.add('hidden');
  if (!r.ok) { $('#fdStatus').textContent = r.error === 'Cancelado' ? 'Indexado cancelado.' : 'Error: ' + r.error; await loadDrives(); return; }
  const tot = r.data.reduce((s, x) => s + x.count, 0);
  $('#fdStatus').textContent = `${bg ? 'Índice actualizado solo' : 'Listo'}: ${tot.toLocaleString('es')} archivos y carpetas indexados.`;
  if (!bg) toast('Índice listo. Ya podés buscar.', 3000);
  await loadDrives();
  doSearch();
}

api.onFinder((p) => {
  if (!building) return;
  // Texto fijo + barra 3D con la cantidad adentro; la ruta actual va al globito de la barra
  $('#fdStatus').innerHTML = `${bgMode ? 'Actualizando solo (podés seguir buscando)' : 'Indexando'} <b>${esc(p.drive)}:</b>…`;
  const fb = $('#fdBar'); fb.classList.remove('hidden');
  $('[data-ppct]', fb).textContent = `${p.items.toLocaleString('es')} elementos`;
  fb.title = p.current || '';
});

function icon(r) {
  if (r.isDir) return '📁';
  const n = r.path.toLowerCase();
  if (/\.(jpe?g|png|gif|bmp|webp|heic|svg)$/.test(n)) return '🖼️';
  if (/\.(mp4|mkv|avi|mov|wmv|webm|mpe?g)$/.test(n)) return '🎬';
  if (/\.(mp3|wav|flac|aac|ogg|m4a|wma)$/.test(n)) return '🎵';
  if (/\.(pdf|docx?|xlsx?|pptx?|txt|rtf|csv)$/.test(n)) return '📄';
  if (/\.(exe|msi|bat|cmd|lnk|apk)$/.test(n)) return '⚙️';
  if (/\.(zip|rar|7z|iso|gz)$/.test(n)) return '🗜️';
  return '📎';
}

const isImg = (r) => !r.isDir && !r.missing && /\.(jpe?g|png|gif|bmp|webp|heic)$/i.test(r.path);

function hl(text, tokens) {
  let out = esc(text);
  for (const t of tokens) {
    if (!t) continue;
    const re = new RegExp(esc(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    out = out.replace(re, (m) => `<mark>${m}</mark>`);
  }
  return out;
}

async function doSearch() {
  const q = $('#fdQuery').value.trim();
  const list = $('#fdList');
  const ready = [...sel].filter((L) => idx[L]);
  const filtro = $('#fdExt').value.trim() || $('#fdType').value !== 'all';
  if (!q && !filtro) { list.innerHTML = `<div class="empty">${ready.length ? 'Escribí parte del nombre. Podés poner varias palabras (<b>raul mp4</b>) o una extensión con punto (<b>.pdf</b>, <b>factura .pdf</b>, <b>*.exe</b>).' : 'Marcá un disco y tocá <b>Indexar</b>.'}</div>`; $('#fdCount').textContent = ''; return; }
  if (!ready.length) { list.innerHTML = '<div class="empty">Primero indexá los discos marcados.</div>'; return; }
  const my = ++seq;
  const ext = $('#fdExt').value.trim();
  const type = ext ? 'ext:' + ext : $('#fdType').value;
  const r = await api.finderSearch(q, ready, { type });
  if (my !== seq) return;               // llegó una búsqueda más nueva
  if (!r.ok) { list.innerHTML = `<div class="empty">Error: ${esc(r.error)}</div>`; return; }
  const { results, total, capped, ms } = r.data;
  const tokens = q.toLowerCase().split(/\s+/);
  $('#fdCount').textContent = total ? `${capped ? 'Más de ' : ''}${total.toLocaleString('es')} resultado${total === 1 ? '' : 's'} · ${ms} ms${total > results.length ? ` · se muestran los ${results.length} mejores` : ''}` : '';
  list.innerHTML = results.length ? results.map((x, i) => {
    const cut = x.path.lastIndexOf('\\');
    const name = x.path.slice(cut + 1), dir = x.path.slice(0, cut) || x.path;
    return `<div class="fd-row ${x.missing ? 'gone' : ''}" data-i="${i}" title="${esc(x.path)}">
      <span class="fd-ico${isImg(x) ? ' fd-thumb' : ''}">${icon(x)}</span>
      <div class="fd-main"><div class="fd-name">${hl(name, tokens)}</div><div class="fd-dir">${hl(dir, tokens)}</div></div>
      <span class="fd-meta">${x.missing ? 'Ya no existe' : `${x.isDir ? '' : fmt(x.size || 0)}<br>${fmtDate(x.mtime)}`}</span>
      <span class="fd-act"><button class="ghost sm" data-open>Abrir</button><button class="ghost sm" data-show>Mostrar</button><button class="ghost sm fd-del" data-del title="Enviar a la Papelera">Borrar</button></span>
    </div>`;
  }).join('') : '<div class="empty">No se encontró nada con ese nombre.</div>';
  // Miniaturas de las imágenes, a medida que aparecen en pantalla
  const io = new IntersectionObserver((ents) => ents.forEach((en) => {
    if (!en.isIntersecting) return;
    io.unobserve(en.target);
    const x = results[en.target.closest('.fd-row').dataset.i];
    api.thumb(x.path).then((t) => { if (t.ok && t.data) en.target.innerHTML = `<img src="${esc(t.data)}" alt="">`; });
  }), { root: list });
  $$('.fd-thumb', list).forEach((el) => io.observe(el));
  $$('.fd-row', list).forEach((row) => {
    const x = results[row.dataset.i];
    $('[data-open]', row).onclick = () => api.openPath(x.path);
    $('[data-show]', row).onclick = () => api.reveal(x.path);
    row.ondblclick = () => api.openPath(x.path);
    $('[data-del]', row).onclick = async (e) => {
      e.stopPropagation();
      if (x.missing || row.classList.contains('gone')) return;
      const nm = x.path.slice(x.path.lastIndexOf('\\') + 1);
      const ok = await confirmModal(x.isDir ? 'Borrar carpeta' : 'Borrar archivo',
        `<p>Se va a enviar a la <b>Papelera</b>${x.isDir ? ' la carpeta <b>con todo lo que tiene adentro</b>' : ''}:</p><p><b>${esc(nm)}</b><br><span class="muted">${esc(x.path)}</span></p><p class="muted">Si te equivocás, lo recuperás desde la Papelera.</p>`,
        'Enviar a la Papelera');
      if (!ok) return;
      const r = await api.finderTrash(x.path);
      if (!r.ok) { toast('No se pudo borrar: ' + esc(r.error), 6000); return; }
      x.missing = true;
      row.classList.add('gone');
      $('.fd-meta', row).textContent = 'En la Papelera';
      $$('button', row).forEach((b) => { b.disabled = true; });
      toast(`${esc(nm)} enviado a la Papelera${r.data.size ? ' · ' + fmt(r.data.size) : ''}.`, 4000);
    };
  });
}

$('#fdQuery').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(doSearch, 120); });
$('#fdQuery').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.target.value = ''; doSearch(); } });
$('#fdType').addEventListener('change', () => { $('#fdExt').value = ''; doSearch(); });
$('#fdExt').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(doSearch, 200); });
$('#fdIndex').addEventListener('click', buildIndex);
$('#fdCancel').addEventListener('click', () => api.finderCancel());
$('#fdReload').addEventListener('click', loadDrives);

// Actualización automática: si un disco marcado tiene el índice con más de 1 día, se rehace solo en segundo plano.
// Mientras tanto se sigue buscando con el índice anterior.
function autoUpdate() {
  if (!auto || building) return;
  const presentes = new Set(disks.map((d) => d.letter[0]));
  const viejos = [...sel].filter((L) => idx[L] && presentes.has(L) && ageMs(idx[L].builtAt) > DAY);
  if (viejos.length) buildIndex(viejos, true);
}
$('#fdAuto').checked = auto;
$('#fdAuto').addEventListener('change', (e) => {
  auto = e.target.checked;
  try { localStorage.setItem('finderAuto', auto ? '1' : '0'); } catch { /* nada */ }
  if (auto) autoUpdate();
});
window.addEventListener('view-shown', (e) => {
  if (e.detail !== 'finder') return;
  loadDrives().then(() => { $('#fdQuery').focus(); doSearch(); autoUpdate(); });
});
// Si la app queda abierta en el Buscador, revisa cada 30 minutos y refresca el "hace X"
setInterval(() => {
  if (document.body.dataset.view !== 'finder') return;
  if (!building) renderDrives();
  autoUpdate();
}, 30 * 60 * 1000);
// Atajo: Ctrl+F abre el buscador desde cualquier pantalla
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key.toLowerCase() === 'f') { e.preventDefault(); $('.nav[data-view="finder"]').click(); }
});
