'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { BUILTIN, resolve } = require('../src/main/matchers');

const ESC = '\u001b';
const runWith = async (names, root = '/work/app') => {
  const { createRunner } = await import('../src/renderer/matcher.mjs');
  const problems = [];
  const specs = resolve(names, 'test', problems);
  assert.deepStrictEqual(problems, []);
  return (text, skip) => createRunner({ specs, root, skip }).feed(text);
};

test('tsc output becomes problems, in the plain form and the one it prints in a terminal', async () => {
  const run = await runWith('$tsc');
  const got = run("src/a.ts(10,5): error TS2322: Type 'string' is not assignable to type 'number'.\nsrc/b.ts:3:7 - warning TS6133: 'x' is declared but never used.\nnoise here\n");
  assert.deepStrictEqual(got.map((p) => [p.path, p.line, p.col, p.severity, p.code, p.source]), [['src/a.ts', 10, 5, 1, 'TS2322', 'ts'], ['src/b.ts', 3, 7, 2, 'TS6133', 'ts']]);
  assert.match(got[0].message, /not assignable/);
});

test('a report that spans lines (ESLint, rustc) is read as one, with several problems under a file', async () => {
  const eslint = await runWith('$eslint-stylish');
  const out = eslint(`${ESC}[4m/work/app/src/a.js${ESC}[24m\n  1:5   error    'x' is not defined  no-undef\n  7:10  warning  Missing semicolon   semi\n\n/work/app/src/b.js\n  2:1  error  Unexpected var  no-var\n\n✖ 3 problems\n`);
  assert.deepStrictEqual(out.map((p) => [p.path, p.line, p.col, p.severity, p.code]), [['src/a.js', 1, 5, 1, 'no-undef'], ['src/a.js', 7, 10, 2, 'semi'], ['src/b.js', 2, 1, 1, 'no-var']]);
  const rust = await runWith('$rustc');
  const r = rust('error[E0425]: cannot find value `y` in this scope\n --> src/main.rs:4:13\n  |\nwarning: unused variable: `z`\n  --> src/lib.rs:9:9\n');
  assert.deepStrictEqual(r.map((p) => [p.path, p.line, p.col, p.severity, p.code, p.message]), [['src/main.rs', 4, 13, 1, 'E0425', 'cannot find value `y` in this scope'], ['src/lib.rs', 9, 9, 2, '', 'unused variable: `z`']]);
});

test('compilers: gcc, go, eslint compact, python frames', async () => {
  const gcc = await runWith('$gcc');
  assert.deepStrictEqual(gcc('main.c:12:5: error: expected \';\' before \'}\' token\nmain.c:3:1: note: declared here\nsub/x.c:1:1: warning: unused\n').map((p) => [p.path, p.line, p.severity]), [['main.c', 12, 1], ['main.c', 3, 3], ['sub/x.c', 1, 2]]);
  const go = await runWith('$go');
  assert.deepStrictEqual(go('./main.go:8:2: undefined: foo\nutil/u.go:4: syntax error\n').map((p) => [p.path, p.line, p.col]), [['main.go', 8, 2], ['util/u.go', 4, 1]]);
  const compact = await runWith('$eslint-compact');
  assert.deepStrictEqual(compact('/work/app/x.js: line 3, col 9, Error - Unexpected (no-unused-vars)\n').map((p) => [p.path, p.line, p.col, p.code]), [['x.js', 3, 9, 'no-unused-vars']]);
  const py = await runWith('$python');
  assert.deepStrictEqual(py('Traceback (most recent call last):\n  File "/work/app/job.py", line 14, in run\n    boom()\n').map((p) => [p.path, p.line]), [['job.py', 14]]);
});

test('files outside the folder are never reported, and the same line is not reported twice', async () => {
  const run = await runWith('$gcc');
  assert.deepStrictEqual(run('/usr/include/stdio.h:5:1: error: nope\n../other/x.c:1:1: error: nope\n/work/appx/y.c:1:1: error: nope\n'), []);
  const once = await runWith('$gcc');
  const { createRunner } = await import('../src/renderer/matcher.mjs');
  const runner = createRunner({ specs: resolve('$gcc', 't', []), root: '/work/app' });
  assert.strictEqual(runner.feed('a.c:1:1: error: x\n').length, 1);
  assert.strictEqual(runner.feed('a.c:1:1: error: x\n').length, 0, 'a watcher printing it again adds nothing');
  assert.strictEqual(once('a.c:1:1: error: x\n').length, 1);
});

