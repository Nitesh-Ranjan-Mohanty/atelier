'use strict';
// A live test session beyond one run: the list and detail the window asks for, running chosen files,
// stopping, retries, history, tests set aside, the JUnit report and the figures for the gate.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createLiveTests } = require('../src/main/livetests/engine');
const quarantine = require('../src/main/livetests/quarantine');
const { parseJUnit } = require('../src/main/livetests/junit');
const project = require('../src/main/project');

async function open(t, files, { held = new Map(), ...options } = {}) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-ts-')));
  const root = path.join(dir, 'project');
  for (const [name, text] of Object.entries(files(dir))) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), text);
  }
  const engine = createLiveTests({
    list: (r) => project.list(r, false), dataDir: path.join(dir, 'data', 'live-tests'), storeDir: path.join(dir, 'data', 'quality'), send: () => {}, delay: 20, poll: 100,
    revision: async () => ({ rev: 'abc123', branch: 'main' }), quarantine: () => held,
  });
  t.after(async () => { await engine.stop(); await fs.rm(dir, { recursive: true, force: true }); });
  await engine.start(root, { timeout: 60000, exclude: [], ...options });
  const until = async (check) => {
    const end = Date.now() + 60000;
    for (;;) {
      const s = engine.state();
      if (!s.busy && check(s)) return s;
      if (Date.now() > end) assert.fail(`timed out: ${JSON.stringify(s, null, 1).slice(0, 2000)}`);
      await new Promise((ok) => setTimeout(ok, 30));
    }
  };
  return { engine, root, dir, until };
}

const SRC = 'export const add = (a, b) => a + b;\n';
const HEAD = "import test from 'node:test';\nimport assert from 'node:assert';\nimport { add } from './add.js';\n";
const PROJECT = () => ({
  'package.json': '{ "type": "module" }',
  'add.js': SRC,
  'add.test.js': `${HEAD}test('adds', () => { assert.strictEqual(add(1, 2), 3); });\ntest('breaks', () => { assert.strictEqual(add(1, 2), 4, 'wrong sum'); });\ntest.skip('later', () => {});\nconsole.log('printed by the test');\n`,
  'other.test.js': `${HEAD}test('fine', () => { assert.strictEqual(add(2, 2), 4); });\n`,
});
const rows = (engine, params = {}) => engine.query({ group: 'none', ...params }).groups.flatMap((g) => g.rows);

test('the state is slim: counts for each file, and the tests are asked for', async (t) => {
  const { engine, until } = await open(t, PROJECT);
  const s = await until((x) => x.units.every((u) => u.ran));
  assert.deepStrictEqual(s.summary, { pass: 2, fail: 1, skip: 1, errors: 0, quarantined: 0 });
  assert.ok(s.units.every((u) => u.tests === undefined && u.counts), 'no tests are sent with the state');
  assert.deepStrictEqual(s.units.find((u) => u.file === 'add.test.js').counts, { pass: 1, fail: 1, skip: 1, quarantined: 0, flaky: 0 });
  assert.strictEqual(s.figures.tests, 4);
  // Each kind of test is counted on its own: all of these are unit tests, and there are no integration tests.
  assert.deepStrictEqual([s.kinds.unit.tests, s.kinds.unit.pass, s.kinds.unit.fail, s.kinds.unit.skip, s.kinds.unit.files, s.kinds.unit.ran], [4, 2, 1, 1, 2, 2]);
  assert.deepStrictEqual([s.kinds.integration.files, s.kinds.integration.tests], [0, 0]);
  const list = engine.query({});
  assert.strictEqual(list.total, 4);
  assert.strictEqual(list.groups[0].label, 'add.test.js', 'the file with a failure comes first');
  assert.deepStrictEqual(list.groups[0].rows.map((r) => [r.name, r.state]), [['breaks', 'failed'], ['later', 'skipped'], ['adds', 'passed']]);
  assert.deepStrictEqual(rows(engine, { state: 'failed' }).map((r) => r.name), ['breaks']);
  assert.deepStrictEqual(rows(engine, { q: 'fine' }).map((r) => r.unitLabel), ['other.test.js']);
});

test('tests run below normal priority, so the editor stays usable beside them', { skip: process.platform === 'win32' }, async (t) => {
  const { engine, until } = await open(t, () => ({
    'package.json': '{ "type": "module" }',
    'nice.test.js': "import test from 'node:test';\nimport os from 'node:os';\ntest('p', () => { console.log(`priority ${os.getPriority()}`); });\n",
  }));
  await until((x) => x.units.every((u) => u.ran));
  const [row] = rows(engine);
  const nice = Number(/priority (-?\d+)/.exec(engine.inspect(row.key).output)?.[1]);
  assert.ok(nice > 0, `the test ran at priority ${nice}, where 0 is normal`);
});

