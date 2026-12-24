'use strict';
// The functions of analyze.js, run in a worker thread (in this thread if one cannot start).
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const analyze = require('./analyze');

let worker = null;
let next = 1;
const waiting = new Map();

function start() {
  if (worker) return worker;
  try {
    worker = new Worker(path.join(__dirname, 'parse-worker.js'));
  } catch {
    return null;
  }
  const lost = (err) => {
    worker = null;
    for (const w of waiting.values()) w.fail(err);
    waiting.clear();
  };
  worker.on('message', ({ id, result, error }) => {
    const w = waiting.get(id);
    waiting.delete(id);
    if (!waiting.size) worker?.unref();
    if (error) w?.fail(new Error(error)); else w?.ok(result);
  });
  worker.on('error', lost);
  worker.on('exit', () => lost(new Error('The parser stopped')));
  worker.unref();
  return worker;
}

function call(op, ...args) {
  const w = start();
  if (!w) return new Promise((ok, fail) => setImmediate(() => { try { ok(analyze[op](...args)); } catch (err) { fail(err); } }));
  return new Promise((ok, fail) => {
    const id = next++;
    waiting.set(id, { ok, fail });
    w.ref(); // keeps the process alive only while an answer is owed
    w.postMessage({ id, op, args });
  });
}

// A file that cannot be parsed (or a parser that died) is not worth stopping a test run for.
const syntaxError = (file, text) => call('syntaxError', file, text).catch(() => null);
const points = (file, text) => call('points', file, text).catch(() => []);
const instrument = (file, text) => call('instrument', file, text).catch(() => text);
const dispose = () => { const w = worker; worker = null; return w?.terminate(); };

module.exports = { syntaxError, points, instrument, dispose };
