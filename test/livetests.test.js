'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createLiveTests } = require('../src/main/livetests/engine');
const { syntaxError, instrument, points } = require('../src/main/livetests/analyze');
const { fromGoProfile } = require('../src/main/livetests/coverage');
const { discover } = require('../src/main/livetests/discover');
const project = require('../src/main/project');

async function fixture(files) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-lt-')));
  const root = path.join(dir, 'project');
  for (const [name, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), text);
  }
  await fs.mkdir(root, { recursive: true });
  return { dir, root };
}

// Starts a session and gives a way to wait for it to settle on something.
async function session(t, files, options = {}) {
  const { dir, root } = await fixture(files);
  const engine = createLiveTests({ list: (r) => project.list(r, false), dataDir: path.join(dir, 'data'), send: () => {}, delay: 20, poll: 100 });
  t.after(async () => { await engine.stop(); await fs.rm(dir, { recursive: true, force: true }); });
  await engine.start(root, { timeout: 60000, exclude: [], ...options });
  const until = async (check) => {
    const end = Date.now() + 90000;
    for (;;) {
      const s = engine.state();
      if (!s.busy && check(s)) return s;
      if (Date.now() > end) assert.fail(`timed out: ${JSON.stringify(s, null, 1).slice(0, 3000)}`);
      await new Promise((ok) => setTimeout(ok, 50));
    }
  };
  return { engine, root, dir, until };
}

const MATH = `export function sign(n) {
  if (n > 0) {
    return 'plus';
  }
  return 'minus';
}
export const unused = () => {
  return 1;
};
`;
const JS_PROJECT = {
  'package.json': '{ "type": "module" }',
  'math.js': MATH,
  'other.js': 'export const other = 1;\n',
  'math.test.js': `import test from 'node:test';
import assert from 'node:assert';
import { sign } from './math.js';
test('positive', () => {
  assert.strictEqual(sign(1), 'plus');
});
`,
  'other.test.js': `import test from 'node:test';
import assert from 'node:assert';
import { other } from './other.js';
test('other', () => assert.strictEqual(other, 1));
`,
};

test('runs tests, maps coverage and follows unsaved edits', async (t) => {
  const { engine, root, until } = await session(t, JS_PROJECT);
  let s = await until((x) => x.summary.pass === 2);
  assert.deepStrictEqual(s.files['math.js'].lines, { 2: 'pass', 3: 'pass', 5: 'uncovered', 7: 'pass', 8: 'uncovered' });
  assert.strictEqual(s.files['math.test.js'].tests[4], 'pass');
  assert.strictEqual(s.files['math.js'].covered, 60);
  assert.strictEqual(s.files['math.test.js'].covered, undefined, 'tests are not counted');

  const other = () => engine.state().units.find((u) => u.file === 'other.test.js').ms;
  const before = other();
  await engine.update('math.js', MATH.replace("'plus'", "'PLUS'"));
  s = await until((x) => x.summary.fail === 1);
  assert.match(s.files['math.test.js'].errors[5][0], /positive/);
  assert.strictEqual(s.files['math.js'].lines[3], 'fail');
  assert.strictEqual(other(), before, 'a test that does not use the file is not run again');
  assert.strictEqual(await fs.readFile(path.join(root, 'math.js'), 'utf8'), MATH, 'the real file is untouched');

  await engine.update('math.js', 'export function sign( {');
  assert.strictEqual(engine.state().waiting[0].file, 'math.js');
  assert.strictEqual(engine.state().summary.fail, 1, 'half-typed code keeps the last results');

  await engine.update('math.js', null);
  await until((x) => x.summary.pass === 2 && !x.summary.fail && !x.waiting.length);
});

test('notices changes on disk, new tests and files that cannot load', async (t) => {
  const { root, until } = await session(t, JS_PROJECT);
  await until((x) => x.summary.pass === 2);
  await fs.writeFile(path.join(root, 'more.test.js'), "import test from 'node:test';\ntest('more', () => {});\n");
  await until((x) => x.summary.pass === 3);
  await fs.mkdir(path.join(root, 'lib'));
  await fs.writeFile(path.join(root, 'lib', 'lonely.js'), 'export const lonely = 1;\n');
  await until((x) => x.files['lib/lonely.js']?.covered === 0);
  await fs.writeFile(path.join(root, 'other.js'), 'export const another = 1;\n');
  const s = await until((x) => x.summary.fail + x.summary.errors > 0);
  assert.match(JSON.stringify(s.units), /other/);
});

