'use strict';
const test = require('node:test');
const assert = require('node:assert');

test('a breakpoint keeps only what means something, says what it is, and is read back from older storage', async () => {
  const spec = await import('../src/renderer/debugspec.mjs');
  assert.deepStrictEqual(spec.clean({ line: 4, condition: '  ', log: '', hits: 'often', disabled: false, extra: 1 }), { line: 4 });
  assert.deepStrictEqual(spec.clean({ line: 4, condition: ' a > 1 ', log: ' hi {a} ', hits: ' >= 3 ', disabled: true }), { line: 4, condition: 'a > 1', log: 'hi {a}', hits: '>= 3', disabled: true });
  assert.deepStrictEqual(['', 'cond', 'cond', 'log', 'off'].map((k, i) => k === spec.kindOf([{ line: 1 }, { line: 1, condition: 'x' }, { line: 1, hits: '2' }, { line: 1, log: 'm', condition: 'x' }, { line: 1, log: 'm', disabled: true }][i]) ? k : 'wrong'), ['', 'cond', 'cond', 'log', 'off']);
  assert.strictEqual(spec.describe({ line: 1 }), 'Breakpoint');
  assert.strictEqual(spec.describe({ line: 1, condition: 'a > 1', hits: '3', disabled: true }), 'Breakpoint when a > 1 on hit = 3 (disabled)');
  assert.strictEqual(spec.describe({ line: 1, log: 'x={x}' }), 'Logs "x={x}"');

  // Before conditions, a file held plain numbers.
  const stored = spec.fromStored([['a.js', [9, 2, { line: 5, condition: 'x' }, { line: 2, log: 'dup' }, 0, 'no']], ['empty.js', []], ['b.js', 'nope'], 'bad']);
  assert.deepStrictEqual([...stored], [['a.js', [{ line: 2, log: 'dup' }, { line: 5, condition: 'x' }, { line: 9 }]]], 'the later of two on one line wins, junk is dropped');
  assert.deepStrictEqual([...spec.fromStored(null)], []);
});

test('breakpoints are listed by file and line, and changed one at a time', async () => {
  const spec = await import('../src/renderer/debugspec.mjs');
  const marks = new Map([['b.js', [{ line: 3 }]], ['a.js', [{ line: 9 }, { line: 2, condition: 'x' }]]]);
  assert.deepStrictEqual(spec.listOf(marks).map((r) => `${r.path}:${r.line}`), ['a.js:2', 'a.js:9', 'b.js:3'], 'by file, then line');
  const specs = [{ line: 2 }, { line: 5, condition: 'x' }];
  assert.deepStrictEqual(spec.change(specs, 5, { condition: undefined, log: 'now a log' }), [{ line: 2 }, { line: 5, log: 'now a log' }]);
  assert.deepStrictEqual(spec.change(specs, 3, { disabled: true }), [{ line: 2 }, { line: 3, disabled: true }, { line: 5, condition: 'x' }], 'a new one goes in its place');
  assert.deepStrictEqual(spec.change(specs, 2, null), [{ line: 5, condition: 'x' }]);
  assert.deepStrictEqual(spec.change(specs, 9, null), specs);
  assert.deepStrictEqual(spec.setAllDisabled(specs, true).map((s) => s.disabled), [true, true]);
  assert.deepStrictEqual(spec.setAllDisabled(spec.setAllDisabled(specs, true), false), specs);
  for (const ok of ['3', '>= 3', '% 2', '==10', '< 4']) assert.ok(spec.HITS.test(ok), ok);
  for (const bad of ['', 'x', '3.5', '>>3', '-1']) assert.ok(!spec.HITS.test(bad), bad);
});

test('hovering over code picks the expression: the name and what it is reached through', async () => {
  const { expressionAt } = await import('../src/renderer/debugspec.mjs');
  const line = "  const total = user.profile?.score + count(items);";
  const at = (needle, k = 0) => expressionAt(line, line.indexOf(needle) + k);
  assert.strictEqual(at('total').text, 'total');
  assert.strictEqual(at('user').text, 'user');
  assert.strictEqual(at('profile').text, 'user.profile', 'over a part of the chain: up to that part');
  assert.strictEqual(at('profile', 3).text, 'user.profile', 'in the middle of the word');
  assert.strictEqual(at('score').text, 'user.profile?.score');
  assert.strictEqual(at('items').text, 'items');
  assert.deepStrictEqual([at('total').from, at('total').to], [8, 13]);
  assert.strictEqual(expressionAt(line, 0), null, 'blank space');
  assert.strictEqual(expressionAt(line, line.indexOf('+')), null, 'an operator');
  assert.strictEqual(expressionAt('a.b.c', 1).text, 'a');
  assert.strictEqual(expressionAt('x = 12', 5), null, 'a number is not a name');
});