test('output arrives in pieces, with colours and carriage returns, and the typed command is skipped', async () => {
  const { createRunner } = await import('../src/renderer/matcher.mjs');
  const runner = createRunner({ specs: resolve('$gcc', 't', []), root: '/work/app', skip: 'echo "a.c:1:1: error: from the command"' });
  assert.deepStrictEqual(runner.feed('user@host:~/app$ echo "a.c:1:1: error: from the command"\r\na.c:2'), [], 'the echo of the command is not output');
  // A long command echoed in pieces, broken by line breaks and cursor movements, is still only the echo.
  const wrapped = createRunner({ specs: resolve('$gcc', 't', []), root: '/work/app', skip: "echo 'a.c:1:1: error: first'; echo 'b.c:2:2: error: second'" });
  assert.deepStrictEqual(wrapped.feed(`$ echo 'a.c:1:1: error: first'; echo ${ESC}[K\r\n'b.c:2:2: error: sec`), []);
  // (bash adds a space and a carriage return where a line wraps)
  assert.deepStrictEqual(wrapped.feed(`ond' \r\na.c:1:1: error: first\r\nb.c:2:2: error: second\r\n`).map((p) => p.message), ['first', 'second'], 'what follows the echo is read');
  // Nothing echoed at all: after a while everything is read rather than nothing.
  const silent = createRunner({ specs: resolve('$gcc', 't', []), root: '/work/app', skip: 'a command that is never echoed' });
  assert.deepStrictEqual(silent.feed('a.c:1:1: error: seen\n'), []);
  assert.deepStrictEqual(silent.feed(`${'x'.repeat(5000)}\n`).map((p) => p.message), ['seen'], 'it gives up waiting for the echo, and reads what was held back');
  assert.strictEqual(silent.feed('b.c:1:1: error: later\n').length, 1);
  const got = runner.feed(`:3: error: split across chunks\r\n${ESC}[31mb.c:4:5: warning: coloured${ESC}[0m\r\nprogress 10%\rb.c:9:9: error: after a carriage return\r\n`);
  assert.deepStrictEqual(got.map((p) => [p.path, p.line, p.col, p.severity]), [['a.c', 2, 3, 1], ['b.c', 4, 5, 2], ['b.c', 9, 9, 1]]);
  assert.deepStrictEqual(runner.feed('c.c:1:1: error: last line without a newline'), []);
  assert.deepStrictEqual(runner.finish().map((p) => p.path), ['c.c']);
  assert.deepStrictEqual(runner.finish(), []);
});

test('a matcher written in tasks.json is checked, and works with a location group and a base folder', async () => {
  const problems = [];
  const specs = resolve({ owner: 'mine', severity: 'warning', fileLocation: ['relative', 'sub'], pattern: { regexp: '^(.+)@(\\d+,\\d+): (.*)$', file: 1, location: 2, message: 3 } }, 'task', problems);
  assert.deepStrictEqual(problems, []);
  assert.strictEqual(specs[0].owner, 'mine');
  const { createRunner, toDiagnostic } = await import('../src/renderer/matcher.mjs');
  // The base the page is given is relative to the folder.
  const spec = { ...specs[0], file: { kind: 'relative', base: 'sub' } };
  const [p] = createRunner({ specs: [spec], root: '/work/app' }).feed('x.txt@4,2: be careful\n');
  assert.deepStrictEqual([p.path, p.line, p.col, p.severity, p.message], ['sub/x.txt', 4, 2, 2, 'be careful']);
  assert.deepStrictEqual(toDiagnostic(p).range, { start: { line: 3, character: 1 }, end: { line: 3, character: 2 } });
  assert.strictEqual(toDiagnostic(p).source, 'mine');

  for (const [bad, text] of [
    [{ pattern: { regexp: '(', file: 1, message: 2 } }, /not a valid regular expression/],
    [{ pattern: { regexp: '^(.*)$', file: 1 } }, /file and one for the message/],
    [{ pattern: { regexp: 'x'.repeat(700), file: 1, message: 2 } }, /up to 600/],
    [{ pattern: [] }, /needs a "pattern"/],
    [{}, /needs a "pattern"/],
    ['$nothing', /not known/],
  ]) {
    const found = [];
    assert.deepStrictEqual(resolve(bad, 'task 1', found), []);
    assert.match(found.join('\n'), text);
  }
  // Group numbers that are not small whole numbers are dropped, and unknown fields do not get through.
  const clean = resolve({ pattern: { regexp: '^(.*)$', file: 1, message: 1, line: '2', column: -1, evil: 3 } }, 't', []);
  assert.deepStrictEqual(Object.keys(clean[0].patterns[0]).sort(), ['file', 'message', 'regexp']);
  assert.ok(Object.keys(BUILTIN).includes('$tsc'));
});
