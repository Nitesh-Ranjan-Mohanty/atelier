'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { parse } = require('../src/main/coverage/formats');
const { createReports, fromSonar, mapper } = require('../src/main/coverage/reports');
const { combine } = require('../src/main/coverage/combine');

test('every report format reads the same way', () => {
  const lines = (files) => Object.fromEntries(Object.entries(files).map(([f, l]) => [f, Object.entries(l).map(([n, ran]) => `${n}${ran ? '+' : '-'}`).join(' ')]));
  const go = parse('mode: set\nexample.com/m/pkg/a.go:3.14,5.2 1 1\nexample.com/m/pkg/a.go:7.2,8.2 1 0\n');
  assert.deepStrictEqual([go.format, lines(go.files)], ['go', { 'example.com/m/pkg/a.go': '3+ 4+ 7-' }]);
  const lcov = parse('TN:\nSF:src/a.ts\nDA:1,3\nDA:2,0\nend_of_record\nSF:src/b.ts\nDA:5,1\nend_of_record\n');
  assert.deepStrictEqual([lcov.format, lines(lcov.files)], ['lcov', { 'src/a.ts': '1+ 2-', 'src/b.ts': '5+' }]);
  const ist = parse(JSON.stringify({ '/w/src/a.js': { path: '/w/src/a.js', statementMap: { 0: { start: { line: 2 } }, 1: { start: { line: 4 } } }, s: { 0: 1, 1: 0 } } }));
  assert.deepStrictEqual([ist.format, lines(ist.files)], ['istanbul', { '/w/src/a.js': '2+ 4-' }]);
  const cob = parse('<?xml version="1.0"?><coverage version="5"><packages><package><classes><class name="a" filename="pkg/a.py"><lines><line number="1" hits="2"/><line hits="0" number="2"/></lines></class><class name="a.inner" filename="pkg/a.py"><lines><line number="2" hits="1"/></lines></class></classes></package></packages></coverage>');
  assert.deepStrictEqual([cob.format, lines(cob.files)], ['cobertura', { 'pkg/a.py': '1+ 2+' }], 'inner classes of one file are merged');
  const jac = parse('<?xml version="1.0"?><!DOCTYPE report SYSTEM "report.dtd"><report name="x"><package name="com/acme"><sourcefile name="A.java"><line nr="3" mi="0" ci="2"/><line nr="4" mi="1" ci="0"/></sourcefile></package></report>');
  assert.deepStrictEqual([jac.format, lines(jac.files)], ['jacoco', { 'com/acme/A.java': '3+ 4-' }]);
  assert.throws(() => parse('hello'), /not a coverage report/);
  assert.throws(() => parse('{ "a": '), /JSON/);
  // Entities are never expanded, and odd input is just ignored.
  assert.deepStrictEqual(Object.keys(parse('<!DOCTYPE c [<!ENTITY x SYSTEM "file:///etc/passwd">]><coverage><class filename="&x;"><line number="1" hits="1"/></class></coverage>').files), ['&x;']);
});

test('report paths are matched to the project by how they end', () => {
  const map = mapper(['internal/a.go', 'web/src/a.ts', 'web/src/util/a.ts', 'src/main/java/com/acme/A.java', 'pkg/a.py', 'other/pkg/a.py']);
  assert.strictEqual(map('example.com/m/internal/a.go'), 'internal/a.go', 'a module path');
  assert.strictEqual(map('/home/ci/build/web/src/a.ts'), 'web/src/a.ts', 'an absolute path from another machine');
  assert.strictEqual(map('src/a.ts'), 'web/src/a.ts', 'relative to a sub-project');
  assert.strictEqual(map('C:\\build\\web\\src\\util\\a.ts'), 'web/src/util/a.ts', 'Windows paths');
  assert.strictEqual(map('com/acme/A.java'), 'src/main/java/com/acme/A.java');
  assert.strictEqual(map('a.py'), null, 'two files could be meant, so none is guessed');
  assert.strictEqual(map('nothing/here.go'), null);
  assert.deepStrictEqual(fromSonar('sonar.go.coverage.reportPaths=coverage.out,**/cover.out\nsonar.javascript.lcov.reportPaths=web/lcov.info\n# sonar.x.coverage.reportPaths=no\nsonar.sources=src\n'), ['coverage.out', '**/cover.out', 'web/lcov.info']);
});

async function project(files) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ce-cov-'));
  const root = path.join(dir, 'p');
  for (const [name, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), text);
  }
  return { dir, root };
}

