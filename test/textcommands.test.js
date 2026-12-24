'use strict';
const test = require('node:test');
const assert = require('node:assert');

// The module under test is ESM, so CodeMirror must be loaded as ESM here too (the CommonJS copy is a
// different set of classes, and a selection made from it is not recognised).
const load = () => import('../src/renderer/textcommands.mjs');
let EditorState;
let EditorSelection;
test.before(async () => { ({ EditorState, EditorSelection } = await import('@codemirror/state')); });

const state = (doc, selection) => EditorState.create({ doc, selection, extensions: [EditorState.allowMultipleSelections.of(true)] });
const apply = (s, spec) => (spec ? s.update(spec).state : s);
const text = (s) => s.doc.toString();

test('case: upper, lower, title, snake, kebab, camel and pascal, on a selection or on the word at the cursor', async () => {
  const { transformCase, CASES, wordsOf } = await load();
  assert.deepStrictEqual(wordsOf('fooBar_baz-qux HTTPServer'), ['foo', 'Bar', 'baz', 'qux', 'HTTP', 'Server']);
  assert.strictEqual(CASES.snake('someVariableName'), 'some_variable_name');
  assert.strictEqual(CASES.kebab('Some Variable_name'), 'some-variable-name');
  assert.strictEqual(CASES.camel('some_variable name'), 'someVariableName');
  assert.strictEqual(CASES.pascal('some-variable name'), 'SomeVariableName');
  assert.strictEqual(CASES.title("hello wORLD it's x-ray"), "Hello World It's X-Ray");
  let s = state('hello world', EditorSelection.single(0, 5));
  assert.strictEqual(text(apply(s, transformCase(s, 'upper'))), 'HELLO world');
  s = state('hello world', EditorSelection.single(8));
  assert.strictEqual(text(apply(s, transformCase(s, 'upper'))), 'hello WORLD', 'a cursor changes its word');
  s = state('   ', EditorSelection.single(1));
  assert.strictEqual(transformCase(s, 'upper'), null, 'no word, nothing to do');
  s = state('ab cd', EditorSelection.create([EditorSelection.range(0, 2), EditorSelection.range(3, 5)]));
  assert.strictEqual(text(apply(s, transformCase(s, 'upper'))), 'AB CD', 'every selection');
});

test('sort, reverse and dedupe lines: a selection, or the file when there is only a cursor', async () => {
  const { sortLines, reverseLines, deleteDuplicateLines } = await load();
  let s = state('b\na10\na2\nc', EditorSelection.single(0));
  assert.strictEqual(text(apply(s, sortLines(s))), 'a2\na10\nb\nc', 'numbers inside a line sort as numbers');
  assert.strictEqual(text(apply(s, sortLines(s, { descending: true }))), 'c\nb\na10\na2');
  s = state('B\na\nC', EditorSelection.single(0));
  assert.strictEqual(text(apply(s, sortLines(s, { caseInsensitive: true }))), 'a\nB\nC');
  s = state('z\nb\na\ny', EditorSelection.single(2, 5)); // the two middle lines
  assert.strictEqual(text(apply(s, sortLines(s))), 'z\na\nb\ny', 'only the selected lines');
  s = state('z\nb\na\ny', EditorSelection.single(2, 6)); // ends at the start of the line after
  assert.strictEqual(text(apply(s, sortLines(s))), 'z\na\nb\ny', 'a selection ending at a line start leaves that line out');
  s = state('1\n2\n3', EditorSelection.single(0));
  assert.strictEqual(text(apply(s, reverseLines(s))), '3\n2\n1');
  s = state('a\nb\na\nc\nb', EditorSelection.single(0));
  assert.strictEqual(text(apply(s, deleteDuplicateLines(s))), 'a\nb\nc', 'the first of each stays');
  s = state('a\nb', EditorSelection.single(0));
  assert.strictEqual(sortLines(s), null, 'already sorted is no change');
  s = state('pear\napple\n', EditorSelection.single(0));
  assert.strictEqual(text(apply(s, sortLines(s))), 'apple\npear\n', 'the line break at the end of the file stays at the end');
});

