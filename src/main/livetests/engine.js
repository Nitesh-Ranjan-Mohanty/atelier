'use strict';
// The live test session for one folder: what to run when something changes, and what is known.
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { syntaxError, points, SCRIPT } = require('./analyze');
const { createShadow } = require('./shadow');
const { discover, glob, TEST_FILE } = require('./discover');
const { runUnit } = require('./runners');

const POLL_MS = 2000;
// Not worth a figure: tests themselves, type declarations and tool configuration.
const NOT_SOURCE = /(\.d\.[cm]?ts$|\.config\.[cm]?[jt]s$|(^|\/)\.|_test\.go$)/;
const isSource = (rel) => !TEST_FILE.test(rel) && !NOT_SOURCE.test(rel);
const dirOf = (file) => (path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file));

/** @param {{ list: Function, dataDir: string, send: Function, log?: Function, tools?: { node: string, go: string }, delay?: number, poll?: number }} options */
function createLiveTests({ list, dataDir, send, log = () => {}, tools = { node: 'node', go: 'go' }, delay = 400, poll = POLL_MS }) {
  let session = null;
  let queue = Promise.resolve(); // changes are applied to the copy one at a time
  const serial = (work) => (queue = queue.then(work, work));

  async function start(root, options) {
    await stop();
    const work = path.join(dataDir, crypto.createHash('sha1').update(root).digest('hex').slice(0, 16));
    const shadowDir = path.join(work, 'files');
    const s = {
      root, options, work, shadow: createShadow(root, shadowDir), units: new Map(), results: new Map(),
      files: [], unloaded: new Map(), pending: new Set(), running: new Map(), waiting: new Map(), unsupported: [], paused: false, stopped: false,
      reporter: path.join(work, 'reporter.mjs'), timer: null, pollTimer: null, sendTimer: null, message: 'Preparing…',
    };
    session = s;
    publish();
    try {
      await serial(async () => {
        await fs.rm(work, { recursive: true, force: true });
        await fs.mkdir(work, { recursive: true, mode: 0o700 });
        // Copied out, because a packaged app's own files cannot be read by another Node.
        await fs.writeFile(s.reporter, await fs.readFile(path.join(__dirname, 'reporter.mjs'), 'utf8'));
        await s.shadow.reset();
        s.shadow.dir = await fs.realpath(shadowDir);
        const files = await list(root);
        await s.shadow.sync(files);
        await find(s, files);
      });
    } catch (err) {
      if (session === s) await stop();
      throw err;
    }
    if (s.stopped) return;
    s.message = '';
    runAll();
    const again = () => {
      s.pollTimer = setTimeout(async () => {
        await serial(() => refresh(s)).catch((err) => log('warn', `live tests: ${err.message}`));
        if (!s.stopped) again();
      }, poll);
    };
    again();
  }

  async function find(s, files) {
    const { units, unsupported } = await discover(s.root, files, s.options.exclude);
    s.unsupported = unsupported;
    s.files = files;
    s.units = new Map(units.map((u) => [u.id, u]));
    for (const id of [...s.results.keys()]) if (!s.units.has(id)) s.results.delete(id);
    for (const id of s.pending) if (!s.units.has(id)) s.pending.delete(id);
  }

  // Scripts no test loads never appear in a runner's coverage; they are still 0% covered.
  // (Go reports every package of the module itself.)
  async function findUnloaded(s) {
    const measured = [...s.results.values()].filter((r) => !r.noCoverage);
    const packages = [...s.units.values()].filter((u) => u.lang === 'js' && s.results.has(u.id) && !s.results.get(u.id).noCoverage).map((u) => u.cwd);
    const loaded = new Set(measured.flatMap((r) => Object.keys(r.coverage)));
    const next = new Map();
    for (const rel of s.files) {
      if (!SCRIPT.test(rel) || !isSource(rel) || loaded.has(rel) || !packages.some((cwd) => !cwd || rel.startsWith(`${cwd}/`))) continue;
      const text = await s.shadow.textOf(rel);
      if (text === null || text.length > 1024 * 1024) continue;
      const lines = [...new Set(points(rel, text).map((p) => p.line))];
      if (lines.length) next.set(rel, lines);
    }
    s.unloaded = next;
  }

  async function stop() {
    const s = session;
    if (!s) return;
    session = null;
    s.stopped = true;
    for (const t of [s.timer, s.pollTimer, s.sendTimer]) clearTimeout(t);
    const running = [...s.running.values()];
    for (const r of running) r.abort.abort();
    await Promise.allSettled(running.map((r) => r.done));
    await queue.catch(() => {});
    await fs.rm(s.work, { recursive: true, force: true }).catch(() => {});
    send({ on: false });
  }

  // Which units a change to this file can affect.
  function affected(s, rel) {
    const lang = rel.endsWith('.go') || /(^|\/)go\.(mod|sum)$/.test(rel) ? 'go' : SCRIPT.test(rel) ? 'js' : null;
    const all = [...s.units.values()];
    if (!lang) {
      // Fixtures, configuration and data: whatever is in the same package.
      return all.filter((u) => !u.cwd || rel.startsWith(`${u.cwd}/`));
    }
    const hit = all.filter((u) => {
      if (u.lang !== lang) return false;
      if (u.file === rel || (u.lang === 'go' && u.dir === dirOf(rel))) return true;
      const covered = s.results.get(u.id)?.depends;
      return !covered || covered.has(rel);
    });
    // Nothing is known to use it, so it may be new: run everything in that language.
    return hit.length ? hit : all.filter((u) => u.lang === lang);
  }

  function schedule(s, units) {
    for (const u of units) {
      s.pending.add(u.id);
      s.running.get(u.id)?.abort.abort(); // its answer would already be out of date
    }
    clearTimeout(s.timer);
    s.timer = setTimeout(() => pump(s), delay);
    publish();
  }

  async function refresh(s) {
    if (s.stopped) return;
    const files = await list(s.root);
    const changed = await s.shadow.sync(files);
    if (!changed.length) return;
    if (changed.some((c) => c.added || c.removed || /(^|\/)(package\.json|go\.mod)$/.test(c.rel))) await find(s, files);
    for (const c of changed) s.waiting.delete(c.rel);
    schedule(s, changed.flatMap((c) => affected(s, c.rel)));
  }

  // The editor's unsaved text for a file, or null once it matches the disk again.
  function update(rel, text) {
    const s = session;
    if (!s || typeof rel !== 'string') return Promise.resolve();
    return serial(async () => {
      if (s.stopped) return;
      const broken = text === null ? null : syntaxError(rel, text);
      if (broken) {
        s.waiting.set(rel, broken);
        publish();
        return;
      }
      const cleared = s.waiting.delete(rel);
      if (await s.shadow.overlay(rel, text)) schedule(s, affected(s, rel));
      else if (cleared) publish();
    });
  }

  function pump(s) {
    if (s.stopped || s.paused) return;
    const limit = Math.max(1, Math.min(4, Math.floor(os.availableParallelism() / 2)));
    for (const id of s.pending) {
      if (s.running.size >= limit) break;
      if (s.running.has(id)) continue;
      // Go builds in parallel by itself and shares one cache, so packages take turns.
      const unit = s.units.get(id);
      if (unit.runner === 'go' && [...s.running.keys()].some((k) => k.startsWith('go:'))) continue;
      s.pending.delete(id);
      const abort = new AbortController();
      const done = serial(() => {}).then(() => one(s, unit, abort.signal)).finally(async () => {
        // Before the last run is marked over, so the figures arrive together.
        if (s.running.size === 1 && !s.pending.size && !s.stopped) await findUnloaded(s).catch((err) => log('warn', `live tests: ${err.message}`));
        s.running.delete(id);
        pump(s);
        publish();
      });
      s.running.set(id, { abort, done });
    }
    publish();
  }

  async function one(s, unit, signal) {
    if (signal.aborted) return;
    const work = await fs.mkdtemp(path.join(s.work, 'run-'));
    const values = path.join(work, 'values.jsonl');
    const began = Date.now();
    /** @type {Record<string, any>} */
    let result;
    try {
      result = await runUnit(unit, { shadow: s.shadow.dir, work, values, reporter: s.reporter, tools, timeout: s.options.timeout, signal });
      result.values = (await fs.readFile(values, 'utf8').catch(() => '')).split('\n').filter(Boolean).slice(0, 500)
        .flatMap((l) => { try { const [file, line, text] = JSON.parse(l); return [{ file, line, text }]; } catch { return []; } });
    } catch (err) {
      result = { tests: [], coverage: {}, values: [], output: '', error: err.message };
      log('warn', `live tests: ${err.message}`);
    } finally {
      await fs.rm(work, { recursive: true, force: true }).catch(() => {});
    }
    if (signal.aborted || s.stopped) return;
    result.ms = Date.now() - began;
    // After a failure to run, or without coverage, anything may matter to this unit.
    result.depends = result.error || result.noCoverage ? null : new Set([unit.file, ...Object.keys(result.coverage).filter((f) => Object.values(result.coverage[f]).some((v) => v !== 'u'))]);
    s.results.set(unit.id, result);
  }

  function runAll() {
    const s = session;
    if (!s) return;
    s.paused = false;
    schedule(s, [...s.units.values()]);
  }

  function pause(paused) {
    const s = session;
    if (!s) return;
    s.paused = !!paused;
    if (s.paused) for (const [id, r] of s.running) { s.pending.add(id); r.abort.abort(); }
    else pump(s);
    publish();
  }

  // Everything the window shows.
  function state() {
    const s = session;
    if (!s) return { on: false };
    const skip = (s.options.exclude ?? []).map(glob);
    const files = {};
    const file = (rel) => (files[rel] ??= { lines: {}, tests: {}, errors: {}, values: {} });
    const summary = { pass: 0, fail: 0, skip: 0, errors: 0 };
    const units = [...s.units.values()].map((u) => {
      const r = s.results.get(u.id);
      const failing = !!r && (!!r.error || r.tests.some((t) => t.status === 'fail'));
      for (const t of r?.tests ?? []) {
        summary[t.status]++;
        const at = file(t.file);
        if (at.tests[t.line] !== 'fail') at.tests[t.line] = t.status;
        if (t.status !== 'fail') continue;
        const where = t.at ?? { file: t.file, line: t.line };
        (file(where.file).errors[where.line] ??= []).push(`${t.name}: ${t.message}`);
      }
      if (r?.error) {
        summary.errors++;
        const where = r.at ?? { file: u.file, line: 1 };
        (file(where.file).errors[where.line] ??= []).push(r.at?.message ?? r.error);
      }
      for (const [rel, lines] of Object.entries(r?.coverage ?? {})) {
        if (skip.some((g) => g.test(rel))) continue;
        const at = file(rel);
        for (const [n, ran] of Object.entries(lines)) {
          const was = at.lines[n];
          if (ran === 'u') at.lines[n] = was ?? 'uncovered';
          else if (failing) at.lines[n] = 'fail';
          else if (was !== 'fail') at.lines[n] = ran === 'p' && was !== 'pass' ? 'partial' : 'pass';
        }
      }
      for (const v of r?.values ?? []) {
        const at = (file(v.file).values[v.line] ??= []);
        if (at.length < 5 && !at.includes(v.text)) at.push(v.text);
      }
      return {
        id: u.id, label: u.label, file: u.file, runner: u.runner, noCoverage: !!r?.noCoverage, ms: r?.ms,
        running: s.running.has(u.id), queued: s.pending.has(u.id), ran: !!r, error: r?.error ?? null, at: r?.at ?? null,
        tests: r?.tests ?? [],
      };
    });
    for (const [rel, lines] of s.unloaded) {
      if (files[rel] || skip.some((g) => g.test(rel))) continue;
      const at = file(rel);
      for (const n of lines) at.lines[n] = 'uncovered';
    }
    const total = { hit: 0, lines: 0 };
    for (const [rel, at] of Object.entries(files)) {
      const all = Object.values(at.lines);
      if (!all.length || !isSource(rel)) continue;
      at.hit = all.filter((v) => v !== 'uncovered').length;
      at.total = all.length;
      at.covered = Math.floor((at.hit / at.total) * 100);
      total.hit += at.hit;
      total.lines += at.total;
    }
    return {
      on: true, root: s.root, total, paused: s.paused, busy: s.running.size + s.pending.size, message: s.message, summary, units, files,
      waiting: [...s.waiting].map(([rel, e]) => ({ file: rel, ...e })), unsupported: s.unsupported,
    };
  }

  function publish() {
    const s = session;
    if (!s || s.sendTimer) return;
    s.sendTimer = setTimeout(() => {
      s.sendTimer = null;
      if (session === s) send(state());
    }, 100);
  }

  // For quitting, when nothing can be awaited.
  function dispose() {
    const work = session?.work;
    for (const r of session?.running.values() ?? []) r.abort.abort();
    stop().catch(() => {});
    if (work) require('node:fs').rmSync(work, { recursive: true, force: true });
  }

  return { start, stop, update, runAll, pause, state, dispose };
}

module.exports = { createLiveTests };