test('shows values, TypeScript included', async (t) => {
  const { until } = await session(t, {
    'package.json': '{ "type": "module" }',
    'sum.ts': 'export const sum = (a: number, b: number): number => {\n  const total: number = a + b; //?\n  total * 10 //?\n  return total; //?\n};\n',
    'sum.test.ts': "import test from 'node:test';\nimport { sum } from './sum.ts';\ntest('sum', () => { sum(2, 3); });\n",
  });
  const s = await until((x) => x.summary.pass === 1);
  assert.deepStrictEqual(s.files['sum.ts'].values, { 2: ['5'], 3: ['50'], 4: ['5'] });
  assert.deepStrictEqual(s.files['sum.ts'].lines, { 1: 'pass', 2: 'pass', 3: 'pass', 4: 'pass' }, 'the probe is not counted as code');
});

test('a test that never ends is stopped, and stopping removes the copy', async (t) => {
  const { engine, dir, until } = await session(t, {
    'hang.test.js': "require('node:test')('hang', () => { for (;;); });\n",
  }, { timeout: 2000 });
  const s = await until((x) => x.units[0].ran);
  assert.match(s.units[0].error, /Stopped after 2 seconds/);
  await engine.stop();
  assert.deepStrictEqual(await fs.readdir(path.join(dir, 'data')), []);
});

test('Go packages', { skip: require('node:child_process').spawnSync('go', ['version']).status !== 0 && 'no Go' }, async (t) => {
  const calc = 'package calc\n\nfunc Add(a, b int) int {\n\treturn a + b\n}\n\nfunc Unused() int {\n\treturn 1\n}\n';
  const { engine, until } = await session(t, {
    'go.mod': 'module example.com/calc\n\ngo 1.22\n',
    'calc.go': calc,
    'calc_test.go': 'package calc\n\nimport "testing"\n\nfunc TestAdd(t *testing.T) {\n\tif got := Add(1, 2); got != 3 {\n\t\tt.Errorf("got %d", got)\n\t}\n}\n',
  });
  let s = await until((x) => x.summary.pass === 1);
  assert.strictEqual(s.files['calc.go'].lines[4], 'pass');
  assert.strictEqual(s.files['calc.go'].lines[8], 'uncovered');
  await engine.update('calc.go', calc.replace('a + b', 'a - b'));
  s = await until((x) => x.summary.fail === 1);
  assert.match(s.files['calc_test.go'].errors[7][0], /got -1/);
  await engine.update('calc.go', calc.replace('a + b', 'a + missing'));
  s = await until((x) => x.summary.errors === 1);
  assert.match(s.files['calc.go'].errors[4][0], /undefined: missing/);
});

test('which files are tests, and what runs them', async (t) => {
  const { dir, root } = await fixture({
    'package.json': '{ "devDependencies": { "vitest": "1" } }',
    'a.test.ts': "import { it } from 'vitest';",
    'b.test.js': "require('node:test');",
    'e2e/c.spec.ts': "import { test } from '@playwright/test';",
    'skip/d.test.js': "require('node:test');",
    'plain.js': '',
  });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const found = await discover(root, await project.list(root, false), ['skip/**']);
  assert.deepStrictEqual(found.units.map((u) => u.id), ['node:b.test.js']);
  assert.match(found.unsupported[0], /vitest is not installed/);
});

test('reading source', () => {
  assert.strictEqual(syntaxError('a.ts', 'const a: number = 1;'), null);
  assert.strictEqual(syntaxError('a.ts', 'const = ;').line, 1);
  assert.strictEqual(syntaxError('a.go', 'func ('), null);
  assert.strictEqual(instrument('a.js', 'const a = 1;\n'), 'const a = 1;\n');
  assert.match(instrument('a.js', 'foo(); //?\n'), /^;__atelierProbe\(1,foo\(\)\); \/\/\?\n/);
  assert.deepStrictEqual(points('a.ts', 'interface A {}\nconst a = 1;\n').map((p) => p.line), [2]);
  assert.deepStrictEqual(fromGoProfile('mode: set\nm/a.go:3.14,5.2 1 1\n'), { 'm/a.go': { 3: 'c', 4: 'c' } });
});