test('one result in full: message, where it failed, what the run printed, how to run it again', async (t) => {
  const { engine, until } = await open(t, PROJECT);
  await until((x) => x.units.every((u) => u.ran));
  const key = rows(engine, { state: 'failed' })[0].key;
  const d = engine.inspect(key);
  assert.match(d.message, /wrong sum/);
  assert.deepStrictEqual(d.at, { file: 'add.test.js', line: 5 });
  assert.match(d.output, /printed by the test/);
  assert.match(d.command, /^node --test --test-name-pattern='breaks' 'add\.test\.js'$/);
  assert.deepStrictEqual(d.covers, ['add.js']);
  assert.strictEqual(d.history.length, 1);
  assert.strictEqual(d.history[0].status, 'f');
  assert.strictEqual(engine.inspect('nope::x'), null);
  assert.strictEqual(engine.inspect(`${key}x`), null);
  assert.match(engine.inspect(rows(engine, { q: 'fine' })[0].key).command, /^node --test 'other\.test\.js'$|--test-name-pattern='fine'/);
});

test('chosen files are run again, and so are the ones that failed', async (t) => {
  const { engine, until } = await open(t, PROJECT);
  let s = await until((x) => x.units.every((u) => u.ran));
  const ms = (file) => engine.state().units.find((u) => u.file === file).ms;
  const [before, otherBefore] = [ms('add.test.js'), ms('other.test.js')];
  assert.strictEqual(engine.run({ ids: ['node:add.test.js', 'nope'] }), 1);
  s = await until((x) => ms('add.test.js') !== before);
  assert.strictEqual(ms('other.test.js'), otherBefore, 'the other file was left alone');
  const failedBefore = ms('add.test.js');
  assert.strictEqual(engine.run({ failed: true }), 1, 'only the file with a failure');
  await until(() => ms('add.test.js') !== failedBefore);
  assert.strictEqual(engine.run({ ids: [] }), 0);
});

test('stopping drops what waits and marks what was running as stopped', async (t) => {
  const { engine } = await open(t, () => ({
    'package.json': '{ "type": "module" }',
    'slow.test.js': "import test from 'node:test';\ntest('slow', async () => { await new Promise((ok) => setTimeout(ok, 30000)); });\n",
  }));
  // Not "until": that waits for the run to end, which is the point of stopping it.
  const unit = () => engine.state().units[0];
  const wait = async (check) => { for (let i = 0; i < 400 && !check(); i++) await new Promise((ok) => setTimeout(ok, 25)); assert.ok(check(), JSON.stringify(unit())); };
  await wait(() => unit()?.running);
  assert.strictEqual(engine.cancel(), 1);
  await wait(() => !unit().running);
  assert.strictEqual(unit().stopped, true);
  assert.strictEqual(unit().ran, false, 'a stopped run leaves no result');
  assert.strictEqual(engine.cancel(), 0);
  // Asking again starts it, and the mark goes when it has a result.
  engine.run({ ids: ['node:slow.test.js'] });
  await wait(() => unit().running || unit().queued);
  assert.strictEqual(engine.cancel(['node:slow.test.js']), 1);
  await wait(() => !unit().running && !unit().queued);
});

test('a test that fails and then passes is reported as passed, and flaky, when retries are allowed', async (t) => {
  const flag = (dir) => path.join(dir, 'count.txt');
  const files = (dir) => ({
    'package.json': '{ "type": "module" }',
    'add.js': SRC,
    'flip.test.js': `import test from 'node:test';\nimport assert from 'node:assert';\nimport fs from 'node:fs';\nimport { add } from './add.js';\ntest('flips', () => {\n  const f = ${JSON.stringify(flag(dir))};\n  const n = fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0;\n  fs.writeFileSync(f, String(n + 1));\n  assert.ok(n >= 1 && add(1, 1) === 2, 'first time');\n});\n`,
  });
  const { engine, dir, until } = await open(t, files, { retries: 1 });
  const s = await until((x) => x.units.every((u) => u.ran));
  assert.deepStrictEqual(s.summary, { pass: 1, fail: 0, skip: 0, errors: 0, quarantined: 0 });
  assert.strictEqual(s.figures.flaky, 1);
  const row = rows(engine)[0];
  assert.strictEqual(row.state, 'passed');
  assert.strictEqual(row.flaky, true);
  const d = engine.inspect(row.key);
  assert.match(d.firstFailure, /first time/);
  assert.strictEqual(d.attempts, 2);
  assert.deepStrictEqual(d.history.map((h) => h.status), ['f', 'p'], 'it did both on the same code');
  assert.deepStrictEqual(d.signals.flaky, { passes: 1, fails: 1 });
  assert.strictEqual(await fs.readFile(flag(dir), 'utf8'), '2');

  // Without retries the same file fails.
  const second = await open(t, files, { retries: 0 });
  const bad = await second.until((x) => x.units.every((u) => u.ran));
  assert.strictEqual(bad.summary.fail, 1);
  assert.strictEqual(bad.figures.flaky, 0);
});

