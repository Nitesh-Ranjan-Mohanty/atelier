'use strict';
// Runs the analysis in a worker thread, or in this thread if a worker cannot start.
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { createAnalysis } = require('./worker');

function createPool() {
  let worker = null;
  let next = 1;
  const waiting = new Map();
  let inline = null;
  const fallBack = () => { inline ??= createAnalysis(); };
  try {
    worker = new Worker(path.join(__dirname, 'worker.js'));
    worker.on('message', ({ id, result, error }) => {
      const w = waiting.get(id);
      waiting.delete(id);
      if (error) w?.fail(new Error(error)); else w?.ok(result);
    });
    worker.on('error', () => { worker = null; for (const w of waiting.values()) w.fail(new Error('The analysis stopped')); waiting.clear(); fallBack(); });
    worker.unref();
  } catch {
    worker = null;
    fallBack();
  }
  const call = (op, args) => {
    if (!worker) return new Promise((ok, fail) => setImmediate(() => { try { ok(inline[op](args)); } catch (err) { fail(err); } }));
    return new Promise((ok, fail) => { const id = next++; waiting.set(id, { ok, fail }); worker.postMessage({ id, op, args }); });
  };
  return {
    analyze: (rel, text, test, sonar) => call('analyze', { rel, text, test, sonar }),
    tokens: (rel, l, h) => call('tokens', { rel, l, h }),
    drop: (rel) => call('drop', { rel }),
    dups: (options) => call('dups', options).then((r) => ({ pairs: r.pairs, dupLines: new Map(r.dupLines) })),
    dispose: () => worker?.terminate(),
  };
}

module.exports = { createPool };
