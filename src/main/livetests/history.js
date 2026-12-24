'use strict';
// What each test did on earlier runs, kept for the folder, so a flake can be told from a failure,
// a slow test from a test that got slower, and an old failure from a new one. Also one point per
// settled run for the trend. Kept in the app's data folder, never in the project.
const fs = require('node:fs/promises');
const path = require('node:path');
const { writeAtomic } = require('../store');

const MAX_RUNS = 15; // outcomes kept for each test
const MAX_TESTS = 20000;
const MAX_POINTS = 400;
const FORGET_MS = 30 * 24 * 3600 * 1000; // a test not seen for this long is dropped
const SAVE_MS = 3000;
const LETTER = { pass: 'p', fail: 'f', skip: 's' };

/** @typedef {[number, 'p' | 'f' | 's', number, string]} Entry  when, outcome, milliseconds, the code it ran against */

const median = (values) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};
const percentile = (values, p) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
};

const EMPTY = { runs: 0, flaky: null, failingSince: null, failingRuns: 0, isNew: false, slow: null, p50: 0, p95: 0 };

/**
 * What the outcomes say. "Flaky" is strict: the same code both passed and failed.
 * @param {Entry[] | undefined} entries
 */
function signals(entries) {
  if (!entries?.length) return EMPTY;
  let flaky = null;
  const seen = new Map();
  for (const [, s, , stamp] of entries) {
    if (!stamp || s === 's') continue;
    const g = seen.get(stamp) ?? { passes: 0, fails: 0 };
    g[s === 'p' ? 'passes' : 'fails']++;
    seen.set(stamp, g);
  }
  // The most recent code that did both.
  for (const stamp of [...new Set(entries.map((e) => e[3]))].reverse()) {
    const g = seen.get(stamp);
    if (g?.passes && g.fails) { flaky = g; break; }
  }
  let streak = 0;
  for (let i = entries.length - 1; i >= 0 && entries[i][1] === 'f'; i--) streak++;
  const first = streak ? entries[entries.length - streak] : null;
  const timed = entries.filter((e) => e[1] !== 's' && e[2] > 0);
  const before = timed.slice(0, -1).slice(-10).map((e) => e[2]);
  const last = timed.at(-1)?.[2] ?? 0;
  const typical = median(before);
  const slow = before.length >= 3 && last > typical * 2 && last - typical > 250 ? { from: typical, to: last } : null;
  const all = timed.map((e) => e[2]);
  return {
    runs: entries.length, flaky, failingSince: first ? first[0] : null, failingRuns: streak,
    // Failing now, and passing on the run before.
    isNew: streak === 1 && entries.length > 1 && entries[entries.length - 2][1] === 'p',
    slow, p50: median(all), p95: percentile(all, 0.95),
  };
}

// One point for each commit and day; a later settled run the same day replaces it.
function addPoint(points, point) {
  const last = points.at(-1);
  const same = last && last.rev === point.rev && last.branch === point.branch && last.time.slice(0, 10) === point.time.slice(0, 10);
  return [...(same ? points.slice(0, -1) : points), point].slice(-MAX_POINTS);
}

const valid = (e) => Array.isArray(e) && e.length === 4 && Number.isFinite(e[0]) && typeof e[1] === 'string' && 'pfs'.includes(e[1]) && e[1].length === 1 && Number.isFinite(e[2]) && typeof e[3] === 'string';
const point = (p) => p && typeof p === 'object' && typeof p.time === 'string' && Number.isFinite(p.pass) && Number.isFinite(p.fail);

/** @param {{ file: string, now?: () => number, log?: Function }} options */
function createHistory({ file, now = Date.now, log = () => {} }) {
  /** @type {Map<string, Entry[]>} */
  let tests = new Map();
  let points = [];
  let dirty = false;
  let timer = null;
  let writing = Promise.resolve();

  async function load() {
    tests = new Map();
    points = [];
    let data;
    try {
      data = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch {
      return;
    }
    if (!data || data.v !== 1) return;
    for (const [key, list] of Object.entries(data.tests ?? {})) {
      if (tests.size >= MAX_TESTS) break;
      if (Array.isArray(list)) tests.set(key, list.filter(valid).slice(-MAX_RUNS));
    }
    if (Array.isArray(data.points)) points = data.points.filter(point).slice(-MAX_POINTS);
  }

  function save() {
    if (timer) return;
    timer = setTimeout(() => { timer = null; flush().catch((err) => log('warn', `live tests history: ${err.message}`)); }, SAVE_MS);
    timer.unref?.();
  }

  // Writes what changed. Writes never overlap.
  function flush() {
    clearTimeout(timer);
    timer = null;
    if (!dirty) return writing;
    dirty = false;
    const body = JSON.stringify({ v: 1, tests: Object.fromEntries(tests), points });
    writing = writing.then(async () => {
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await writeAtomic(file, body, 0o600);
    });
    return writing;
  }

  return {
    load,
    flush,
    /** Notes one outcome. A repeat of the last outcome on the same code only refreshes it. */
    note(key, status, ms, stamp = '') {
      const s = LETTER[status];
      if (!s) return;
      const list = tests.get(key) ?? [];
      const last = list.at(-1);
      if (last && last[1] === s && last[3] === stamp) { last[0] = now(); last[2] = Math.round(ms); } else list.push([now(), s, Math.round(ms), stamp]);
      if (list.length > MAX_RUNS) list.splice(0, list.length - MAX_RUNS);
      tests.set(key, list);
      dirty = true;
      save();
    },
    entries: (key) => tests.get(key) ?? [],
    signals: (key) => signals(tests.get(key)),
    points: () => points,
    addPoint(p) {
      points = addPoint(points, p);
      dirty = true;
      save();
    },
    /** Drops tests that no longer exist and have not been seen for a month, and the oldest beyond the limit. */
    prune(active) {
      const cutoff = now() - FORGET_MS;
      for (const [key, list] of tests) if (!active.has(key) && (list.at(-1)?.[0] ?? 0) < cutoff) { tests.delete(key); dirty = true; }
      if (tests.size > MAX_TESTS) {
        const oldest = [...tests].sort((a, b) => (a[1].at(-1)?.[0] ?? 0) - (b[1].at(-1)?.[0] ?? 0)).slice(0, tests.size - MAX_TESTS);
        for (const [key] of oldest) tests.delete(key);
        dirty = true;
      }
    },
    size: () => tests.size,
  };
}

module.exports = { createHistory, signals, addPoint, MAX_RUNS };