test('reports are found by name, split by kind, and ignored for files edited since', async (t) => {
  const { dir, root } = await project({
    'internal/a.go': 'package a\n', 'internal/b.go': 'package a\n', 'web/app.ts': 'x\n', '.gitignore': 'coverage*\n',
    'coverage-unit.out': 'mode: set\nm/internal/a.go:1.1,2.2 1 1\nm/internal/b.go:1.1,2.2 1 0\n',
    'coverage-functional.out': 'mode: set\nm/internal/b.go:1.1,2.2 1 1\n',
    'web/coverage/lcov.info': 'SF:app.ts\nDA:1,1\nend_of_record\n',
    'node_modules/x/lcov.info': 'SF:ignored\nDA:1,1\n', 'notes/coverage.txt': 'nope',
  });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const list = async () => ['internal/a.go', 'internal/b.go', 'web/app.ts'];
  const reports = createReports({ root: () => root, list, options: () => ({ enabled: true, patterns: [], tags: ['integration', 'functional'], useSonar: true }) });
  await reports.refresh(true);
  const r = reports.current();
  assert.deepStrictEqual(r.sources.map((s) => [s.path, s.tier, s.format, s.files]).sort(), [
    ['coverage-functional.out', 'integration', 'go', 1], ['coverage-unit.out', 'unit', 'go', 2], ['web/coverage/lcov.info', 'unit', 'lcov', 1]]);
  assert.deepStrictEqual([r.tiers.unit['internal/a.go'], r.tiers.unit['internal/b.go'], r.tiers.integration['internal/b.go']], [{ 1: true }, { 1: false }, { 1: true }]);

  // The code changes after the reports were written: those lines can no longer be trusted.
  const later = new Date(Date.now() + 60000);
  await fs.utimes(path.join(root, 'internal/a.go'), later, later);
  await reports.refresh(true);
  const after = reports.current();
  assert.strictEqual(after.tiers.unit['internal/a.go'], undefined);
  assert.strictEqual(after.sources.find((s) => s.path === 'coverage-unit.out').changed, 1);

  // Another place, named by the team; and off.
  const chosen = createReports({ root: () => root, list, options: () => ({ enabled: true, patterns: ['web/coverage/*.info'], tags: [], useSonar: false }) });
  await chosen.refresh(true);
  assert.deepStrictEqual(chosen.current().sources.map((s) => s.path), ['web/coverage/lcov.info']);
  const off = createReports({ root: () => root, list, options: () => ({ enabled: false, patterns: [], tags: [], useSonar: true }) });
  await off.refresh(true);
  assert.strictEqual(off.current().found, 0);
});

test('live tests and reports add up, by kind of test', () => {
  const counts = (rel) => rel.endsWith('.go');
  const live = { on: true, busy: 0, files: { 'a.go': { lines: { 1: 'pass', 2: 'uncovered', 3: 'uncovered' }, hit: 1, total: 3 } }, tiers: { unit: { ran: true }, integration: { ran: false } }, stale: [] };
  const detail = { tierLines: { unit: { 'a.go': { 1: true, 2: false, 3: false } }, integration: {} } };
  const reports = { found: 1, sources: [{ path: 'f.out', tier: 'integration', files: 2 }], tiers: { unit: {}, integration: { 'a.go': { 3: true }, 'b.go': { 1: true, 2: false }, 'web/c.ts': { 1: true } } } };
  const out = combine(live, detail, reports, counts);
  assert.deepStrictEqual(out.files['a.go'].lines, { 1: 'pass', 2: 'uncovered', 3: 'pass' });
  assert.deepStrictEqual(out.files['b.go'].lines, { 1: 'pass', 2: 'uncovered' }, 'a file only a report knows');
  assert.strictEqual(out.files['web/c.ts'], undefined, 'files that are not source get no figure');
  assert.deepStrictEqual(out.total, { hit: 3, lines: 5 });
  assert.deepStrictEqual([out.tiers.unit.hit, out.tiers.unit.lines, out.tiers.integration.hit, out.tiers.integration.lines, out.tiers.integration.ran], [1, 5, 2, 5, true]);
  // Reports alone are enough, and nothing at all is nothing.
  assert.strictEqual(combine({ on: false }, null, reports, counts).total.lines, 3);
  assert.strictEqual(combine({ on: false }, null, { found: 0, sources: [], tiers: { unit: {}, integration: {} } }, counts), null);
});
