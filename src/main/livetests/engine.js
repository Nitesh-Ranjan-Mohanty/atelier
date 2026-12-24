'use strict';
// The live test session for one folder: what to run when something changes, and what is known.
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { SCRIPT } = require('./analyze');
const { syntaxError, points } = require('./parse');
const { createShadow } = require('./shadow');
const { createEmbedded } = require('./embedded');
const { discover, glob, TEST_FILE } = require('./discover');
const { tierOf } = require('./tiers');
const { runUnit } = require('./runners');
const { createHistory } = require('./history');
const { query: queryRows, stateOf } = require('./query');
const { expired, REASONS } = require('./quarantine');
const { toJUnit } = require('./junit');

const POLL_MS = 2000;
// Not worth a figure: tests themselves, type declarations and tool configuration.
const NOT_SOURCE = /(\.d\.[cm]?ts$|\.config\.[cm]?[jt]s$|(^|\/)\.|_test\.go$|(^|\/)(?:test_[^/]*|[^/]*_test|conftest)\.py$)/;
const isSource = (rel) => !TEST_FILE.test(rel) && !NOT_SOURCE.test(rel);
const dirOf = (file) => (path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file));

const first = (text) => (text ?? '').split('\n').find((l) => l.trim()) ?? '';
const quote = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;
const SPLIT = ' › ';

/**
 * @param {{ list: Function, dataDir: string, send: Function, log?: Function, tools?: { node: string, go: string, python?: string }, delay?: number, poll?: number,
 *   storeDir?: string, revision?: (root: string) => Promise<{ rev?: string, branch?: string }>, quarantine?: () => Map<string, any> }} options
 */
