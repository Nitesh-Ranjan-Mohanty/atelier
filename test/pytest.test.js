'use strict';
// Python tests: found, run with pytest in the project's own environment, and read back with their lines and coverage.
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createLiveTests } = require('../src/main/livetests/engine');
const { discover } = require('../src/main/livetests/discover');
const project = require('../src/main/project');

const PYTHON = process.env.ATELIER_TEST_PYTHON || 'python3';
const has = (module) => spawnSync(PYTHON, ['-c', `import ${module}`], { stdio: 'ignore' }).status === 0;
const PYTEST = has('pytest');

async function fixture(t, files) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-py-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'project');
  for (const [name, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), text);
  }
  return { dir, root };
}

const CALC = 'def add(a, b):\n    return a + b\n\n\ndef unused():\n    return 1\n';
const TESTS = `import pytest
from pkg.calc import add


def test_adds():
    assert add(1, 2) == 3


def test_breaks():
    assert add(1, 2) == 4, "wrong sum"


@pytest.mark.skip(reason="later")
def test_later():
    pass


@pytest.mark.parametrize("a,b", [(1, 1), (2, 2)])
def test_param(a, b):
    assert add(a, b) == a * 2


class TestGroup:
    def test_inside(self):
        assert add(0, 0) == 0
`;
const FILES = { 'pkg/__init__.py': '', 'pkg/calc.py': CALC, 'tests/test_calc.py': TESTS, 'tests/test_integration_db.py': 'def test_db():\n    assert True\n', 'pytest.ini': '[pytest]\n' };

test('python test files are found, with integration ones apart, and an environment without pytest is said so', async (t) => {
  const { root } = await fixture(t, { ...FILES, 'sub/tox.ini': '', 'sub/test_in_sub.py': 'def test_x(): pass\n', 'sub/.venv/bin/python': '', 'conftest.py': '' });
  const { units, unsupported } = await discover(root, await project.list(root, false), [], [], undefined);
  const py = units.filter((u) => u.runner === 'pytest').map((u) => [u.file, u.tier, u.auto, u.cwd]);
  assert.deepStrictEqual(py, [['tests/test_calc.py', 'unit', true, ''], ['tests/test_integration_db.py', 'integration', false, '']]);
  assert.deepStrictEqual(unsupported, ['sub/test_in_sub.py: pytest is not installed in sub/.venv']);
});

test('pytest runs in the shadow copy: results, lines, where it failed, coverage, and the folder is left alone', { skip: !PYTEST }, async (t) => {
  const { dir, root } = await fixture(t, FILES);
  const engine = createLiveTests({ list: (r) => project.list(r, false), dataDir: path.join(dir, 'data', 'live-tests'), storeDir: path.join(dir, 'data', 'quality'), send: () => {}, delay: 20, poll: 100, tools: { node: 'node', go: 'go', python: PYTHON } });
  t.after(async () => { await engine.stop(); });
  await engine.start(root, { timeout: 60000, exclude: [] });
  let s;
  for (let i = 0; i < 600 && !((s = engine.state()).units.length && !s.busy && s.units.filter((u) => u.auto).every((u) => u.ran)); i++) await new Promise((ok) => setTimeout(ok, 50));
  const unit = s.units.find((u) => u.file === 'tests/test_calc.py');
  assert.ok(unit.ran, JSON.stringify(unit));
  assert.strictEqual(unit.error, null);
  assert.deepStrictEqual(unit.counts, { pass: 4, fail: 1, skip: 1, quarantined: 0, flaky: 0 });
  const rows = engine.query({ group: 'none', sort: 'file' }).groups[0].rows;
  assert.deepStrictEqual(rows.map((r) => [r.suite.join('.'), r.name, r.state, r.line]), [
    ['', 'test_adds', 'passed', 5], ['', 'test_breaks', 'failed', 9], ['', 'test_later', 'skipped', 13], ['', 'test_param[1-1]', 'passed', 18], ['', 'test_param[2-2]', 'passed', 18], ['TestGroup', 'test_inside', 'passed', 24],
  ]);
  const d = engine.inspect(rows[1].key);
  assert.match(d.message, /AssertionError: wrong sum/);
  assert.deepStrictEqual(d.at, { file: 'tests/test_calc.py', line: 10 }, 'the line the assertion is on');
  assert.match(d.command, /python -m pytest 'tests\/test_calc\.py' -k 'test_breaks'$/);
  // Lines run by the tests, when pytest-cov is there to measure them.
  if (has('pytest_cov')) {
    const calc = engine.state().files['pkg/calc.py'];
    assert.deepStrictEqual([calc.lines[2], calc.lines[6]], ['fail', 'uncovered'], 'run by a unit with a failure, and not run');
    assert.strictEqual(unit.noCoverage, false);
  } else assert.strictEqual(unit.noCoverage, true);
  // Nothing written beside the tests reached the real folder.
  assert.deepStrictEqual((await fs.readdir(path.join(root, 'tests'))).sort(), ['test_calc.py', 'test_integration_db.py']);
  // A change to the code under test runs it again.
  await fs.writeFile(path.join(root, 'pkg/calc.py'), CALC.replace('a + b', 'a - b'));
  for (let i = 0; i < 600 && !((s = engine.state()).summary.fail === 4 && !s.busy); i++) await new Promise((ok) => setTimeout(ok, 50));
  assert.strictEqual(s.summary.fail, 4, JSON.stringify(s.summary));
});

test('a python file that cannot be collected fails as a whole, with its error', { skip: !PYTEST }, async (t) => {
  const { dir, root } = await fixture(t, { 'tests/test_bad.py': 'import not_a_module_anywhere\n\ndef test_x():\n    pass\n', 'pytest.ini': '[pytest]\n' });
  const engine = createLiveTests({ list: (r) => project.list(r, false), dataDir: path.join(dir, 'data', 'live-tests'), storeDir: path.join(dir, 'data', 'quality'), send: () => {}, delay: 20, poll: 100, tools: { node: 'node', go: 'go', python: PYTHON } });
  t.after(async () => { await engine.stop(); });
  await engine.start(root, { timeout: 60000, exclude: [] });
  let s;
  for (let i = 0; i < 600 && !((s = engine.state()).units.length && !s.busy && s.units[0].ran); i++) await new Promise((ok) => setTimeout(ok, 50));
  const [row] = engine.query({ group: 'none' }).groups[0].rows;
  assert.strictEqual(row.state, 'failed');
  assert.match(engine.inspect(row.key).message, /not_a_module_anywhere/);
});
