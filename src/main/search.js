'use strict';
// Search inside files. It runs in a worker thread, so a slow pattern cannot freeze the app and a
// newer search can stop an older one.
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const project = require('./project');
const { writePlan } = require('./edits');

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

// The same patterns, to leave files out: nothing given leaves nothing out.
function excludes(filter) {
  if (!(filter ?? '').split(',').some((p) => p.trim())) return () => false;
  return includes(filter);
}

/**
 * What a replacement looks like in the case of what it replaces, as VS Code's "preserve case" does: an all upper
 * case match gives upper case, an all lower case one lower case, and a capitalised one a capitalised word.
 */
function preserve(found, text) {
  if (!text || !/\p{L}/u.test(found)) return text;
  if (found === found.toUpperCase() && found !== found.toLowerCase()) return text.toUpperCase();
  if (found === found.toLowerCase()) return text.toLowerCase();
  if (found[0] === found[0].toUpperCase() && found.slice(1) === found.slice(1).toLowerCase()) return text[0].toUpperCase() + text.slice(1);
  return text;
}

// The files a search looks in: the ones named (open editors), or everything the folder lists, without the excluded ones.
async function candidates(root, options) {
  const wanted = includes(options.include);
  const dropped = excludes(options.exclude);
  const all = Array.isArray(options.only) ? options.only : await project.list(root, options.useGit !== false && options.ignoreFiles !== false);
  return all.filter((f) => wanted(f) && !dropped(f));
}

// What JavaScript's String.replace puts for a match: $1, $<name>, $&, $` and $' ($$ is a dollar).
function expand(template, m, line) {
  return template.replace(/\$(\$|&|`|'|\d{1,2}|<[^>]*>)/g, (all, token) => {
    if (token === '$') return '$';
    if (token === '&') return m[0];
    if (token === '`') return line.slice(0, m.index);
    if (token === "'") return line.slice(m.index + m[0].length);
    if (token[0] === '<') return m.groups ? m.groups[token.slice(1, -1)] ?? '' : all;
    if (token.length === 2 && Number(token) >= 1 && Number(token) < m.length) return m[Number(token)] ?? '';
    const one = Number(token[0]);
    return one >= 1 && one < m.length ? (m[one] ?? '') + token.slice(1) : all;
  });
}
const replacementFor = (options, text, m, line) => {
  const made = options.regex ? expand(text, m, line) : text;
  return options.preserveCase ? preserve(m[0], made) : made;
};

async function find(root, query, options = {}) {
  const re = pattern(query, options);
  const files = [];
  let count = 0;
  for (const path of await candidates(root, options)) {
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
        const match = {
          line: i + 1,
          col: m.index,
          length: m[0].length,
          preview: lines[i].slice(start, start + PREVIEW),
          at: m.index - start,
        };
        // With a replacement typed, each match carries what it would become.
        if (typeof options.replace === 'string') match.replacement = replacementFor(options, options.replace, m, lines[i]);
        matches.push(match);
        if (++count >= MAX_MATCHES) break;
      }
    }
    if (matches.length) files.push({ path, matches });
    if (count >= MAX_MATCHES) break;
  }
  return { files, count, truncated: count >= MAX_MATCHES };
}

/**
 * What a replace would do, without writing. `targets` is null for every match, or a list of files
 * with the matches chosen ({ line, col, length }; no list means every match in that file). A file
 * whose chosen matches are no longer there has changed since the search and is left alone.
 * @param {string} root @param {string} query @param {object} options @param {string} replacement
 * @param {{ path: string, matches?: { line: number, col: number, length: number }[] }[] | null} targets
 * @param {string[]} skip files to leave alone, such as those with unsaved edits
 */