function createLiveTests({ list, dataDir, send, log = () => {}, tools = { node: 'node', go: 'go' }, delay = 400, poll = POLL_MS, storeDir = path.join(dataDir, '..', 'quality'), revision = async () => ({}), quarantine = () => new Map() }) {
  let session = null;
  let queue = Promise.resolve(); // changes are applied to the copy one at a time
  const serial = (work) => (queue = queue.then(work, work));

  async function start(root, options) {
    await stop();
    const id = crypto.createHash('sha1').update(root).digest('hex').slice(0, 16);
    const work = path.join(dataDir, id);
    const shadowDir = path.join(work, 'files');
    const s = {
      root, options, work, shadow: createShadow(root, shadowDir), units: new Map(), results: new Map(),
      files: [], unloaded: new Map(), pending: new Set(), running: new Map(), waiting: new Map(), unsupported: [], paused: false, stopped: false,
      reporter: path.join(work, 'reporter.mjs'), timer: null, pollTimer: null, sendTimer: null, message: 'Preparing…',
      history: createHistory({ file: path.join(storeDir, `${id}-tests.json`), log }), stoppedUnits: new Set(), finished: null,
    };
    session = s;
    s.tiers = tierOf({ tags: options.integrationTags, patterns: options.integrationPatterns });
    s.stale = new Set(); // integration units whose results no longer match the code
    s.embedded = createEmbedded(root);
    await s.history.load();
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
        // Copied, but not treated as source: embedded files are what the build needs, not code to test.
        await s.shadow.sync([...new Set([...files, ...await s.embedded(files)])]);
        await find(s, files);
      });
    } catch (err) {
      if (session === s) await stop();
      throw err;
    }
    if (s.stopped) return;
    s.message = '';
    runAll();
    // Waits longer when looking is slow, so a very large folder is not read over and over.
    const again = (wait = poll) => {
      s.pollTimer = setTimeout(async () => {
        const began = Date.now();
        await serial(() => refresh(s)).catch((err) => log('warn', `live tests: ${err.message}`));
        if (!s.stopped) again(Math.max(poll, (Date.now() - began) * 4));
      }, wait);
    };
    again();
  }

  async function find(s, files) {
    const { units, unsupported } = await discover(s.root, files, s.options.exclude, s.options.goTags ?? [], s.tiers);
    s.unsupported = unsupported;
    s.files = files;
    s.units = new Map(units.map((u) => [u.id, u]));
    for (const id of [...s.results.keys()]) if (!s.units.has(id)) { s.results.delete(id); s.stale.delete(id); }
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
      const lines = [...new Set((await points(rel, text)).map((p) => p.line))];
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
    await s.history.flush().catch((err) => log('warn', `live tests history: ${err.message}`));
    await fs.rm(s.work, { recursive: true, force: true }).catch(() => {});
    send({ on: false });
  }

  // Which units a change to this file can affect.
  function affected(s, rel) {
    const lang = rel.endsWith('.go') || /(^|\/)go\.(mod|sum)$/.test(rel) ? 'go' : SCRIPT.test(rel) ? 'js' : rel.endsWith('.py') ? 'py' : null;
    const all = [...s.units.values()].filter((u) => u.auto);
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

  // Integration tests are not rerun by an edit. What they measured of this file is no longer
  // true, so it is dropped and they are marked out of date until someone runs them again.
  function outdate(s, rel) {
    for (const u of s.units.values()) {
      if (u.auto) continue;
      const r = s.results.get(u.id);
      if (!r || !(rel in r.coverage || u.file === rel || (u.lang === 'go' && u.dir === dirOf(rel)) || !r.depends)) continue;
      delete r.coverage[rel];
      s.stale.add(u.id);
    }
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
    const changed = await s.shadow.sync([...new Set([...files, ...await s.embedded(files)])]);
    if (!changed.length) return;
    if (changed.some((c) => c.added || c.removed || /(^|\/)(package\.json|go\.mod)$/.test(c.rel))) await find(s, files);
    for (const c of changed) s.waiting.delete(c.rel);
    for (const c of changed) outdate(s, c.rel);
    schedule(s, changed.flatMap((c) => affected(s, c.rel)));
  }

  // The editor's unsaved text for a file, or null once it matches the disk again.
  function update(rel, text) {
    const s = session;
    if (!s || typeof rel !== 'string') return Promise.resolve();
    return serial(async () => {
      if (s.stopped) return;
      const broken = text === null ? null : await syntaxError(rel, text);
      if (broken) {
        s.waiting.set(rel, broken);
        publish();
        return;
      }
      const cleared = s.waiting.delete(rel);
      if (await s.shadow.overlay(rel, text)) { outdate(s, rel); schedule(s, affected(s, rel)); }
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
      // Heavy tests share whatever they start (a database, a port), so they take turns.
      if (unit.tier === 'integration' && [...s.running.keys()].some((k) => s.units.get(k)?.tier === 'integration')) continue;
      s.pending.delete(id);
      const abort = new AbortController();
      const done = serial(() => {}).then(() => one(s, unit, abort.signal)).finally(async () => {
        // Before the last run is marked over, so the figures arrive together.
        if (s.running.size === 1 && !s.pending.size && !s.stopped) await findUnloaded(s).catch((err) => log('warn', `live tests: ${err.message}`));
        s.running.delete(id);
        pump(s);
        publish();
        if (!s.running.size && !s.pending.size && !s.paused && !s.stopped) settle(s).catch((err) => log('warn', `live tests: ${err.message}`));
      });
      s.running.set(id, { abort, done });
    }
    publish();
  }

  // One run of one unit in its own folder, with the values it printed.
  async function attempt(s, unit, signal) {
    const work = await fs.mkdtemp(path.join(s.work, 'run-'));
    const values = path.join(work, 'values.jsonl');
    try {
      const result = await runUnit(unit, { shadow: s.shadow.dir, work, values, reporter: s.reporter, tools, timeout: unit.tier === 'integration' ? s.options.integrationTimeout ?? s.options.timeout : s.options.timeout, signal });
      result.values = (await fs.readFile(values, 'utf8').catch(() => '')).split('\n').filter(Boolean).slice(0, 500)
        .flatMap((l) => { try { const [file, line, text] = JSON.parse(l); return [{ file, line, text }]; } catch { return []; } });
      return result;
    } catch (err) {
      log('warn', `live tests: ${err.message}`);
      return { tests: [], coverage: {}, values: [], output: '', error: err.message };
    } finally {
      await fs.rm(work, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function one(s, unit, signal) {
    if (signal.aborted) return;
    const began = Date.now();
    let result = await attempt(s, unit, signal);
    // A test that fails and then passes on the same code is reported as passed, and as flaky.
    const failed = new Map();
    for (let n = 1; n <= (s.options.retries ?? 0) && !signal.aborted && !s.stopped; n++) {
      for (const t of result.tests) if (t.status === 'fail' && !failed.has(t.name)) failed.set(t.name, t.message ?? 'failed');
      if (!result.tests.some((t) => t.status === 'fail')) break;
      result = await attempt(s, unit, signal);
      for (const t of result.tests) {
        if (t.status === 'pass' && failed.has(t.name)) Object.assign(t, { retried: n, firstFailure: failed.get(t.name) });
      }
    }
    if (signal.aborted || s.stopped) return;
    result.ms = Date.now() - began;
    // After a failure to run, or without coverage, anything may matter to this unit.
    result.depends = result.error || result.noCoverage ? null : new Set([unit.file, ...Object.keys(result.coverage).filter((f) => Object.values(result.coverage[f]).some((v) => v !== 'u'))]);
    s.results.set(unit.id, result);
    s.stale.delete(unit.id);
    s.stoppedUnits.delete(unit.id);
    // What was typed and not saved is not history.
    if (!s.shadow.overlays.size) await remember(s, unit, result).catch((err) => log('warn', `live tests history: ${err.message}`));
  }

  // The code a result is about: what the unit loaded. Without that, nothing is claimed about flakes.
  async function stampOf(s, result) {
    if (!result.depends || result.depends.size > 400) return '';
    const hash = crypto.createHash('sha1');
    for (const rel of [...result.depends].sort()) hash.update(`${rel}\0${await s.shadow.textOf(rel) ?? ''}\0`);
    return hash.digest('hex').slice(0, 10);
  }

  async function remember(s, unit, result) {
    const stamp = await stampOf(s, result);
    for (const t of result.tests) {
      const key = `${unit.id}::${t.name}`;
      if (t.retried) s.history.note(key, 'fail', t.ms ?? 0, stamp);
      s.history.note(key, t.status, t.ms ?? 0, stamp);
    }
  }

  // Once everything has run: one point for the trend, and tests that no longer exist are forgotten.
  async function settle(s) {
    if (s.shadow.overlays.size || !s.results.size) return;
    const t = tally(s);
    /** @type {{ rev?: string, branch?: string }} */
    const where = await revision(s.root).catch(() => ({}));
    const { rev = '', branch = '' } = where;
    if (s.stopped) return;
    s.finished = new Date().toISOString();
    s.history.addPoint({ time: s.finished, rev: rev.trim(), branch: branch.trim(), pass: t.pass, fail: t.fail, skip: t.skip, errors: t.errors, quarantined: t.quarantined, flaky: t.flaky, ms: t.ms, tests: t.total });
    s.history.prune(new Set([...s.units.values()].flatMap((u) => (s.results.get(u.id)?.tests ?? []).map((x) => `${u.id}::${x.name}`))));
    publish();
  }

  function runAll() {
    const s = session;
    if (!s) return;
    s.paused = false;
    schedule(s, [...s.units.values()].filter((u) => u.auto));
  }

  // Integration tests, all or the ones named. Only ever by request.
  function runIntegration(ids) {
    const s = session;
    if (!s) return 0;
    s.paused = false;
    const wanted = [...s.units.values()].filter((u) => !u.auto && (!ids || ids.includes(u.id)));
    schedule(s, wanted);
    return wanted.length;
  }

  // Chosen units, or every unit that failed or could not run. Asking for one is the request that integration tests wait for.
  /** @param {{ ids?: string[], failed?: boolean }} [request] */
  function run({ ids, failed } = {}) {
    const s = session;
    if (!s) return 0;
    s.paused = false;
    const bad = (u) => { const r = s.results.get(u.id); return !!r && (!!r.error || r.tests.some((t) => t.status === 'fail')); };
    const wanted = failed ? [...s.units.values()].filter(bad) : (ids ?? []).map((id) => s.units.get(id)).filter(Boolean);
    schedule(s, wanted);
    return wanted.length;
  }

  // Stops what is running or waiting, all of it or the units named. Their earlier results stay, marked as stopped.
  function cancel(ids) {
    const s = session;
    if (!s) return 0;
    let n = 0;
    for (const id of [...s.pending]) if (!ids || ids.includes(id)) { s.pending.delete(id); s.stoppedUnits.add(id); n++; }
    for (const [id, r] of s.running) if (!ids || ids.includes(id)) { r.abort.abort(); s.stoppedUnits.add(id); n++; }
    publish();
    return n;
  }

  function pause(paused) {
    const s = session;
    if (!s) return;
    s.paused = !!paused;
    if (s.paused) for (const [id, r] of s.running) { s.pending.add(id); r.abort.abort(); }
    else pump(s);
    publish();
  }

  // Counts of every kind of result. A test that is set aside is counted apart from the failures.
  const blankKind = () => ({ tests: 0, pass: 0, fail: 0, skip: 0, quarantined: 0, errors: 0, flaky: 0, files: 0, manual: 0, ran: 0, stale: 0, ms: 0 });

  function tally(s, at = Date.now()) {
    const held = quarantine();
    const out = { pass: 0, fail: 0, skip: 0, errors: 0, quarantined: 0, flaky: 0, slow: 0, ms: 0, total: 0 };
    const counts = new Map();
    const timed = [];
    const found = new Set();
    // Unit and integration tests are different things to a person (one runs by itself, the other when asked), so each is counted apart.
    const kinds = { unit: blankKind(), integration: blankKind() };
    for (const u of s.units.values()) {
      const c = { pass: 0, fail: 0, skip: 0, quarantined: 0, flaky: 0 };
      counts.set(u.id, c);
      const kind = kinds[u.tier === 'integration' ? 'integration' : 'unit'];
      kind.files++;
      if (u.auto === false) kind.manual++;
      const r = s.results.get(u.id);
      if (!r) continue;
      kind.ran++;
      if (s.stale.has(u.id)) kind.stale++;
      if (r.error) { out.errors++; kind.errors++; }
      for (const t of r.tests) {
        const key = `${u.id}::${t.name}`;
        found.add(key);
        const sig = s.history.signals(key);
        const slot = { passed: 'pass', failed: 'fail', skipped: 'skip', quarantined: 'quarantined' }[stateOf(t.status, held.get(key), at)];
        c[slot]++;
        out[slot]++;
        kind[slot]++;
        kind.tests++;
        kind.ms += t.ms ?? 0;
        if (t.retried || sig.flaky) { c.flaky++; out.flaky++; kind.flaky++; }
        if (sig.slow) out.slow++;
        out.ms += t.ms ?? 0;
        out.total++;
        timed.push({ key, name: t.name, unit: u.label, ms: Math.round(t.ms ?? 0) });
      }
    }
    // Decisions about tests that are gone can only be told once everything has a result.
    const complete = [...s.units.values()].every((u) => s.results.has(u.id));
    const missing = complete ? [...held.keys()].filter((k) => !found.has(k)).slice(0, 500) : [];
    return { ...out, counts, kinds, slowest: timed.sort((a, b) => b.ms - a.ms).slice(0, 6), quarantine: { total: held.size, expired: [...held.values()].filter((d) => expired(d, at)).length, missing } };
  }

  function testRow(u, t, at, held, s) {
    const key = `${u.id}::${t.name}`;
    const q = held.get(key) ?? null;
    const sig = s.history.signals(key);
    const parts = t.name.split(SPLIT);
    return {
      key, unit: u.id, unitLabel: u.label, file: t.file, line: t.line, name: parts.at(-1), suite: parts.slice(0, -1), state: stateOf(t.status, q, at), ms: Math.round(t.ms ?? 0),
      tier: u.tier ?? 'unit', runner: u.runner, source: 'live', flaky: !!t.retried || !!sig.flaky, slow: !!sig.slow, isNew: t.status === 'fail' && sig.isNew, failingSince: t.status === 'fail' ? sig.failingSince : null,
      quarantined: q ? { ...q, expired: expired(q, at) } : null, message: first(t.message), kind: 'test',
    };
  }

  /** @returns {any[]} */
  function rowsOf(s, at = Date.now()) {
    const held = quarantine();
    const rows = [];
    for (const u of s.units.values()) {
      const r = s.results.get(u.id);
      if (!r) continue;
      if (r.error) {
        rows.push({
          key: `${u.id}::`, unit: u.id, unitLabel: u.label, file: r.at?.file ?? u.file, line: r.at?.line ?? 1, name: u.label, suite: [], state: 'error', ms: Math.round(r.ms ?? 0), tier: u.tier ?? 'unit', runner: u.runner, source: 'live',
          flaky: false, slow: false, isNew: false, failingSince: null, quarantined: null, message: first(r.at?.message ?? r.error), kind: 'unit',
        });
      }
      for (const t of r.tests) rows.push(testRow(u, t, at, held, s));
    }
    return rows;
  }

  function unitInfo(s, u) {
    const r = s.results.get(u.id);
    return {
      id: u.id, label: u.label, file: u.file, tier: u.tier ?? 'unit', runner: u.runner, auto: u.auto !== false, needs: u.needs ?? [], tags: u.tags ?? [], stale: s.stale.has(u.id), noCoverage: !!r?.noCoverage,
      running: s.running.has(u.id), queued: s.pending.has(u.id), stopped: s.stoppedUnits.has(u.id), note: r?.note ?? null, ran: !!r, unitMs: Math.round(r?.ms ?? 0),
    };
  }

  // The tests the window lists: filtered, sorted and cut to a page here, so only that page is sent.
  function query(params = {}) {
    const s = session;
    if (!s) return { total: 0, shown: 0, all: 0, facets: { state: {}, tier: {}, runner: {} }, groups: [], notRun: [] };
    const result = queryRows(rowsOf(s), params, new Map([...s.units.values()].map((u) => [u.id, unitInfo(s, u)])));
    const q = String(params.q ?? '').trim().toLowerCase();
    // Test files that have not run yet (integration tests wait to be asked) are listed apart.
    result.notRun = params.state ? [] : [...s.units.values()].filter((u) => !s.results.has(u.id) && (!params.tier || (u.tier ?? 'unit') === params.tier) && (!params.runner || u.runner === params.runner) && (!q || u.label.toLowerCase().includes(q)))
      .slice(0, 200).map((u) => unitInfo(s, u));
    return result;
  }

  // How to run it again from a terminal, in the folder of its project.
  function commandFor(unit, test) {
    const own = unit.cwd && unit.file.startsWith(`${unit.cwd}/`) ? unit.file.slice(unit.cwd.length + 1) : unit.file;
    const parts = test && !test.whole ? test.name.split(SPLIT) : [];
    const leaf = parts.at(-1);
    const run = {
      node: `node --test${leaf ? ` --test-name-pattern=${quote(leaf)}` : ''} ${quote(own)}`,
      jest: `npx jest ${quote(own)}${leaf ? ` -t ${quote(leaf)}` : ''}`,
      vitest: `npx vitest run ${quote(own)}${leaf ? ` -t ${quote(leaf)}` : ''}`,
      pytest: `python -m pytest ${quote(own)}${leaf ? ` -k ${quote(leaf)}` : ''}`,
      go: `go test -count=1${unit.tags?.length ? ` -tags=${unit.tags.join(',')}` : ''}${parts.length ? ` -run ${quote(`^${parts[0]}$`)}` : ''} ./${path.posix.relative(unit.cwd || '.', unit.dir || '.')}`,
    }[unit.runner];
    return run ? `${unit.cwd ? `cd ${quote(unit.cwd)} && ` : ''}${run}` : '';
  }

  // Everything about one result: the full message, what the run printed, and what earlier runs said.
  function inspect(key) {
    const s = session;
    if (!s || typeof key !== 'string') return null;
    const at = key.indexOf('::');
    const unit = s.units.get(key.slice(0, at));
    const r = unit && s.results.get(unit.id);
    if (!r) return null;
    const name = key.slice(at + 2);
    const t = name ? r.tests.find((x) => x.name === name) : null;
    if (name && !t) return null;
    const row = rowsOf(s).find((x) => x.key === key);
    return {
      ...row, message: t?.message ?? r.error ?? '', at: t?.at ?? r.at ?? null, output: r.output ?? '', note: r.note ?? null, attempts: t?.retried ? t.retried + 1 : 1, firstFailure: t?.firstFailure ?? '',
      history: s.history.entries(key).map(([when, status, ms]) => ({ when, status, ms })), signals: s.history.signals(key), command: commandFor(unit, t),
      covers: r.depends ? [...r.depends].filter((f) => f !== unit.file).sort().slice(0, 40) : [], unitMs: Math.round(r.ms ?? 0), noCoverage: !!r.noCoverage, ran: new Date(s.finished ?? Date.now()).toISOString(),
    };
  }

  // For the quality gate: null until something has run.
  function summary() {
    const s = session;
    if (!s || !s.results.size) return null;
    const t = tally(s);
    const heavy = [...s.units.values()].filter((u) => !u.auto);
    return { source: 'live', pass: t.pass, fail: t.fail, skip: t.skip, errors: t.errors, quarantined: t.quarantined, flaky: t.flaky, ms: t.ms, integration: heavy.length, integrationRan: heavy.some((u) => s.results.has(u.id)), stale: s.stale.size, busy: s.running.size + s.pending.size, ran: true };
  }

  // The results as a JUnit report. A failure that is set aside is written as skipped, so a pipeline does not stop for it.
  function junit(name) {
    const s = session;
    if (!s) return null;
    const held = quarantine();
    const at = Date.now();
    const suites = [...s.units.values()].filter((u) => s.results.has(u.id)).map((u) => {
      const r = s.results.get(u.id);
      const tests = r.tests.map((t) => {
        const q = held.get(`${u.id}::${t.name}`);
        const parts = t.name.split(SPLIT);
        return { name: parts.at(-1), classname: parts.slice(0, -1).join('.') || u.label, file: t.file, line: t.line, ms: t.ms, status: t.status, message: t.message, quarantined: t.status === 'fail' && q && !expired(q, at) ? REASONS[q.reason] : '' };
      });
      if (r.error) tests.unshift({ name: u.label, classname: u.label, file: u.file, line: 1, ms: r.ms, status: 'fail', message: r.error, quarantined: '' });
      return { name: u.label, file: u.file, ms: r.ms, output: r.output, tests };
    });
    return toJUnit({ name, time: s.finished ?? new Date().toISOString(), suites });
  }

  // Everything the window shows.
  function state() {
    const s = session;
    if (!s) return { on: false };
    const skip = (s.options.exclude ?? []).map(glob);
    const files = {};
    const file = (rel) => (files[rel] ??= { lines: {}, tests: {}, errors: {}, values: {} });
    const t = tally(s);
    const tierLines = { unit: {}, integration: {} }; // tier -> file -> line -> covered
    const units = [...s.units.values()].map((u) => {
      const r = s.results.get(u.id);
      const failing = !!r && (!!r.error || r.tests.some((t) => t.status === 'fail'));
      for (const test of r?.tests ?? []) {
        const at = file(test.file);
        if (at.tests[test.line] !== 'fail') at.tests[test.line] = test.status;
        if (test.status !== 'fail') continue;
        const where = test.at ?? { file: test.file, line: test.line };
        (file(where.file).errors[where.line] ??= []).push(`${test.name}: ${test.message}`);
      }
      if (r?.error) {
        const where = r.at ?? { file: u.file, line: 1 };
        (file(where.file).errors[where.line] ??= []).push(r.at?.message ?? r.error);
      }
      for (const [rel, lines] of Object.entries(r?.coverage ?? {})) {
        if (skip.some((g) => g.test(rel))) continue;
        const at = file(rel);
        const mine = ((tierLines[u.tier === 'integration' ? 'integration' : 'unit'])[rel] ??= {});
        for (const [n, ran] of Object.entries(lines)) {
          mine[n] = mine[n] || ran !== 'u';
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
        id: u.id, label: u.label, file: u.file, runner: u.runner, tags: u.tags ?? [], tier: u.tier ?? 'unit', auto: u.auto !== false, needs: u.needs ?? [], stale: s.stale.has(u.id), noCoverage: !!r?.noCoverage, ms: r?.ms,
        running: s.running.has(u.id), queued: s.pending.has(u.id), ran: !!r, error: r?.error ?? null, note: r?.note ?? null, at: r?.at ?? null,
        counts: t.counts.get(u.id), stopped: s.stoppedUnits.has(u.id), retried: !!r?.tests.some((x) => x.retried),
      };
    });
    for (const [rel, lines] of s.unloaded) {
      if (files[rel] || skip.some((g) => g.test(rel))) continue;
      const at = file(rel);
      for (const n of lines) at.lines[n] = 'uncovered';
    }
    // A Go package whose own tests did not run has no figure: 0% would claim nothing is tested.
    const unknown = new Set([...s.units.values()].filter((u) => {
      const r = s.results.get(u.id);
      return u.lang === 'go' && u.tier !== 'integration' && !!r?.error && !r.tests.length;
    }).map((u) => u.dir));
    const total = { hit: 0, lines: 0 };
    for (const [rel, at] of Object.entries(files)) {
      const all = Object.values(at.lines);
      if (!all.length || !isSource(rel) || (rel.endsWith('.go') && unknown.has(dirOf(rel)))) continue;
      at.hit = all.filter((v) => v !== 'uncovered').length;
      at.total = all.length;
      at.covered = Math.floor((at.hit / at.total) * 100);
      total.hit += at.hit;
      total.lines += at.total;
    }
    s.tierLines = tierLines;
    // Each kind of test against the same lines, so "unit 70%, integration 40%" can be told apart.
    const tiers = {};
    for (const tier of ['unit', 'integration']) {
      tiers[tier] = { hit: 0, lines: 0, ran: [...s.units.values()].some((u) => (u.tier ?? 'unit') === tier && s.results.has(u.id)) };
      for (const [rel, at] of Object.entries(files)) {
        if (at.total === undefined) continue;
        tiers[tier].lines += at.total;
        tiers[tier].hit += Object.keys(at.lines).filter((n) => tierLines[tier][rel]?.[n]).length;
      }
    }
    return {
      on: true, root: s.root, total, tiers, integration: [...s.units.values()].filter((u) => !u.auto).length,
      stale: [...s.stale], integrationRunning: [...s.running.keys()].some((k) => s.units.get(k)?.tier === 'integration'), paused: s.paused, busy: s.running.size + s.pending.size, message: s.message, units, files,
      summary: { pass: t.pass, fail: t.fail, skip: t.skip, errors: t.errors, quarantined: t.quarantined },
      // What the window's header and trend need; the tests themselves are asked for, a page at a time.
      figures: { tests: t.total, ms: t.ms, flaky: t.flaky, slow: t.slow, slowest: t.slowest }, kinds: t.kinds, quarantine: t.quarantine, finished: s.finished, points: s.history.points().slice(-90), retries: s.options.retries ?? 0,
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

  // Which lines each kind of test covered, for combining with other sources. Not sent to the window.
  const detail = () => (session?.tierLines ? { tierLines: session.tierLines } : null);

  return { start, stop, update, runAll, runIntegration, run, cancel, pause, state, query, inspect, summary, junit, detail, dispose, touch: () => publish() };
}

module.exports = { createLiveTests, isSource };
