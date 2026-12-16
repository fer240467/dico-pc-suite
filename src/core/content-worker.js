'use strict';
// Proceso aparte para buscar dentro de los archivos: una búsqueda por proceso, y cancelar es cerrarlo.
const { parentPort, workerData } = require('worker_threads');
const { search } = require('./content');

search(workerData, (p) => parentPort.postMessage({ progress: p }))
  .then((data) => parentPort.postMessage({ ok: true, data }), (err) => parentPort.postMessage({ ok: false, error: (err && err.message) || String(err) }));