async function plan(root, query, options, replacement, targets, skip) {
  if (typeof replacement !== 'string') throw new Error('Nothing to replace with');
  if (!query) throw new Error('Nothing to search for');
  const re = pattern(query, options);
  const chosen = targets ? new Map(targets.map((t) => [t.path, t.matches ?? null])) : null;
  const left = new Set(skip ?? []);
  const paths = chosen ? [...chosen.keys()] : await candidates(root, options);
  const items = [];
  const skipped = [];
  let count = 0;
  for (const rel of paths) {
    if (left.has(rel)) {
      skipped.push({ path: rel, reason: 'has unsaved changes' });
      continue;
    }
    let file;
    try {
      file = await project.read(root, rel);
    } catch {
      continue; // binary, large or outside, as in a search
    }
    const wanted = chosen?.get(rel) ? new Set(chosen.get(rel).map((c) => `${c.line}:${c.col}:${c.length}`)) : null;
    const found = new Set();
    const parts = file.text.split(/(\r?\n)/); // lines at even places, their endings between
    let replaced = 0;
    for (let i = 0; i < parts.length; i += 2) {
      const line = parts[i];
      let out = '';
      let at = 0;
      for (const m of line.matchAll(re)) {
        if (!m[0]) continue;
        const key = `${i / 2 + 1}:${m.index}:${m[0].length}`;
        if (wanted && !wanted.has(key)) continue;
        found.add(key);
        out += line.slice(at, m.index) + replacementFor(options, replacement, m, line);
        at = m.index + m[0].length;
        replaced++;
      }
      if (at) parts[i] = out + line.slice(at);
    }
    if (wanted && [...wanted].some((k) => !found.has(k))) {
      skipped.push({ path: rel, reason: 'changed since the search' });
      continue;
    }
    if (replaced) {
      items.push({ path: rel, before: file.text, after: parts.join(''), mtime: file.mtime });
      count += replaced;
    }
  }
  return { items, count, skipped };
}

/** Replaces and writes, all or nothing. Returns what is needed to undo it. */
async function replaceAll(root, query, options, replacement, targets, skip) {
  const { items, count, skipped } = await plan(root, query, options, replacement, targets, skip);
  const done = await writePlan(root, items);
  return { files: done.length, count, skipped, undo: done };
}

let running = null; // { worker, settle }
let replacing = false;

function cancel() {
  running?.worker.terminate();
  running?.settle({ cancelled: true });
  running = null;
}

function search(root, query, options) {
  cancel();
  if (!query) return Promise.resolve({ files: [], count: 0, truncated: false });
  return new Promise((settle) => {
    const worker = new Worker(__filename, { workerData: { kind: 'find', root, query, options } });
    running = { worker, settle };
    const done = (result) => {
      settle(result);
      if (running?.worker === worker) running = null;
    };
    worker.once('message', done);
    worker.once('error', (err) => done({ error: String(err) }));
  });
}

// Its own worker, which a new search never stops: a replace is not cut off halfway.
function replace(root, query, options, replacement, targets, skip) {
  if (!root) return Promise.reject(new Error('No folder is open'));
  if (replacing) return Promise.reject(new Error('A replace is already running'));
  replacing = true;
  return new Promise((ok, fail) => {
    const worker = new Worker(__filename, { workerData: { kind: 'replace', root, query, options, replacement, targets, skip } });
    const done = (fn, value) => {
      replacing = false;
      fn(value);
    };
    worker.once('message', (result) => (result.error ? done(fail, new Error(result.error)) : done(ok, result)));
    worker.once('error', (err) => done(fail, err));
  });
}

if (!isMainThread) {
  const { kind, root, query, options, replacement, targets, skip } = workerData;
  const job = kind === 'replace' ? replaceAll(root, query, options, replacement, targets, skip) : find(root, query, options);
  job.then(
    (result) => parentPort.postMessage(result),
    /** @param {Error} err */
    function failed(err) { parentPort.postMessage({ error: err.message }); },
  );
}

module.exports = { find, search, cancel, replace, replaceAll, expand, preserve, excludes };
