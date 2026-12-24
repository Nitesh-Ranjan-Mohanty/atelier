'use strict';
// What is known about tests beyond one run: JUnit reports, history and its signals, quarantine, and the list the window shows.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { parseJUnit, toJUnit } = require('../src/main/livetests/junit');
const { createHistory, signals } = require('../src/main/livetests/history');
const quarantine = require('../src/main/livetests/quarantine');
const { query } = require('../src/main/livetests/query');

const tmp = (t) => fs.mkdtemp(path.join(os.tmpdir(), 'atelier-tr-')).then(async (dir) => { t.after(() => fs.rm(dir, { recursive: true, force: true })); return fs.realpath(dir); });

// ---- JUnit ----
const SUREFIRE = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE testsuites [<!ENTITY x "never expanded">]>
<testsuites>
  <testsuite name="com.acme.FooTest" tests="4" failures="1" errors="1" skipped="1" time="1.5" timestamp="2026-01-02T03:04:05">
    <properties><property name="a" value="b"/></properties>
    <testcase classname="com.acme.FooTest" name="adds" time="0.012"/>
    <testcase classname="com.acme.FooTest" name="breaks" time="0.5" file="src/Foo.java" line="12">
      <failure message="expected &lt;1&gt; but was &lt;2&gt;" type="AssertionError"><![CDATA[at Foo.java:12 <here>]]></failure>
      <system-out>said &amp; done</system-out>
    </testcase>
    <testcase classname="com.acme.FooTest" name="explodes" time="0.1"><error message="boom">stack</error></testcase>
    <testcase classname="com.acme.FooTest" name="later"><skipped message="not yet"/></testcase>
    <system-out>suite log</system-out>
  </testsuite>
  <testsuite name="nested">
    <testsuite name="inner"><testcase name="deep" classname="n.inner"/></testsuite>
  </testsuite>
