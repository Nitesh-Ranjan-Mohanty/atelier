'use strict';
const test = require('node:test');
const assert = require('node:assert');

const TEXT = [
  'before',
  '<<<<<<< HEAD',
  'ours 1',
  'ours 2',
  '=======',
  'theirs',
  '>>>>>>> feature/x',
  'between',
  '<<<<<<< HEAD',
  'a',
  '||||||| base',
  'old',
  '=======',
  'b',
  '>>>>>>> other',
  'after',
];

test('conflicts are found with their labels, with and without a common ancestor', async () => {
  const { findConflicts } = await import('../src/renderer/conflicts.mjs');
  assert.deepStrictEqual(findConflicts(TEXT), [
    { start: 1, base: null, middle: 4, end: 6, current: 'HEAD', incoming: 'feature/x' },
    { start: 8, base: 10, middle: 12, end: 14, current: 'HEAD', incoming: 'other' },
  ]);
});

test('markers that are not a whole conflict are ignored', async () => {
  const { findConflicts } = await import('../src/renderer/conflicts.mjs');
  assert.deepStrictEqual(findConflicts(['<<<<<<< HEAD', 'x', '=======', 'y']), [], 'never closed');
  assert.deepStrictEqual(findConflicts(['=======', 'x', '>>>>>>> y']), [], 'no start');
  assert.deepStrictEqual(findConflicts(['<<<<<<<< too long', '=======', '>>>>>>> y']), []);
  assert.deepStrictEqual(findConflicts(['  <<<<<<< indented', '=======', '>>>>>>> y']), [], 'markers start the line');
  assert.deepStrictEqual(findConflicts(['<<<<<<< a', '>>>>>>> b']), [], 'a conflict has a middle');
  // A text that merely contains seven equals signs, as Markdown underlines do, is not a conflict.
  assert.deepStrictEqual(findConflicts(['Title', '=======', 'text']), []);
  // A second start abandons the first.
  assert.strictEqual(findConflicts(['<<<<<<< a', 'x', '<<<<<<< b', 'y', '=======', 'z', '>>>>>>> c']).length, 1);
  assert.deepStrictEqual(findConflicts(['<<<<<<<', '=======', '>>>>>>>']), [{ start: 0, base: null, middle: 1, end: 2, current: '', incoming: '' }]);
});

test('each choice gives back the lines that should replace the conflict', async () => {
  const { findConflicts, resolution } = await import('../src/renderer/conflicts.mjs');
  const [one, two] = findConflicts(TEXT);
  assert.deepStrictEqual(resolution(TEXT, one, 'current'), ['ours 1', 'ours 2']);
  assert.deepStrictEqual(resolution(TEXT, one, 'incoming'), ['theirs']);
  assert.deepStrictEqual(resolution(TEXT, one, 'both'), ['ours 1', 'ours 2', 'theirs']);
  assert.deepStrictEqual(resolution(TEXT, one, 'base'), [], 'there is no base to go back to');
  assert.deepStrictEqual(resolution(TEXT, two, 'base'), ['old']);
  assert.deepStrictEqual(resolution(TEXT, two, 'current'), ['a'], 'the base is not part of the current side');
  assert.throws(() => resolution(TEXT, one, 'nonsense'), /Unknown/);
});

test('resolving in an editor leaves the rest of the text alone', async () => {
  const { EditorState } = await import('@codemirror/state');
  const { conflictMarkers, resolve, conflictCount } = await import('../src/renderer/conflicts.mjs');
  // A real view needs a DOM; the resolve function only needs state and dispatch.
  const view = { state: EditorState.create({ doc: TEXT.join('\n'), extensions: [conflictMarkers] }), dispatch(spec) { this.state = this.state.update(spec).state; } };
  assert.strictEqual(conflictCount(view), 2);
  assert.ok(resolve(view, 1, 'incoming'));
  assert.strictEqual(view.state.doc.toString(), ['before', 'theirs', 'between', '<<<<<<< HEAD', 'a', '||||||| base', 'old', '=======', 'b', '>>>>>>> other', 'after'].join('\n'));
  assert.ok(resolve(view, 3, 'both'));
  assert.strictEqual(view.state.doc.toString(), 'before\ntheirs\nbetween\na\nb\nafter');
  assert.strictEqual(conflictCount(view), 0);
  assert.strictEqual(resolve(view, 3, 'both'), false, 'nothing left to resolve');
  // The last lines of a file: no trailing newline to lose or invent.
  const tail = { state: EditorState.create({ doc: '<<<<<<< a\nx\n=======\ny\n>>>>>>> b' }), dispatch(spec) { this.state = this.state.update(spec).state; } };
  resolve(tail, 0, 'current');
  assert.strictEqual(tail.state.doc.toString(), 'x');
});

test('a block with no lines on the chosen side is removed whole', async () => {
  const { EditorState } = await import('@codemirror/state');
  const { resolve } = await import('../src/renderer/conflicts.mjs');
  const view = { state: EditorState.create({ doc: 'a\n<<<<<<< x\n=======\nnew\n>>>>>>> y\nz' }), dispatch(spec) { this.state = this.state.update(spec).state; } };
  resolve(view, 1, 'current');
  assert.strictEqual(view.state.doc.toString(), 'a\nz');
});
