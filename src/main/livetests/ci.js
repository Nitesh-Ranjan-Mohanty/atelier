'use strict';
// Test results other tools already produced: the JUnit files `mvn test`, `gotestsum`, `pytest
// --junitxml` or a pipeline leave behind. Found by common names or by patterns a team chooses, and
// shown beside live results, labelled with when they were written and whether the code changed since.
const fs = require('node:fs/promises');
const path = require('node:path');
const { parseJUnit } = require('./junit');
const { find, mapper } = require('../coverage/reports');
const { DEFAULT_TAGS } = require('./tiers');
const { stateOf } = require('./query');
const { expired } = require('./quarantine');

const DEFAULT_PATTERNS = [
  '**/junit*.xml', '**/TEST-*.xml', '**/test-results/**/*.xml', '**/surefire-reports/*.xml', '**/failsafe-reports/*.xml',
  '**/test-reports/**/*.xml', '**/test-report*.xml', '**/xunit*.xml',
];
const MAX_BYTES = 60 * 1024 * 1024;
const MAX_TESTS = 200000;
const SETTLE_MS = 1500; // a file saved while the report was written does not count as changed
const EMPTY = { sources: [], entries: [], units: new Map(), found: 0 };
const escape = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** @param {{ root: () => string | null, list: () => Promise<string[]>, options: () => { enabled: boolean, patterns: string[], tags: string[] }, log?: Function, now?: () => number, onChange?: Function }} deps */
function createCiResults({ root, list, options, log = () => {}, now = Date.now, onChange = () => {} }) {
  let current = EMPTY;
  let busy = null;
  let readAt = 0;

  async function read() {
    const base = root();
    const opt = options();
    if (!base || !opt.enabled) return EMPTY;
    const reports = await find(base, opt.patterns.length ? opt.patterns : DEFAULT_PATTERNS);
    const map = mapper(await list());
    const heavy = new RegExp(`(?:^|[/._-])(?:${[...opt.tags, ...DEFAULT_TAGS].map(escape).join('|')})(?:[/._-]|$)`, 'i');
    const sources = [];
    const entries = [];
    const units = new Map();
    for (const rel of reports) {
      const info = { path: rel, mtime: 0, suites: 0, tests: 0, fail: 0, skip: 0, ms: 0, changed: 0, error: '' };
      sources.push(info);
      try {
        const full = path.join(base, rel);
        const stat = await fs.stat(full);
        info.mtime = stat.mtimeMs;
        if (stat.size > MAX_BYTES) throw new Error('larger than 60 MB');
        const { suites } = parseJUnit(await fs.readFile(full, 'utf8'));
        const edited = new Map(); // project file -> changed since the report
        const changedSince = async (to) => {
          if (!edited.has(to)) edited.set(to, await fs.stat(path.join(base, to)).then((s) => s.mtimeMs > stat.mtimeMs + SETTLE_MS, () => false));
          return edited.get(to);
        };
        const seen = new Set();
        for (const [i, suite] of suites.entries()) {
          if (entries.length + suite.tests.length > MAX_TESTS) throw new Error('more than 200,000 tests');
          const id = `ci:${rel}#${i}`;
          const label = suite.name || rel;
          const tier = heavy.test(`${rel}/${label}`) ? 'integration' : 'unit';
          const own = suite.file ? map(suite.file) : null;
          const unit = { id, label, file: own ?? '', tier, runner: 'ci', ms: suite.ms, output: suite.output, report: rel, written: stat.mtimeMs, stale: false };
          units.set(id, unit);
          info.suites++;
          info.ms += suite.ms;
          for (const t of suite.tests) {
            const file = (t.file ? map(t.file) : null) ?? own ?? '';
            if (file && await changedSince(file)) unit.stale = true;
            let key = `${id}::${t.classname}::${t.name}`;
            for (let n = 2; seen.has(key); n++) key = `${id}::${t.classname}::${t.name}#${n}`;
            seen.add(key);
            const nested = t.classname && t.classname !== label && !label.endsWith(t.classname) ? t.classname.split(/[.:/]/).filter(Boolean).slice(-2) : [];
            entries.push({ key, unit: id, unitLabel: label, file, line: file ? t.line || 1 : 0, name: t.name, suite: nested, status: t.status, ms: t.ms, tier, message: t.message, output: t.output, error: t.error });
            info.tests++;
            if (t.status === 'fail') info.fail++;
            if (t.status === 'skip') info.skip++;
          }
        }
        info.changed = [...edited.values()].filter(Boolean).length;
      } catch (err) {
        info.error = err.message.slice(0, 160);
      }
    }
    return { sources, entries, units, found: sources.filter((s) => !s.error && s.tests).length };
  }

  // Never overlaps itself; tells the caller only when something is different.
  function refresh(force = false) {
    if (busy) return busy;
    if (!force && now() - readAt < 10000) return Promise.resolve(false);
    busy = read().then((next) => {
      readAt = now();
      const changed = JSON.stringify([next.sources, next.entries.length]) !== JSON.stringify([current.sources, current.entries.length]);
      current = next;
      if (changed) onChange();
      return changed;
    }, (err) => { log('warn', `test reports: ${err.message}`); return false; }).finally(() => { busy = null; });
    return busy;
  }

  /** The rows the list is made from, with quarantine applied. */
  function rows(quarantine = new Map()) {
    const at = now();
    return current.entries.map((e) => {
      const q = quarantine.get(e.key) ?? null;
      const state = stateOf(e.error && e.status === 'fail' ? 'fail' : e.status, q, at);
      return {
        key: e.key, unit: e.unit, unitLabel: e.unitLabel, file: e.file, line: e.line, name: e.name, suite: e.suite, state, ms: e.ms, tier: e.tier, runner: 'ci', source: 'ci',
        flaky: false, slow: false, isNew: false, failingSince: null, quarantined: q ? { ...q, expired: expired(q, at) } : null, message: (e.message ?? '').split('\n').find((l) => l.trim()) ?? '', kind: 'test',
      };
    });
  }

  function summary(quarantine = new Map()) {
    if (!current.found) return null;
    const kind = () => ({ tests: 0, pass: 0, fail: 0, skip: 0, quarantined: 0, errors: 0, flaky: 0, files: 0, manual: 0, ran: 0, stale: 0, ms: 0 });
    const kinds = { unit: kind(), integration: kind() };
    for (const u of current.units.values()) { const k = kinds[u.tier === 'integration' ? 'integration' : 'unit']; k.files++; k.ran++; if (u.stale) k.stale++; }
    const total = { source: 'ci', kinds, pass: 0, fail: 0, skip: 0, errors: 0, quarantined: 0, flaky: 0, ms: 0, integration: 0, stale: 0, ran: true, written: Math.max(...current.sources.map((s) => s.mtime)), changed: current.sources.reduce((n, s) => n + s.changed, 0) };
    for (const r of rows(quarantine)) {
      const k = kinds[r.tier === 'integration' ? 'integration' : 'unit'];
      const slot = { passed: 'pass', failed: 'fail', skipped: 'skip', quarantined: 'quarantined' }[r.state];
      if (slot) { total[slot]++; k[slot]++; }
      k.tests++;
      k.ms += r.ms;
      total.ms += r.ms;
    }
    return total;
  }

  return {
    refresh,
    current: () => current,
    rows,
    summary,
    unitInfo: () => new Map([...current.units].map(([id, u]) => [id, { id, label: u.label, file: u.file, tier: u.tier, runner: 'ci', ms: u.ms, stale: u.stale, report: u.report, written: u.written, auto: true, ran: true }])),
    entry: (key) => current.entries.find((e) => e.key === key) ?? null,
    unit: (id) => current.units.get(id) ?? null,
    forget: () => { current = EMPTY; readAt = 0; },
  };
}

module.exports = { createCiResults, DEFAULT_PATTERNS };