test('join lines: one space between, none for blank or indented continuation', async () => {
  const { joinLines } = await load();
  let s = state('a\n   b\nc', EditorSelection.single(0));
  assert.strictEqual(text(apply(s, joinLines(s))), 'a b\nc', 'a cursor joins with the next line');
  s = state('a\nb\nc\nd', EditorSelection.single(0, 5));
  assert.strictEqual(text(apply(s, joinLines(s))), 'a b c\nd', 'a selection joins every line in it');
  s = state('a \n\nb', EditorSelection.single(0, 5));
  assert.strictEqual(text(apply(s, joinLines(s))), 'a b', 'no doubled spaces, blank lines vanish');
  s = state('only', EditorSelection.single(0));
  assert.strictEqual(joinLines(s), null, 'the last line has nothing to join');
});

test('trim, final newline, insert line above, transpose', async () => {
  const { trimTrailingWhitespace, finalNewline, insertLineAbove, transposeLetters } = await load();
  let s = state('a  \n\tb\t \nc', EditorSelection.single(0));
  assert.strictEqual(text(apply(s, trimTrailingWhitespace(s))), 'a\n\tb\nc');
  assert.strictEqual(trimTrailingWhitespace(state('clean')), null);
  s = state('x');
  assert.strictEqual(text(apply(s, finalNewline(s, { insert: true }))), 'x\n');
  assert.strictEqual(finalNewline(state('x\n'), { insert: true }), null);
  assert.strictEqual(finalNewline(state(''), { insert: true }), null, 'an empty file stays empty');
  s = state('x\n\n\n');
  assert.strictEqual(text(apply(s, finalNewline(s, { trim: true, insert: true }))), 'x\n', 'blank lines at the end go, one break stays');
  assert.strictEqual(text(apply(s, finalNewline(s, { trim: true }))), 'x', 'with no insert the file ends without a break');
  s = state('if (x) {\n    y;\n}', EditorSelection.single(12));
  const above = apply(s, insertLineAbove(s));
  assert.strictEqual(text(above), 'if (x) {\n    \n    y;\n}');
  assert.strictEqual(above.selection.main.head, 'if (x) {\n    '.length, 'the cursor is on the new line, indented');
  s = state('abcd', EditorSelection.single(2));
  assert.strictEqual(text(apply(s, transposeLetters(s))), 'acbd');
  s = state('abcd', EditorSelection.single(4));
  assert.strictEqual(text(apply(s, transposeLetters(s))), 'abdc', 'at the end of a line the last two swap');
  assert.strictEqual(transposeLetters(state('abcd', EditorSelection.single(0))), null);
});

test('indentation: convert between tabs and spaces, and guess what a file uses', async () => {
  const { convertIndentation, detectIndentation } = await load();
  let s = state('a\n\tb\n\t\tc\n  d', EditorSelection.single(0));
  assert.strictEqual(text(apply(s, convertIndentation(s, 'spaces', 4))), 'a\n    b\n        c\n  d');
  s = state('a\n    b\n        c\n      d', EditorSelection.single(0));
  assert.strictEqual(text(apply(s, convertIndentation(s, 'tabs', 4))), 'a\n\tb\n\t\tc\n\t  d', 'what does not fill a tab stays spaces');
  assert.strictEqual(convertIndentation(state('a\nb'), 'tabs', 4), null);
  assert.deepStrictEqual(detectIndentation('a.js', 'x\n\ty\n'), { insertSpaces: false, size: 4 });
  assert.deepStrictEqual(detectIndentation('a.js', 'x\n  y\n    z\n  w\n'), { insertSpaces: true, size: 2 });
  assert.deepStrictEqual(detectIndentation('a.py', 'x\n    y\n        z\n'), { insertSpaces: true, size: 4 });
  assert.deepStrictEqual(detectIndentation('a.py', 'x = 1\n'), { insertSpaces: true, size: 4 }, 'nothing indented: the language decides');
  assert.deepStrictEqual(detectIndentation('a.go', 'package x\n'), { insertSpaces: false, size: 4 });
  // A continuation line indented by 3 inside a 2-space file does not change the answer.
  assert.strictEqual(detectIndentation('a.js', 'a\n  b\n    c\n  d\n    e\n   f\n').size, 2);
});

