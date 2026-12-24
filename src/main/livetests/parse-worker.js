'use strict';
// Parsing with the TypeScript compiler costs CPU, so it runs in a worker thread and the
// window stays responsive. analyze.js holds the functions; this only carries the calls.
const { parentPort } = require('node:worker_threads');
const analyze = require('./analyze');

const OPS = ['syntaxError', 'points', 'instrument'];

if (parentPort) {
  parentPort.on('message', ({ id, op, args }) => {
    try {
      if (!OPS.includes(op)) throw new Error(`Unknown operation ${op}`);
      parentPort.postMessage({ id, result: analyze[op](...args) });
    } catch (err) {
      parentPort.postMessage({ id, error: err.message });
    }
  });
}