</testsuites>`;

test('a JUnit report is read: results, messages, entities, CDATA, nesting', () => {
  const { suites } = parseJUnit(SUREFIRE);
  assert.deepStrictEqual(suites.map((s) => s.name), ['com.acme.FooTest', 'nested', 'inner']);
  const foo = suites[0];
  assert.strictEqual(foo.ms, 1500);
  assert.strictEqual(foo.output, 'suite log');
  assert.deepStrictEqual(foo.tests.map((t) => t.status), ['pass', 'fail', 'fail', 'skip']);
  const breaks = foo.tests[1];
  assert.match(breaks.message, /expected <1> but was <2>/);
  assert.match(breaks.message, /at Foo\.java:12 <here>/);
  assert.strictEqual(breaks.output, 'said & done');
  assert.strictEqual(breaks.file, 'src/Foo.java');
  assert.strictEqual(breaks.line, 12);
  assert.strictEqual(breaks.ms, 500);
  assert.strictEqual(foo.tests[2].error, true);
  assert.strictEqual(foo.tests[3].message, 'not yet');
  assert.strictEqual(suites[2].tests[0].name, 'deep');
});

test('something that is not a JUnit report is refused, and a single suite is accepted', () => {
  assert.throws(() => parseJUnit('<coverage/>'), /not a JUnit report/);
  assert.throws(() => parseJUnit('hello'), /not a JUnit report/);
  assert.strictEqual(parseJUnit('<testsuite name="s"><testcase name="a"/></testsuite>').suites[0].tests.length, 1);
  assert.throws(() => parseJUnit(`${'<testsuite>'.repeat(200)}`), /nested too deeply/);
});

test('numeric entities become characters, and impossible ones are dropped', () => {
  const { suites } = parseJUnit('<testsuite name="a&#38;b&#x41;&#0;&#xD800;"/>');
  assert.strictEqual(suites[0].name, 'a&bA');
});

test('results are written as JUnit, with quarantined failures as skipped and invalid characters removed', () => {
  const xml = toJUnit({
    name: 'proj', time: '2026-01-01T00:00:00.000Z',
    suites: [{ name: 'a.test.js', file: 'a.test.js', ms: 20, output: 'log\u0000 line', tests: [
      { name: 'ok', status: 'pass', ms: 5 },
      { name: 'bad <one>', status: 'fail', ms: 7, message: 'expected "x"\nmore', file: 'a.test.js', line: 4 },
      { name: 'set aside', status: 'fail', ms: 1, message: 'nope', quarantined: 'Flaky' },
      { name: 'later', status: 'skip', ms: 0 },
    ] }],
  });
  assert.match(xml, /<testsuites name="proj" tests="4" failures="1" errors="0" skipped="2"/);
  assert.match(xml, /name="bad &#60;one&#62;"/);
  assert.match(xml, /<skipped message="Quarantined: Flaky"\/>/);
  assert.doesNotMatch(xml, /\u0000/);
  // What was written can be read back.
  const back = parseJUnit(xml).suites[0];
  assert.deepStrictEqual(back.tests.map((t) => t.status), ['pass', 'fail', 'skip', 'skip']);
  assert.strictEqual(back.tests[1].name, 'bad <one>');
  assert.match(back.tests[1].message, /expected "x"/);
  assert.strictEqual(back.tests[1].line, 4);
});

// ---- history and signals ----
const at = (t, s, ms, stamp = 'a') => [t, s, ms, stamp];

test('a test that both passed and failed on the same code is flaky; a change of code is not', () => {
  assert.deepStrictEqual(signals([at(1, 'p', 10), at(2, 'f', 10), at(3, 'p', 10)]).flaky, { passes: 2, fails: 1 });
  assert.strictEqual(signals([at(1, 'p', 10, 'a'), at(2, 'f', 10, 'b')]).flaky, null, 'the code changed in between');
  assert.strictEqual(signals([at(1, 'p', 10, ''), at(2, 'f', 10, '')]).flaky, null, 'without a stamp nothing is claimed');
  assert.strictEqual(signals([at(1, 'p', 10), at(2, 's', 0), at(3, 'p', 10)]).flaky, null);
});

test('a failure knows since when, and whether it is new', () => {
  const s = signals([at(1, 'p', 10), at(5, 'f', 10, 'b'), at(9, 'f', 10, 'c')]);
  assert.strictEqual(s.failingSince, 5);
  assert.strictEqual(s.failingRuns, 2);
  assert.strictEqual(s.isNew, false);
  const fresh = signals([at(1, 'p', 10), at(5, 'f', 10, 'b')]);
  assert.strictEqual(fresh.isNew, true);
  assert.strictEqual(signals([at(1, 'f', 10)]).isNew, false, 'a first run has nothing before it');
  assert.strictEqual(signals([at(1, 'f', 10), at(2, 'p', 10, 'b')]).failingSince, null);
  assert.strictEqual(signals(undefined).runs, 0);
});

test('a test that got much slower is told apart from one that is simply slow', () => {
  const steady = signals([at(1, 'p', 900, 'a'), at(2, 'p', 910, 'b'), at(3, 'p', 905, 'c'), at(4, 'p', 920, 'd')]);
  assert.strictEqual(steady.slow, null);
  const worse = signals([at(1, 'p', 100, 'a'), at(2, 'p', 110, 'b'), at(3, 'p', 105, 'c'), at(4, 'p', 900, 'd')]);
  assert.deepStrictEqual(worse.slow, { from: 105, to: 900 });
  assert.strictEqual(signals([at(1, 'p', 10, 'a'), at(2, 'p', 60, 'b'), at(3, 'p', 20, 'c'), at(4, 'p', 200, 'd')]).slow, null, 'a small change is noise');
  assert.ok(worse.p95 >= worse.p50);
});

test('history keeps the last outcomes, folds repeats, survives a restart and forgets what is gone', async (t) => {
  const dir = await tmp(t);
  const file = path.join(dir, 'h.json');
  let clock = 1000;
  const h = createHistory({ file, now: () => clock });
  await h.load();
  for (let i = 0; i < 40; i++) { clock += 10; h.note('k', i % 2 ? 'pass' : 'fail', 5, `s${i}`); }
  assert.strictEqual(h.entries('k').length, 15);
  clock += 10;
  h.note('k', 'pass', 9, 's39');
  assert.strictEqual(h.entries('k').length, 15, 'the same outcome on the same code only refreshes the last one');
  assert.strictEqual(h.entries('k').at(-1)[2], 9);
  h.note('gone', 'pass', 1, 'x');
  h.addPoint({ time: '2026-01-01T10:00:00.000Z', rev: 'r1', branch: 'main', pass: 3, fail: 0 });
  h.addPoint({ time: '2026-01-01T11:00:00.000Z', rev: 'r1', branch: 'main', pass: 4, fail: 0 });
  assert.strictEqual(h.points().length, 1, 'one point for a commit and day');
  await h.flush();
  const again = createHistory({ file, now: () => clock });
  await again.load();
  assert.strictEqual(again.entries('k').length, 15);
  assert.strictEqual(again.points()[0].pass, 4);
  clock += 40 * 24 * 3600 * 1000;
  again.prune(new Set(['k']));
  assert.strictEqual(again.entries('gone').length, 0);
  assert.strictEqual(again.entries('k').length, 15, 'a test that still exists is kept');
});

test('a damaged or foreign history file is ignored', async (t) => {
  const dir = await tmp(t);
  const file = path.join(dir, 'h.json');
  await fs.writeFile(file, JSON.stringify({ v: 1, tests: { a: [[1, 'p', 2, 'x'], 'junk', [1, 'q', 2, 'x'], [1, 'pp', 2, 'x']], b: 'no' }, points: [{ nope: 1 }, { time: 't', pass: 1, fail: 0 }] }));
  const h = createHistory({ file });
  await h.load();
  assert.strictEqual(h.entries('a').length, 1);
  assert.strictEqual(h.entries('b').length, 0);
  assert.strictEqual(h.points().length, 1);
  await fs.writeFile(file, '{{{');
  await h.load();
  assert.strictEqual(h.size(), 0);
});

// ---- quarantine ----
test('a quarantine decision needs a reason, ends within 90 days, and anything unknown in a shared file is dropped', () => {
  const now = Date.parse('2026-03-01T00:00:00Z');
  const d = quarantine.make({ name: 'n', reason: 'flaky', comment: ' c ', days: 500 }, 'ann', now);
  assert.strictEqual(d.comment, 'c');
  assert.strictEqual(Date.parse(d.expires) - now, 90 * 24 * 3600 * 1000);
  assert.strictEqual(Date.parse(quarantine.make({ reason: 'defect' }, 'x', now).expires) - now, 30 * 24 * 3600 * 1000);
  assert.throws(() => quarantine.make({ reason: 'because' }, 'x'), /reason/);
  assert.strictEqual(quarantine.expired(d, now), false);
  assert.strictEqual(quarantine.expired(d, now + 91 * 24 * 3600 * 1000), true);

  const map = quarantine.clean({
    'go:pkg::TestA': { reason: 'flaky', comment: 'x'.repeat(900), user: 'u', time: '2026-01-01T00:00:00Z' },
    'bad': { reason: 'nope' },
    'ctl\u0001': { reason: 'flaky' },
    'also': 5,
  });
  assert.deepStrictEqual([...map.keys()], ['go:pkg::TestA']);
  const kept = map.get('go:pkg::TestA');
  assert.strictEqual(kept.comment.length, 500);
  assert.strictEqual(kept.expires, '2026-01-31T00:00:00.000Z', 'without an end date one is made');
  assert.strictEqual(quarantine.clean([1]).size, 0);
});

test('quarantine decisions are kept locally and in the repository, one a line and sorted', async (t) => {
  const dir = await tmp(t);
  const map = new Map([['b', quarantine.make({ reason: 'flaky' }, 'u')], ['a', quarantine.make({ reason: 'defect', comment: 'JIRA-1' }, 'u')]]);
  const local = path.join(dir, 'q', 'x.json');
  await quarantine.writeLocal(local, map);
  assert.deepStrictEqual([...(await quarantine.readLocal(local)).keys()], ['a', 'b']);
  assert.strictEqual((await quarantine.readLocal(path.join(dir, 'missing.json'))).size, 0);
  const root = path.join(dir, 'repo');
  await fs.mkdir(root);
  assert.strictEqual((await quarantine.readShared(root)).size, 0);
  await quarantine.writeShared(root, map);
  const text = await fs.readFile(path.join(root, quarantine.SHARED), 'utf8');
  assert.strictEqual(text.split('\n').filter((l) => l.startsWith('  ')).length, 2);
  assert.ok(text.indexOf('"a"') < text.indexOf('"b"'));
  assert.strictEqual((await quarantine.readShared(root)).get('a').comment, 'JIRA-1');
});

// ---- the list ----
const row = (o) => ({ key: `${o.unit}::${o.name}`, unit: 'u1', unitLabel: 'a.test.js', file: 'a.test.js', line: 1, suite: [], state: 'passed', ms: 1, tier: 'unit', runner: 'node', source: 'live', flaky: false, slow: false, isNew: false, failingSince: null, quarantined: null, message: '', kind: 'test', ...o });
const ROWS = [
  row({ name: 'ok one', line: 3 }),
  row({ name: 'bad', line: 9, state: 'failed', ms: 40 }),
  row({ name: 'wobbly', line: 12, flaky: true, ms: 7 }),
  row({ name: 'later', line: 20, state: 'skipped' }),
  row({ unit: 'u2', unitLabel: 'b_test.go', file: 'b_test.go', name: 'TestSlow', runner: 'go', tier: 'integration', slow: true, ms: 900 }),
  row({ unit: 'u2', unitLabel: 'b_test.go', file: 'b_test.go', name: 'TestSet', runner: 'go', tier: 'integration', state: 'quarantined', ms: 3 }),
  row({ unit: 'u3', unitLabel: 'c.test.js', file: 'c.test.js', name: 'c.test.js', kind: 'unit', state: 'error' }),
];

test('the list puts what needs attention first, grouped by file', () => {
  const r = query(ROWS, {});
  assert.strictEqual(r.total, 7);
  assert.deepStrictEqual(r.groups.map((g) => g.label), ['c.test.js', 'a.test.js', 'b_test.go'], 'a file that could not run, then a failure, then the rest');
  assert.deepStrictEqual(r.groups[1].rows.map((x) => x.name), ['bad', 'wobbly', 'later', 'ok one']);
  assert.strictEqual(r.groups[1].failed, 1);
  assert.strictEqual(r.groups[2].quarantined, 1);
});

test('filters combine, search looks at names and files, and each facet counts what choosing it would give', () => {
  assert.deepStrictEqual(query(ROWS, { state: 'failed' }).groups.flatMap((g) => g.rows.map((x) => x.name)), ['bad']);
  assert.deepStrictEqual(query(ROWS, { state: 'flaky' }).groups[0].rows.map((x) => x.name), ['wobbly']);
  assert.deepStrictEqual(query(ROWS, { state: 'slow' }).groups[0].rows.map((x) => x.name), ['TestSlow']);
  assert.strictEqual(query(ROWS, { tier: 'integration' }).total, 2);
  assert.strictEqual(query(ROWS, { q: 'B_TEST' }).total, 2);
  const r = query(ROWS, { tier: 'integration' });
  assert.strictEqual(r.facets.state.quarantined, 1);
  assert.strictEqual(r.facets.state.failed, undefined, 'failures in the other tier are not counted');
  assert.strictEqual(r.facets.tier.unit, 5, 'the tier facet ignores the tier chosen');
  assert.strictEqual(r.facets.runner.go, 2);
  assert.strictEqual(query(ROWS, { state: 'unknown' }).total, 7, 'an unknown filter is ignored');
});

test('sorting by time and by name, ungrouped, and a page cut by rows', () => {
  const slow = query(ROWS, { sort: 'duration', group: 'none' });
  assert.deepStrictEqual(slow.groups[0].rows.slice(0, 2).map((x) => x.name), ['TestSlow', 'bad']);
  assert.deepStrictEqual(query(ROWS, { sort: 'name', group: 'none' }).groups[0].rows.slice(0, 3).map((x) => x.name), ['bad', 'c.test.js', 'later']);
  const many = Array.from({ length: 500 }, (_v, i) => row({ name: `t${i}`, line: i }));
  const page = query(many, { limit: 50 });
  assert.strictEqual(page.shown, 50);
  assert.strictEqual(page.total, 500);
  assert.strictEqual(page.groups[0].rows.length, 50);
  assert.strictEqual(page.groups[0].total, 500);
  const info = query(ROWS, {}, new Map([['u2', { stale: true }]]));
  assert.strictEqual(info.groups.find((g) => g.unit === 'u2').stale, true);
});

// ---- results other tools wrote ----
const { createCiResults } = require('../src/main/livetests/ci');

test('JUnit files a pipeline left behind are found, matched to project files, and shown beside live results', async (t) => {
  const dir = await tmp(t);
  const write = async (rel, text) => { await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true }); await fs.writeFile(path.join(dir, rel), text); };
  await write('src/calc.test.js', 'x');
  await write('target/surefire-reports/TEST-com.acme.CalcTest.xml', '<testsuite name="com.acme.CalcTest" time="0.5"><testcase classname="com.acme.CalcTest" name="adds" time="0.1"/><testcase classname="com.acme.CalcTest" name="breaks" file="calc.test.js" line="7"><failure message="no">trace</failure></testcase></testsuite>');
  await write('reports/junit-integration.xml', '<testsuites><testsuite name="api"><testcase classname="api.Health" name="ok"/><testcase classname="api.Health" name="ok"/></testsuite></testsuites>');
  await write('reports/junit-broken.xml', '<coverage/>');
  // Written, then the file edited: its line numbers may have moved.
  await new Promise((ok) => setTimeout(ok, 5));
  const old = new Date(Date.now() - 60000);
  await fs.utimes(path.join(dir, 'target/surefire-reports/TEST-com.acme.CalcTest.xml'), old, old);
  const ci = createCiResults({ root: () => dir, list: async () => ['src/calc.test.js'], options: () => ({ enabled: true, patterns: [], tags: [] }) });
  assert.strictEqual(await ci.refresh(true), true);
  const sources = ci.current().sources;
  assert.deepStrictEqual(sources.map((s) => [s.path.split('/').at(-1), s.tests, s.fail, s.error]), [
    ['junit-broken.xml', 0, 0, 'not a JUnit report'],
    ['junit-integration.xml', 2, 0, ''],
    ['TEST-com.acme.CalcTest.xml', 2, 1, ''],
  ]);
  const rows = ci.rows();
  assert.strictEqual(rows.length, 4);
  assert.strictEqual(new Set(rows.map((r) => r.key)).size, 4, 'two tests of the same name stay apart');
  const breaks = rows.find((r) => r.name === 'breaks');
  assert.deepStrictEqual([breaks.state, breaks.file, breaks.line, breaks.message, breaks.source], ['failed', 'src/calc.test.js', 7, 'no', 'ci']);
  assert.strictEqual(rows.find((r) => r.unitLabel === 'api').tier, 'integration', 'a report with "integration" in its name');
  assert.strictEqual(ci.unitInfo().get(breaks.unit).stale, true, 'the project file was written after the report');
  // The same list, filters and decisions work on them.
  const held = new Map([[breaks.key, quarantine.make({ reason: 'defect' }, 'ann')]]);
  const s = ci.summary(held);
  assert.deepStrictEqual([s.pass, s.fail, s.quarantined, s.source], [3, 0, 1, 'ci']);
  assert.strictEqual(query(ci.rows(held), { state: 'quarantined' }).total, 1);
  assert.strictEqual(ci.entry(breaks.key).output, '');
  // Off, or with patterns that match nothing.
  const off = createCiResults({ root: () => dir, list: async () => [], options: () => ({ enabled: false, patterns: [], tags: [] }) });
  await off.refresh(true);
  assert.strictEqual(off.summary(), null);
  const none = createCiResults({ root: () => dir, list: async () => [], options: () => ({ enabled: true, patterns: ['nothing/*.xml'], tags: [] }) });
  await none.refresh(true);
  assert.strictEqual(none.current().found, 0);
});

test('the list and its figures tell unit tests from integration tests', () => {
  const r = query(ROWS, {});
  // Unit files first, integration after, whatever else is sorted on.
  assert.deepStrictEqual(r.groups.map((g) => g.tier), ['unit', 'unit', 'integration']);
  assert.deepStrictEqual(query(ROWS, { sort: 'duration' }).groups.map((g) => g.tier), ['unit', 'unit', 'integration'], 'even the slowest file waits its turn');
  assert.deepStrictEqual(r.tiers.unit, { total: 5, passed: 2, failed: 1, skipped: 1, quarantined: 0, error: 1, files: 2, ms: 50 });
  assert.deepStrictEqual([r.tiers.integration.total, r.tiers.integration.quarantined, r.tiers.integration.files], [2, 1, 1]);
  // The figures follow the filters, like the list.
  assert.strictEqual(query(ROWS, { state: 'failed' }).tiers.integration.total, 0);
});