test('history is kept for the folder, and what is typed but not saved is not history', async (t) => {
  const { engine, dir, until } = await open(t, PROJECT);
  await until((x) => x.units.every((u) => u.ran) && x.points.length);
  const key = rows(engine, { q: 'adds' })[0].key;
  assert.strictEqual(engine.inspect(key).history.length, 1);
  assert.strictEqual(engine.state().points[0].rev, 'abc123');
  assert.strictEqual(engine.state().points[0].fail, 1);
  // The same test, now failing in an unsaved edit.
  await engine.update('add.js', 'export const add = (a, b) => a - b;\n');
  await until((x) => x.summary.fail === 3);
  assert.strictEqual(engine.inspect(key).history.length, 1, 'nothing was recorded for the unsaved edit');
  assert.strictEqual(engine.state().points.length, 1);
  await engine.update('add.js', null);
  await until((x) => x.summary.fail === 1);
  await engine.stop();
  const saved = JSON.parse(await fs.readFile((await fs.readdir(path.join(dir, 'data', 'quality'))).map((f) => path.join(dir, 'data', 'quality', f))[0], 'utf8'));
  assert.ok(Object.keys(saved.tests).some((k) => k.endsWith('::adds')));
  assert.strictEqual(saved.points.length, 1);
});

test('a failing test that is set aside no longer counts as failing, until the decision ends', async (t) => {
  const held = new Map();
  const { engine, until } = await open(t, PROJECT, { held });
  await until((x) => x.units.every((u) => u.ran));
  const key = rows(engine, { state: 'failed' })[0].key;
  assert.strictEqual(engine.summary().fail, 1);
  held.set(key, quarantine.make({ reason: 'flaky', comment: 'tracked in JIRA-1' }, 'ann'));
  let s = engine.state();
  assert.deepStrictEqual(s.summary, { pass: 2, fail: 0, skip: 1, errors: 0, quarantined: 1 });
  assert.strictEqual(rows(engine, { state: 'quarantined' })[0].quarantined.reason, 'flaky');
  assert.strictEqual(engine.summary().fail, 0);
  assert.strictEqual(engine.summary().quarantined, 1);
  assert.deepStrictEqual(s.quarantine, { total: 1, expired: 0, missing: [] });
  // It still runs: the report keeps it, written as skipped so a pipeline does not stop.
  const xml = parseJUnit(engine.junit('p'));
  const suite = xml.suites.find((x) => x.name === 'add.test.js');
  assert.deepStrictEqual(suite.tests.map((x) => [x.name, x.status]), [['adds', 'pass'], ['breaks', 'skip'], ['later', 'skip']]);
  assert.match(suite.tests[1].message, /Quarantined: Flaky/);
  // The end date passed.
  held.set(key, { ...held.get(key), expires: new Date(Date.now() - 1000).toISOString() });
  s = engine.state();
  assert.strictEqual(s.summary.fail, 1);
  assert.strictEqual(s.quarantine.expired, 1);
  // A decision about a test that is gone can be cleaned up.
  held.set('node:gone.test.js::old', quarantine.make({ reason: 'obsolete' }, 'ann'));
  assert.deepStrictEqual(engine.state().quarantine.missing, ['node:gone.test.js::old']);
});

test('the figures for the gate say nothing until a test has run, and a file that cannot run is an error', async (t) => {
  const { engine, until } = await open(t, () => ({
    'package.json': '{ "type": "module" }',
    'slow.test.js': "import test from 'node:test';\ntest('slow', async () => { await new Promise((ok) => setTimeout(ok, 30000)); });\n",
    'broken.test.js': "import test from 'node:test';\nimport './missing.js';\ntest('x', () => {});\n",
  }), { timeout: 2500 });
  assert.strictEqual(engine.summary(), null);
  await until((x) => x.units.every((u) => u.ran));
  const g = engine.summary();
  assert.strictEqual(g.errors, 1, 'the file that never ended');
  assert.strictEqual(g.fail, 1, 'the file that could not load fails as a whole');
  assert.strictEqual(g.source, 'live');
  const slow = rows(engine, { state: 'error' })[0];
  assert.deepStrictEqual([slow.kind, slow.state, slow.unitLabel], ['unit', 'error', 'slow.test.js']);
  assert.match(engine.inspect(slow.key).message, /Stopped after/);
  assert.match(rows(engine, { state: 'failed' })[0].message, /missing\.js|Cannot find/);
  await engine.stop();
  assert.strictEqual(engine.summary(), null);
  assert.strictEqual(engine.query({}).total, 0);
});
