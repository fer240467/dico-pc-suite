'use strict';
// Diagnóstico y optimización: analiza hardware, estabilidad y software, y arma recomendaciones con casilla.
// Lo que solo se puede cambiar en la BIOS (velocidad de la RAM, gráfica integrada) se explica, no se toca.
const fs = require('fs');
const path = require('path');
const { P, walk, powershell } = require('./fsutil');

const PS_DIR = path.join(__dirname, '..', 'ps').replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked');
const GB = 1024 ** 3;
let dataDir = null;
let last = null; // último análisis: las acciones solo se aplican si salieron en él
const setDataDir = (d) => { dataDir = d; };

function parseJson(out, open) {
  const s = String(out).replace(/^﻿/, '');
  const start = s.indexOf(open);
  if (start < 0) throw new Error(s.trim() || 'PowerShell no devolvió datos');
  return JSON.parse(s.slice(start));
}
const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);
const gb = (n) => `${Number(n).toLocaleString('es', { maximumFractionDigits: 1 })} GB`;
// "2026-10-26" a secas se leería como UTC y saldría un día antes: se toma como fecha local.
const local = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T00:00:00`) : new Date(iso));
const date = (iso) => (iso ? local(iso).toLocaleDateString('es', { day: 'numeric', month: 'numeric', year: 'numeric' }) : '');
const dateTime = (iso) => (iso ? new Date(iso).toLocaleString('es', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

// Cachés de herramientas de programación: se vuelven a crear solas cuando hacen falta.
const DEV_CACHES = [
  { name: 'npm', dir: () => path.join(P.local(), 'npm-cache') },
  { name: 'Gradle', dir: () => path.join(P.home(), '.gradle', 'caches') },
  { name: 'pip', dir: () => path.join(P.local(), 'pip', 'cache') },
  { name: 'Yarn', dir: () => path.join(P.local(), 'Yarn', 'Cache') },
  { name: 'pnpm', dir: () => path.join(P.local(), 'pnpm-cache') },
];

async function dirSize(dir) {
  const files = await walk(dir, { limit: 2000000 });
  return files.reduce((a, f) => a + f.size, 0);
}

// Pantallazos azules más comunes, explicados.
const BUGCHECKS = {
  '0x0000000a': ['IRQL_NOT_LESS_OR_EQUAL', 'un controlador o la RAM'],
  '0x000000d1': ['DRIVER_IRQL_NOT_LESS_OR_EQUAL', 'un controlador (a menudo de red, sonido o USB)'],
  '0x00000050': ['PAGE_FAULT_IN_NONPAGED_AREA', 'la RAM o un controlador'],
  '0x0000001a': ['MEMORY_MANAGEMENT', 'la RAM'],
  '0x0000003b': ['SYSTEM_SERVICE_EXCEPTION', 'un controlador (a menudo el de la tarjeta gráfica)'],
  '0x0000007e': ['SYSTEM_THREAD_EXCEPTION_NOT_HANDLED', 'un controlador'],
  '0x00000124': ['WHEA_UNCORRECTABLE_ERROR', 'un fallo de hardware: procesador, RAM o una velocidad forzada en la BIOS'],
  '0x00000133': ['DPC_WATCHDOG_VIOLATION', 'un controlador o el firmware del SSD'],
  '0x00000139': ['KERNEL_SECURITY_CHECK_FAILURE', 'un controlador o la RAM'],
  '0x0000009f': ['DRIVER_POWER_STATE_FAILURE', 'un controlador al suspender o despertar'],
  '0x00000116': ['VIDEO_TDR_FAILURE', 'el controlador de la tarjeta gráfica'],
  '0x000000ef': ['CRITICAL_PROCESS_DIED', 'archivos de Windows dañados o el disco'],
  '0x0000001e': ['KMODE_EXCEPTION_NOT_HANDLED', 'un controlador'],
};

// Velocidad que puede dar cada módulo: la de fábrica o la que indica su modelo (KF3200…, "DDR4 3000").
function moduleMax(m) {
  const hint = (String(m.part || '').match(/(?:^|\D)(1[6-9]\d{2}|[2-7]\d{3}|8000)(?:\D|$)/) || [])[1];
  return Math.max(m.rated || 0, hint ? Number(hint) : 0);
}

// ¿La última prueba de memoria es anterior al último pantallazo (o no hay)?
const mdOldFor = (md, lastBug) => !md || !!(lastBug && md.time < lastBug);

function build(f, caches) {
  const hw = [], stab = [], soft = [], actions = [], advice = [];
  const mods = arr(f.ram && f.ram.modules);

  // ---------- Hardware ----------
  hw.push({ title: 'Procesador', value: f.cpu.name, sub: `${f.cpu.cores} núcleos / ${f.cpu.threads} hilos · uso ahora ${f.cpu.load ?? '—'} %`, status: 'ok' });
  if (f.board) hw.push({ title: 'Placa base', value: f.board, status: 'ok' });

  const configured = Math.min(...mods.map((m) => m.configured || m.rated || 0));
  const possible = mods.length ? Math.min(...mods.map(moduleMax)) : 0;
  const makers = [...new Set(mods.map((m) => (m.maker || '').split(' ')[0].toLowerCase()).filter(Boolean))];
  const ramSlow = possible && configured && possible - configured > 50;
  hw.push({
    title: 'Memoria RAM', value: `${gb(f.ram.totalGB)} · ${configured} MHz`, status: ramSlow ? 'warn' : 'ok',
    sub: `${gb(f.ram.totalGB - f.ram.freeGB)} en uso ahora · ${mods.length} módulos${makers.length > 1 ? ` de ${makers.length} marcas` : ''}`,
    rows: mods.map((m) => `${m.slot}: ${m.gb} GB ${m.maker}${m.part ? ` (${m.part})` : ''} — va a ${m.configured} MHz, admite ${moduleMax(m)}`),
  });
  if (ramSlow) {
    advice.push({
      id: 'ramSpeed', level: 'warn', title: `La RAM va a ${configured} MHz y todos los módulos aguantan ${possible} MHz`,
      text: `Es la placa la que baja todo a la velocidad del módulo más lento. Subirla da hasta un ${Math.round((possible / configured - 1) * 100)} % más de ancho de banda; en uso normal se nota poco, en compilaciones y juegos algo más.${makers.length > 1 ? ' Con módulos de varias marcas no actives el perfil XMP: pon la velocidad a mano.' : ''}`,
      steps: [
        'Reinicia y entra en la BIOS (Supr o F2 al encender).',
        makers.length > 1 ? 'Deja el perfil XMP / DOCP / EXPO desactivado.' : 'Puedes activar el perfil XMP / DOCP / EXPO, o poner la velocidad a mano.',
        `Busca "Memory Frequency" o "System Memory Multiplier" y elige ${possible} MHz.`,
        'Si no arranca o se cuelga, sube "DRAM Voltage" a 1,35 V (seguro en DDR4).',
        'Guarda con F10. Luego pasa la prueba de memoria (abajo) para confirmar que es estable.',
      ],
    });
  }

  const gpus = arr(f.gpus);
  const active = gpus.find((g) => g.active);
  for (const g of gpus) {
    const age = g.driverDate ? Math.floor((Date.now() - new Date(g.driverDate)) / 864e5) : null;
    const nv = /nvidia/i.test(g.name) ? f.nvidia : null;
    const hot = nv && nv.temp >= 85;
    hw.push({
      title: g.active ? 'Tarjeta gráfica (maneja la pantalla)' : 'Gráfica sin pantalla conectada',
      value: `${g.name}${nv ? ` · ${nv.temp} °C` : ''}`, status: hot ? 'bad' : g.active && age > 240 ? 'warn' : 'ok',
      sub: `Controlador ${g.driver}${g.driverDate ? ` del ${date(g.driverDate)}` : ''}${g.active && g.res ? ` · ${g.res} a ${g.hz} Hz` : ''}${nv ? ` · uso ${nv.load} %${nv.fan != null ? (nv.fan === 0 && nv.temp < 60 ? ' · ventiladores parados (normal en reposo)' : ` · ventilador ${nv.fan} %`) : ''}` : ''}`,
    });
    if (hot) advice.push({ id: 'gpuHot', level: 'bad', title: `La tarjeta gráfica está a ${nv.temp} °C`, text: 'Es mucho, sobre todo si no estás jugando. Limpia el polvo de los ventiladores y revisa que el gabinete tenga buena ventilación.' });
    if (g.active && age > 240) advice.push({ id: 'gpuDriver', level: 'info', title: 'El controlador de la gráfica tiene más de 8 meses', text: 'Puedes buscar uno nuevo en la sección Drivers.', go: 'drivers' });
  }
  const igpu = gpus.find((g) => /intel/i.test(g.name) && !g.active);
  if (igpu && active && !/intel/i.test(active.name)) {
    advice.push({
      id: 'igpu', level: 'info', title: 'La gráfica Intel integrada está encendida pero no usa ninguna pantalla',
      text: 'No le quita rendimiento a tu tarjeta. Si quieres que dejen de aparecer sus actualizaciones y su servicio, se apaga en la BIOS. Ningún programa puede hacerlo desde Windows.',
      steps: ['Entra en la BIOS.', 'Busca "Internal Graphics", "iGPU" o "Integrated Graphics" (en Gigabyte: Settings → IO Ports).', 'Ponlo en "Disabled" y guarda con F10.', 'Si algún día conectas un monitor a la placa, vuelve a activarlo.'],
    });
  }
  for (const m of arr(f.monitors)) {
    const name = String(m.name || '').replace(/\0/g, '').trim();
    const out = { 5: 'HDMI', 10: 'DisplayPort', 4: 'DVI', 0: 'VGA', 11: 'DisplayPort' }[m.output] || 'cable';
    const px = (r) => { const x = String(r || '').match(/(\d+)x(\d+)/); return x ? Number(x[1]) * Number(x[2]) : 0; };
    const low = active && active.res && m.maxMode && px(active.res) < px(m.maxMode) * 0.9 && arr(f.monitors).length === 1;
    hw.push({ title: 'Pantalla', value: `${name || m.maker || 'Monitor'} por ${out}`, sub: `${active && active.res ? `Ahora ${active.res} a ${active.hz} Hz` : ''}${m.maxMode ? ` · admite hasta ${m.maxMode}` : ''}`.replace(/^ · /, ''), status: low ? 'warn' : 'ok' });
    if (low) advice.push({
      id: 'lowRes', level: 'warn', title: `La pantalla está a ${active.res} y el monitor admite ${m.maxMode}`,
      text: 'Se ve borroso y más chico de lo que podría. Es un ajuste de Windows: no hace falta instalar nada.',
      steps: [
        'Clic derecho en el escritorio → Configuración de pantalla.',
        'En "Resolución de pantalla" elige la que dice "(recomendado)".',
        'Entra en "Pantalla avanzada" y elige la frecuencia más alta de la lista (por ejemplo 144 o 165 Hz).',
        `Si no aparece la resolución o los Hz altos, revisa que el cable vaya a la tarjeta gráfica${active && !/intel/i.test(active.name) ? ` (${active.name})` : ''} y no a la placa, y mejor si es DisplayPort.`,
      ],
    });
  }

  for (const d of arr(f.disks)) {
    const bad = d.health && d.health !== 'Healthy';
    if (d.temp >= 70) advice.push({ id: `diskHot${d.number}`, level: 'warn', title: `El disco ${d.name} está a ${d.temp} °C`, text: 'Los SSD NVMe se frenan solos para protegerse por encima de unos 70 °C. Un disipador para el SSD o mejor ventilación lo soluciona.' });
    hw.push({ title: `Disco ${d.media === 'SSD' ? 'SSD' : d.media === 'HDD' ? 'duro' : ''} ${d.bus}`.replace(/\s+/g, ' '), value: `${d.name} · ${d.gb.toLocaleString('es')} GB`, status: bad ? 'bad' : 'ok',
      sub: `${bad ? `Windows lo marca como "${d.health}"` : 'Sano'}${d.wear != null ? ` · desgaste ${d.wear} %` : ''}${d.temp ? ` · ${d.temp} °C` : ''}` });
    if (bad) advice.push({ id: `disk${d.number}`, level: 'bad', title: `El disco ${d.name} está dando fallos`, text: 'Copia ya lo importante a otro disco. Puedes hacer una imagen completa en "Copia del sistema".', go: 'sysbackup' });
  }
  for (const v of arr(f.volumes)) {
    const pct = v.totalGB ? v.freeGB / v.totalGB : 1;
    hw.push({ title: `Unidad ${v.letter}${v.label ? ` (${v.label})` : ''}`, value: `${gb(v.freeGB)} libres de ${gb(v.totalGB)}`, status: pct < 0.1 ? 'bad' : pct < 0.15 ? 'warn' : 'ok' });
    if (pct < 0.15) advice.push({ id: `space${v.letter}`, level: 'warn', title: `Queda poco espacio en ${v.letter}`, text: 'Con menos del 15 % libre Windows va más lento y no puede actualizarse bien. Revisa "Archivos basura".', go: 'junk' });
  }
  if (f.trimOn === false) actions.push({ id: 'trim', name: 'Activar TRIM para los SSD', gain: 0, default: true,
    desc: 'Está desactivado, y sin TRIM los SSD se van volviendo más lentos con el uso.',
    detail: 'Es lo que Windows trae de fábrica. Se deshace con "fsutil behavior set DisableDeleteNotify 1".' });

  // ---------- Estabilidad ----------
  const bugs = arr(f.bugchecks);
  const lastBug = bugs.map((b) => b.time).sort().pop();
  const idx = f.stability;
  stab.push({ title: 'Índice de estabilidad de Windows', value: idx != null ? `${String(idx).replace('.', ',')} de 10` : 'sin datos', status: idx == null ? 'ok' : idx < 5 ? 'bad' : idx < 8 ? 'warn' : 'ok',
    sub: 'Lo calcula Windows con los fallos de las últimas semanas. Sube solo si no vuelve a haber fallos.' });
  stab.push({ title: 'Pantallazos azules (30 días)', value: bugs.length ? String(bugs.length) : 'ninguno', status: bugs.length ? 'bad' : 'ok',
    rows: bugs.map((b) => { const k = BUGCHECKS[b.code]; return `${dateTime(b.time)}: ${b.code || 'código desconocido'}${k ? ` (${k[0]}) — ${k[1]}` : ''}`; }) });
  const unexpected = arr(f.unexpected);
  stab.push({ title: 'Apagados inesperados (30 días)', value: unexpected.length ? String(unexpected.length) : 'ninguno', status: unexpected.length ? 'warn' : 'ok',
    sub: unexpected.length ? 'Un corte de luz, el botón de apagado o un cuelgue total.' : '', rows: unexpected.map(dateTime) });
  stab.push({ title: 'Errores de hardware (WHEA)', value: f.whea ? String(f.whea) : 'ninguno', status: f.whea ? 'bad' : 'ok',
    sub: f.whea ? 'El procesador, la RAM o el bus PCIe avisaron de un error. Si subiste velocidades en la BIOS, vuelve a las de antes.' : '' });

  const md = f.memDiag;
  const mdText = !md ? 'nunca se hizo' : [1101, 1201].includes(md.id) ? `sin errores (${date(md.time)})` : [1102, 1202].includes(md.id) ? `¡encontró errores! (${date(md.time)})` : `se canceló (${date(md.time)})`;
  stab.push({ title: 'Última prueba de memoria', value: mdText, status: md && [1102, 1202].includes(md.id) ? 'bad' : 'ok' });
  if (md && [1102, 1202].includes(md.id)) advice.push({ id: 'ramBad', level: 'bad', title: 'La prueba de memoria encontró errores', text: 'Si cambiaste la velocidad de la RAM en la BIOS, vuelve a la anterior (Load Optimized Defaults). Si no, prueba los módulos de uno en uno para encontrar el dañado.' });

  for (const e of arr(f.diskErrors)) {
    const internal = e.connected && !/usb/i.test(e.bus || '');
    stab.push({ title: internal ? `Errores en el disco ${e.name}` : 'Errores en una unidad USB', value: `${e.count.toLocaleString('es')} avisos`, status: internal ? 'bad' : 'warn',
      sub: internal ? `Del ${dateTime(e.first)} al ${dateTime(e.last)}.` : `Del ${dateTime(e.first)} al ${dateTime(e.last)}. Es un pendrive o disco externo${e.connected ? ` (${e.name})` : ' que ya no está conectado'}: tus discos internos no tienen errores.` });
    advice.push(internal
      ? { id: `diskErr${e.disk}`, level: 'bad', title: `El disco interno ${e.name} da errores de lectura`, text: 'Haz una copia de lo importante cuanto antes y revisa el cable o la ranura del disco.', go: 'sysbackup' }
      : { id: `usbErr${e.disk}`, level: 'warn', title: 'Un pendrive o disco USB está fallando', text: `Tuvo ${e.count.toLocaleString('es')} errores de lectura${f.ntfsLost ? ` y se perdieron ${f.ntfsLost} escrituras` : ''}. No guardes nada importante en él y, si vuelve a pasar, cámbialo.` });
  }
  if (bugs.length) {
    const codes = [...new Set(bugs.map((b) => b.code))];
    const ramRelated = codes.some((c) => ['0x0000000a', '0x00000050', '0x0000001a', '0x00000139', '0x00000124'].includes(c));
    advice.push({ id: 'bsod', level: 'warn', title: `Hubo ${bugs.length === 1 ? 'un pantallazo azul' : `${bugs.length} pantallazos azules`}`,
      text: `${codes.map((c) => (BUGCHECKS[c] ? `${BUGCHECKS[c][0]}: la causa suele ser ${BUGCHECKS[c][1]}` : c)).join('. ')}.${ramRelated ? (md && !mdOldFor(md, lastBug) && [1101, 1201].includes(md.id) ? ` La prueba de memoria del ${date(md.time)} salió bien, así que la RAM queda descartada: lo más probable es un controlador.` : ' Conviene descartar la RAM con la prueba de memoria.') : ''}${f.minidumps ? '' : ' No se guardó ningún archivo de volcado, así que no se puede saber qué controlador fue.'} Si se repite, mira si coincide con algún programa o dispositivo.` });
  }
  const crashes = arr(f.appCrashes), svcCr = arr(f.serviceCrashes);
  if (crashes.length) stab.push({ title: 'Programas que se cerraron solos', value: String(crashes.reduce((a, c) => a + c.count, 0)), status: 'ok', rows: crashes.map((c) => `${c.name} — ${c.count} ${c.count === 1 ? 'vez' : 'veces'}`) });
  if (svcCr.length) stab.push({ title: 'Servicios que se cayeron', value: String(svcCr.reduce((a, c) => a + c.count, 0)), status: 'ok', rows: svcCr.map((c) => `${c.name} — ${c.count} ${c.count === 1 ? 'vez' : 'veces'}`), sub: 'Windows los vuelve a arrancar solo; solo preocupa si es siempre el mismo y algo deja de funcionar.' });

  // ---------- Software ----------
  soft.push({ title: 'Plan de energía', value: f.powerPlan || '—', status: 'ok', sub: /equilibr|balanced/i.test(f.powerPlan || '') ? 'Es el adecuado para uso normal; "Alto rendimiento" solo gasta más luz.' : '' });
  soft.push({ title: 'Lo que más memoria usa ahora', value: `${gb(f.ram.totalGB - f.ram.freeGB)} de ${gb(f.ram.totalGB)}`, status: 'ok',
    rows: arr(f.topProcesses).map((p) => `${p.name}${p.count > 1 ? ` (${p.count})` : ''} — ${p.mb >= 1024 ? gb(p.mb / 1024) : `${p.mb} MB`}`) });
  const cpuTop = arr(f.topCpu);
  const pct = (n) => `${Number(n).toLocaleString('es', { maximumFractionDigits: 1 })} %`;
  const mins = (m) => (m >= 60 ? `${(m / 60).toLocaleString('es', { maximumFractionDigits: 1 })} h` : m >= 1 ? `${Math.round(m)} min` : `${Math.round(m * 60)} s`);
  if (cpuTop.length) soft.push({ title: 'Lo que más procesador usa', value: `procesador al ${pct(cpuTop.reduce((a, p) => a + p.nowPct, 0))} ahora`, status: 'ok',
    sub: 'Uso medido durante 3 segundos y tiempo de procesador gastado desde que se abrió cada programa.',
    rows: cpuTop.map((p) => `${p.name}${p.count > 1 ? ` (${p.count})` : ''} — ${pct(p.nowPct)} ahora · ${mins(p.cpuMin)} en total`) });
  for (const p of cpuTop.filter((x) => x.nowPct >= 15 && !/^(Limpiador Dico|powershell)$/i.test(x.name))) {
    advice.push({ id: `cpu:${p.name}`, level: 'warn', title: `${p.name} está usando mucho procesador`, text: `Ahora mismo gasta el ${pct(p.nowPct)} del procesador. Si no lo estás usando, ciérralo; si arranca con Windows y no lo necesitas siempre, desactívalo en Inicio de Windows.`, go: 'startup' });
  }
  soft.push({ title: 'Encendido desde hace', value: f.os.uptimeH >= 48 ? `${Math.floor(f.os.uptimeH / 24)} días` : `${f.os.uptimeH.toLocaleString('es')} horas`, status: f.os.uptimeH > 24 * 14 ? 'warn' : 'ok', sub: f.os.name });

  // ---------- Acciones con casilla ----------
  if (f.hiberfilGB > 0) actions.push({
    id: 'hibernation', name: 'Quitar el archivo de hibernación', gain: f.hiberfilGB * GB, default: !f.fastStartup,
    desc: `Libera ${gb(f.hiberfilGB)} en C:. Solo sirve si usas "Hibernar"; apagar y suspender siguen igual.`,
    detail: `${f.fastStartup ? 'Ojo: también desactiva el "Inicio rápido", así que el encendido en frío puede tardar unos segundos más. ' : ''}Se deshace con "powercfg /h on".`,
  });
  if (f.windowsOld) actions.push({
    id: 'windowsOld', name: 'Borrar la instalación anterior de Windows (Windows.old)', gain: f.windowsOld.gb ? f.windowsOld.gb * GB : 0, default: true,
    desc: `Restos de la actualización del ${date(f.windowsOld.date)}. Usa el liberador de espacio de Windows, que es mucho más rápido.`,
    detail: 'Ya no podrás volver a la versión anterior de Windows. Aparece una ventanita del Liberador de espacio: déjala, se cierra sola.',
  });
  const cs = caches.filter((c) => c.size > 50 * 1024 ** 2);
  if (cs.length) actions.push({
    id: 'devCaches', name: 'Vaciar cachés de programación', gain: cs.reduce((a, c) => a + c.size, 0), default: true,
    desc: cs.map((c) => `${c.name} ${gb(c.size / GB)}`).join(' · '),
    detail: 'Son copias de paquetes descargados. Se vuelven a crear solas en la próxima compilación, que tardará un poco más esa vez. Lo que esté en uso se salta.',
    rows: cs.map((c) => c.dir),
  });
  if (f.apps['Microsoft.YourPhone']) actions.push({ id: 'phoneLink', name: 'Quitar Enlace Móvil', gain: 0, default: false,
    desc: 'La app para ver el celular en la PC. Siempre corre de fondo (unos 200 MB de RAM). No afecta a adb ni al cable USB.', detail: 'Se vuelve a instalar desde la Microsoft Store buscando "Enlace Móvil".' });
  if (f.apps['MicrosoftWindows.Client.WebExperience']) actions.push({ id: 'widgets', name: 'Quitar Widgets y noticias del Inicio', gain: 0, default: false,
    desc: 'El panel del tiempo y las noticias. Corre de fondo aunque no lo abras.', detail: 'Se recupera desde la Microsoft Store: "Windows Web Experience Pack".' });
  if (!f.webSearchOff) actions.push({ id: 'webSearch', name: 'Quitar la búsqueda web de Bing en Inicio', gain: 0, default: false,
    desc: 'Al buscar en Inicio verás solo tus programas y archivos, sin resultados de internet.', detail: 'Se nota del todo después de cerrar sesión o reiniciar.' });
  for (const s of arr(f.services)) {
    if (s.start === 'Disabled' || !igpu || (active && /intel/i.test(active.name))) continue;
    actions.push({ id: `svc:${s.name}`, name: `Desactivar el servicio "${s.display}"`, gain: 0, default: true,
      desc: 'Es el panel de la gráfica Intel, que no maneja ninguna pantalla.', detail: 'Intel a veces protege este servicio y Windows no deja desactivarlo; en ese caso queda detenido hasta reiniciar y la forma definitiva es apagar la gráfica Intel en la BIOS.' });
  }
  if (f.crashDump === 0) actions.push({ id: 'crashDump', name: 'Guardar información de los pantallazos azules', gain: 0, default: true,
    desc: 'Ahora Windows no guarda nada al colgarse, así que no se puede saber la causa.', detail: 'Activa el volcado automático, el que trae Windows de fábrica.' });
  const dGpu = active && !/intel|microsoft basic|remote/i.test(active.name) ? active : null;
  if (dGpu && f.hags !== 2) actions.push({
    id: 'hags', name: 'Activar la programación de GPU acelerada por hardware', gain: 0, default: /rtx\s*[2-9]0|rx\s*[6-9]\d{3}|arc/i.test(dGpu.name),
    desc: `La ${dGpu.name} organiza su propio trabajo en vez de hacerlo el procesador: menos retraso en juegos y video. La generación de fotogramas de DLSS la necesita.`,
    detail: 'Es la opción de Configuración → Pantalla → Gráficos. Se nota después de reiniciar. Si algún programa de captura o de realidad virtual falla, se desactiva desde ese mismo lugar.',
  });
  const rp = f.restore;
  if (rp) {
    const maxPct = rp.maxGB != null && rp.volGB ? rp.maxGB / rp.volGB : null;
    const small = !rp.configured || (maxPct != null && maxPct < 0.04);
    stab.push({ title: 'Puntos de restauración', value: rp.points ? `${rp.points} ${rp.points === 1 ? 'guardado' : 'guardados'}` : 'ninguno', status: rp.pruned ? 'warn' : 'ok',
      sub: `${rp.configured ? (maxPct != null && maxPct <= 1 ? `Espacio máximo ${gb(rp.maxGB)} (${(maxPct * 100).toLocaleString('es', { maximumFractionDigits: maxPct < 0.01 ? 1 : 0 })} % de ${process.env.SystemDrive || 'C:'})` : 'Espacio sin límite') : 'Sin espacio reservado'}${rp.pruned ? ` · Windows borró puntos ${rp.pruned} ${rp.pruned === 1 ? 'vez' : 'veces'} por falta de espacio` : ''}` });
    if (rp.pruned || small) actions.push({
      id: 'restoreSpace', name: 'Dar más espacio a los puntos de restauración', gain: 0, default: !!rp.pruned,
      desc: rp.pruned ? 'Windows está borrando los puntos de restauración porque se queda sin lugar, así que no se puede volver atrás si algo sale mal.' : 'Hay muy poco espacio reservado para puntos de restauración.',
      detail: `Sube el límite al 8 % de ${process.env.SystemDrive || 'C:'} (lo mismo que Protección del sistema → Configurar). No borra nada: es un máximo, Windows solo lo usa a medida que guarda puntos.`,
    });
  }
  const mdOld = mdOldFor(md, lastBug);
  actions.push({ id: 'memDiag', name: 'Probar la memoria RAM al reiniciar', gain: 0, default: !!(bugs.length && mdOld) || !!f.whea,
    desc: mdOld && bugs.length ? 'Hubo pantallazos azules después de la última prueba: conviene descartar la RAM.' : 'Recomendable después de cambiar la velocidad de la RAM en la BIOS.',
    detail: 'No reinicia ahora: la prueba se hace la próxima vez que reinicies (unos 15 minutos) y el resultado aparece aquí al volver a analizar.' });

  // Datos sueltos para la Puesta a punto (nota general y consejos de hardware)
  const sys = {
    ramGB: f.ram.totalGB, ramUsedGB: f.ram.totalGB - f.ram.freeGB, uptimeH: f.os.uptimeH, stability: idx ?? null,
    bsods: bugs.length, whea: f.whea || 0, unexpected: unexpected.length,
    diskErrors: arr(f.diskErrors).filter((e) => e.connected && !/usb/i.test(e.bus || '')).length,
    unhealthyDisks: arr(f.disks).filter((d) => d.health && d.health !== 'Healthy').length,
    appCrashes: crashes.reduce((a, c) => a + c.count, 0),
  };
  return { hw, stab, soft, actions, advice, sys, at: new Date().toISOString() };
}

async function scan(onProgress = () => {}) {
  onProgress({ step: 1, total: 2, text: 'Revisando hardware, discos y registros de errores…' });
  const r = await powershell(['-File', path.join(PS_DIR, 'optimize-scan.ps1')]);
  const facts = parseJson(r.stdout, '{');
  onProgress({ step: 2, total: 2, text: 'Midiendo cachés…' });
  const caches = [];
  for (const c of DEV_CACHES) {
    const dir = c.dir();
    if (fs.existsSync(dir)) caches.push({ name: c.name, dir, size: await dirSize(dir) });
  }
  last = { facts, caches, report: build(facts, caches) };
  return last.report;
}

async function clearDir(dir) {
  let entries = [];
  try { entries = await fs.promises.readdir(dir); } catch { return; }
  for (const e of entries) await fs.promises.rm(path.join(dir, e), { recursive: true, force: true, maxRetries: 1 }).catch(() => {});
}

const NAMES = { hibernation: 'Archivo de hibernación', windowsOld: 'Windows.old', devCaches: 'Cachés de programación', phoneLink: 'Enlace Móvil', widgets: 'Widgets y noticias', webSearch: 'Búsqueda web de Bing', crashDump: 'Información de pantallazos', memDiag: 'Prueba de memoria', hags: 'Programación de GPU acelerada', restoreSpace: 'Espacio para puntos de restauración', trim: 'TRIM para los SSD' };
function explain(r) {
  if (r.ok) return { hibernation: 'Quitado.', windowsOld: 'Borrado.', phoneLink: 'Desinstalado.', widgets: 'Desinstalados.', webSearch: 'Desactivada. Se nota del todo tras reiniciar.', crashDump: 'Activado.', memDiag: 'Programada: se hará la próxima vez que reinicies.', hags: 'Activada. Se nota después de reiniciar.', restoreSpace: 'Listo: ahora los puntos de restauración tienen hasta el 8 % del disco.', trim: 'Activado.' }[r.id] || 'Hecho.';
  if (r.id.startsWith('svc:')) return r.detail === 'protected-stopped' ? 'Windows no deja desactivarlo (está protegido). Quedó detenido hasta que reinicies.' : 'Windows no deja tocarlo: está protegido.';
  if (r.id === 'windowsOld') return r.detail === 'no-cleaner' ? 'El liberador de Windows no ofrece borrarla.' : 'Sigue ahí: puede que se cerrara la ventana del liberador antes de terminar.';
  if (r.id === 'memDiag') return 'Windows no dejó programarla. Ábrela a mano: "Diagnóstico de memoria de Windows" en Inicio.';
  return r.detail ? `No se pudo del todo (${r.detail}).` : 'No se pudo.';
}

async function apply(ids, onProgress = () => {}) {
  if (!last) throw new Error('Vuelve a analizar primero');
  const valid = new Set(last.report.actions.map((a) => a.id));
  ids = ids.filter((id) => valid.has(id));
  const results = [];
  const before = await freeC();
  let step = 0;
  const total = ids.length;

  if (ids.includes('devCaches')) {
    onProgress({ step: ++step, total, text: 'Vaciando cachés de programación…' });
    let freed = 0;
    for (const c of last.caches.filter((x) => x.size > 50 * 1024 ** 2)) {
      await clearDir(c.dir);
      freed += c.size - (await dirSize(c.dir));
    }
    results.push({ id: 'devCaches', ok: true, freed, text: `${gb(freed / GB)} liberados. Lo que estaba en uso se saltó.` });
  }
  const ps = ids.filter((id) => id !== 'devCaches');
  if (ps.length) {
    onProgress({ step: ++step, total, text: ps.includes('windowsOld') ? 'Aplicando… el liberador de Windows puede tardar unos minutos' : 'Aplicando…' });
    const r = await powershell(['-File', path.join(PS_DIR, 'optimize-apply.ps1'), '-Ids', ps.join(';')]);
    for (const x of arr(parseJson(r.stdout, '['))) results.push({ ...x, text: explain(x) });
  }
  const freedTotal = Math.max(0, (await freeC()) - before);
  for (const x of results) {
    const a = last.report.actions.find((y) => y.id === x.id);
    x.name = a ? a.name : NAMES[x.id] || x.id;
  }
  const logPath = writeLog(results, freedTotal);
  last = null;
  return { results, freed: freedTotal, logPath };
}

async function freeC() {
  try { const s = await fs.promises.statfs(`${process.env.SystemDrive || 'C:'}\\`); return s.bavail * s.bsize; } catch { return 0; }
}

function writeLog(results, freed) {
  if (!dataDir) return null;
  const dir = path.join(dataDir, 'Registros');
  fs.mkdirSync(dir, { recursive: true });
  const ts = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const file = path.join(dir, `optimizar-${ts}.txt`);
  const lines = [`Optimización — ${new Date().toLocaleString('es')}`, ''];
  for (const r of results) lines.push(`${r.ok ? 'HECHO   ' : 'NO      '} ${r.name}: ${r.text}`);
  lines.push('', `Espacio recuperado en ${process.env.SystemDrive || 'C:'}: ${(freed / GB).toFixed(1)} GB`);
  fs.writeFileSync(file, '﻿' + lines.join('\r\n'), 'utf8');
  return file;
}

module.exports = { scan, apply, setDataDir, build, moduleMax };