test('cursors at line ends', async () => {
  const { cursorsAtLineEnds } = await load();
  const s = state('ab\ncde\nf', EditorSelection.single(1, 8));
  const next = apply(s, cursorsAtLineEnds(s));
  assert.deepStrictEqual(next.selection.ranges.map((r) => r.head), [2, 6, 8]);
  const one = state('ab\ncd', EditorSelection.single(0));
  assert.deepStrictEqual(apply(one, cursorsAtLineEnds(one)).selection.ranges.map((r) => r.head), [2], 'a cursor goes to the end of its line');
});

test('expand and shrink the selection: syntax, then line, then the file, and back', async () => {
  const { expandSelection, shrinkSelection } = await load();
  const { javascript } = await import('@codemirror/lang-javascript');
  const doc = 'function f(a, b) {\n  return a + b;\n}\n';
  let view = { state: EditorState.create({ doc, selection: { anchor: doc.indexOf('a + b') + 1 }, extensions: [javascript()] }) };
  view.dispatch = (spec) => { view.state = view.state.update(spec).state; };
  const sel = () => [view.state.selection.main.from, view.state.selection.main.to];
  const start = sel();
  assert.ok(expandSelection(view));
  const first = sel();
  assert.ok(first[1] - first[0] > 0 && first[0] <= start[0]);
  let guard = 0;
  while (expandSelection(view) && guard++ < 20);
  assert.deepStrictEqual(sel(), [0, doc.length], 'it ends with the whole file');
  assert.strictEqual(expandSelection(view), false, 'nothing is larger');
  while (shrinkSelection(view) && guard++ < 40);
  assert.deepStrictEqual(sel(), start, 'shrinking walks back to where it began');
  assert.strictEqual(shrinkSelection(view), false);
});

test('folding by level, recursively, and by #region', async () => {
  const { foldLevel, foldRecursively, regionFolding } = await load();
  const { javascript } = await import('@codemirror/lang-javascript');
  const { foldedRanges, foldable, foldState } = await import('@codemirror/language');
  const doc = 'class A {\n  m() {\n    if (x) {\n      y();\n    }\n  }\n  n() {\n    z();\n  }\n}\n';
  const make = (extra = []) => {
    const view = { state: EditorState.create({ doc, extensions: [javascript(), foldState, ...extra] }) };
    view.dispatch = (spec) => { view.state = view.state.update(spec).state; };
    return view;
  };
  const folded = (view) => { const out = []; foldedRanges(view.state).between(0, view.state.doc.length, (a, b) => out.push([view.state.doc.lineAt(a).number, view.state.doc.lineAt(b).number])); return out; };
  let view = make();
  assert.ok(foldLevel(view, 1));
  assert.deepStrictEqual(folded(view), [[1, 10]], 'level 1 is the class');
  view = make();
  assert.ok(foldLevel(view, 2));
  assert.deepStrictEqual(folded(view), [[2, 6], [7, 9]], 'level 2 is each method, the class stays open');
  assert.strictEqual(foldLevel(view, 2), false, 'already folded');
  view = make();
  view.state = view.state.update({ selection: { anchor: doc.indexOf('m()') } }).state;
  assert.ok(foldRecursively(view));
  assert.deepStrictEqual(folded(view), [[2, 6], [3, 5]], 'the method and what is inside it');
  assert.ok(foldRecursively(view, true));
  assert.deepStrictEqual(folded(view), []);

  const regions = '// #region one\na\n// #region two\nb\n// #endregion\nc\n// #endregion\nafter\n';
  const r = { state: EditorState.create({ doc: regions, extensions: [regionFolding] }) };
  assert.deepStrictEqual(foldable(r.state, 0, 14), { from: 14, to: regions.indexOf('// #endregion\nafter') + '// #endregion'.length }, 'the outer region ends at its own end marker');
  assert.strictEqual(foldable(r.state, regions.indexOf('// #region two'), regions.indexOf('// #region two') + 14).to, regions.indexOf('// #endregion\nc') + '// #endregion'.length);
});
