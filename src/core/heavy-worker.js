'use strict';
// Proceso de trabajo aparte para lo pesado (recorrer discos con millones de archivos).
// Así la ventana nunca se traba: el proceso principal solo recibe los resultados.
const { parentPort, workerData } = require('worker_threads');

const mods = {
  cleaner: require('./cleaner'),
  finder: require('./finder'),
  files: require('./files'),
};
for (const m of Object.values(mods)) if (typeof m.setDataDir === 'function') m.setDataDir(workerData.dataDir);

parentPort.on('message', async ({ id, mod, fn, args }) => {
  const progress = (p) => parentPort.postMessage({ id, progress: p });
  const real = (args || []).map((a) => {
    if (a === '__progress__') return progress;
    if (a === '__cleanOpts__') return { clipboardClear: () => parentPort.postMessage({ clipboard: true }) };
    return a;
  });
  try {
    const data = await mods[mod][fn](...real);
    parentPort.postMessage({ id, ok: true, data });
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: (err && err.message) || String(err) });
  }
});
