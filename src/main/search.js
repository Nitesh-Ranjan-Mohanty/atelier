'use strict';
// Search inside files. It runs in a worker thread, so a slow pattern cannot freeze the app and a
// newer search can stop an older one.
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const project = require('./project');

const MAX_MATCHES = 2000;
const PREVIEW = 200;

/** @param {string} query @param {{ matchCase?: boolean, wholeWord?: boolean, regex?: boolean }} options */
function pattern(query, { matchCase, wholeWord, regex }) {
  let source = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (wholeWord) source = `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`;
  return new RegExp(source, `g${matchCase ? '' : 'i'}u`);
}

// "src/**/*.ts, docs": * stays within a folder, ** crosses folders, a plain name matches any part.
function includes(filter) {
  const parts = (filter ?? '').split(',').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return () => true;
  const tests = parts.map((p) => {
    if (!p.includes('*')) return (file) => file.includes(p);
    const source = p.split(/(\*\*\/|\*\*|\*)/)
      .map((s) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*' })[s] ?? s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('');
    const re = new RegExp(p.includes('/') ? `^${source}$` : `(?:^|/)${source}$`);
    return (file) => re.test(file);
  });
  return (file) => tests.some((t) => t(file));
}

async function find(root, query, options = {}) {
  const re = pattern(query, options);
  const wanted = includes(options.include);
  const files = [];
  let count = 0;
  for (const path of (await project.list(root, options.useGit !== false)).filter(wanted)) {
    let text;
    try {
      ({ text } = await project.read(root, path)); // skips binary, large and outside files
    } catch {
      continue;
    }
    const matches = [];
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length && count < MAX_MATCHES; i++) {
      for (const m of lines[i].matchAll(re)) {
        if (!m[0]) continue;
        // Keep the match visible in a long line.
        const start = Math.max(0, m.index - 40);
        matches.push({
          line: i + 1,
          col: m.index,
          length: m[0].length,
          preview: lines[i].slice(start, start + PREVIEW),
          at: m.index - start,
        });
        if (++count >= MAX_MATCHES) break;
      }
    }
    if (matches.length) files.push({ path, matches });
    if (count >= MAX_MATCHES) break;
  }
  return { files, count, truncated: count >= MAX_MATCHES };
}

let running = null; // { worker, settle }

function cancel() {
  running?.worker.terminate();
  running?.settle({ cancelled: true });
  running = null;
}

function search(root, query, options) {
  cancel();
  if (!query) return Promise.resolve({ files: [], count: 0, truncated: false });
  return new Promise((settle) => {
    const worker = new Worker(__filename, { workerData: { root, query, options } });
    running = { worker, settle };
    const done = (result) => {
      settle(result);
      if (running?.worker === worker) running = null;
    };
    worker.once('message', done);
    worker.once('error', (err) => done({ error: String(err) }));
  });
}

if (!isMainThread) {
  const { root, query, options } = workerData;
  find(root, query, options).then(
    (result) => parentPort.postMessage(result),
    /** @param {Error} err */
    function failed(err) { parentPort.postMessage({ error: err.message }); },
  );
}

module.exports = { find, search, cancel };
