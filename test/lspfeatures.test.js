'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const lsp = require('../src/main/lsp');

const FAKE = path.join(__dirname, 'fixtures', 'fake-lsp-features.js');
const tmpdir = async () => fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ce-lspf-')));

// A server the project carries, found like any other.
async function setup() {
  const root = await tmpdir();
  const bin = path.join(root, '.venv', 'bin');
  await fs.mkdir(bin, { recursive: true });
  await fs.writeFile(path.join(bin, 'pylsp'), `#!${process.execPath}\nprocess.argv.splice(1, 1, ${JSON.stringify(FAKE)});\nrequire(${JSON.stringify(FAKE)});\n`);
  await fs.chmod(path.join(bin, 'pylsp'), 0o755);
  await fs.writeFile(path.join(root, 'a.py'), 'foo = 1\nbar = foo\nfoo\n');
  await fs.writeFile(path.join(root, 'user.py'), 'import util_module\n');
  const servers = lsp.createLanguageServers({ log: () => {}, onDiagnostics: () => {}, settings: () => ({}) });
  servers.setRoot(root);
  servers.open('a.py', 'foo = 1\nbar = foo\nfoo\n');
  return { root, servers };
}

test('coloured names are decoded from the server\'s five numbers, positions relative to the last', () => {
  assert.deepStrictEqual(lsp.decodeTokens([0, 0, 3, 0, 1, 0, 4, 2, 1, 2, 2, 1, 5, 0, 0]), [[0, 0, 3, 0, 1], [0, 4, 2, 1, 2], [2, 1, 5, 0, 0]], 'a new line restarts the column');
  assert.deepStrictEqual(lsp.decodeTokens([0, 0, 0, 0, 0]), [], 'a token with no length ends the list');
  assert.deepStrictEqual(lsp.decodeTokens([1, 2, 3]), []);
  assert.deepStrictEqual(lsp.decodeTokens(null), []);
  assert.deepStrictEqual(lsp.decodeTokens([0, 'x', 3, 0, 0]), []);
});

test('the ranges around a position are listed smallest first, and edits from several places merge by file', () => {
  const r = (a, b) => ({ start: { line: 0, character: a }, end: { line: 0, character: b } });
  assert.deepStrictEqual(lsp.chainOf({ range: r(2, 3), parent: { range: r(0, 9), parent: { nope: 1 } } }), [r(2, 3), r(0, 9)]);
  assert.deepStrictEqual(lsp.chainOf(null), []);
  const merged = lsp.mergeEdits([{ files: [{ path: 'a', edits: [1] }, { path: 'b', edits: [2] }] }, { files: [{ path: 'a', edits: [3] }], outside: true }]);
  assert.deepStrictEqual(merged, { files: [{ path: 'a', edits: [1, 3] }, { path: 'b', edits: [2] }], outside: true, unsupported: false });
});

test('a server answers highlights, selection ranges, folding, lenses and coloured names; bad entries are dropped', async () => {
  const { servers } = await setup();
  try {
    const hl = await servers.request('a.py', 'textDocument/documentHighlight', { position: { line: 0, character: 1 } });
    assert.deepStrictEqual(hl.highlights.map((h) => h.write), [true, false], 'a write and a read; the broken ones are gone');
    const sel = await servers.request('a.py', 'textDocument/selectionRange', { position: { line: 1, character: 5 } });
    assert.strictEqual(sel.ranges.length, 3);
    assert.deepStrictEqual(sel.ranges[0].start, { line: 1, character: 4 });
    const fold = await servers.request('a.py', 'textDocument/foldingRange', {});
    assert.deepStrictEqual(fold.ranges, [{ start: 0, end: 4, kind: 'region' }], 'a range that is one line, backwards or not numbers is not a fold');
    const lens = await servers.request('a.py', 'textDocument/codeLens', {});
    assert.deepStrictEqual(lens.lenses.map((l) => [l.title, l.kind]), [['3 references', 'references'], ['1 implementation', 'implementations']], 'a note with no words is left out, one with none is resolved');
    const sem = await servers.request('a.py', 'textDocument/semanticTokens/full', {});
    assert.deepStrictEqual(sem.types, ['function', 'variable']);
    assert.strictEqual(sem.tokens.length, 3);
    const linked = await servers.request('a.py', 'textDocument/linkedEditingRange', { position: { line: 0, character: 2 } });
    assert.strictEqual(linked.ranges.length, 2);
    await assert.rejects(servers.request('a.py', 'textDocument/selectionRange', { position: { line: -1, character: 0 } }), /Not a valid position/);
  } finally {
    servers.dispose();
  }
});

test('actions that run a command are offered, only commands the server offered can be run, and the edits it asks for come back', async () => {
  const { servers, root } = await setup();
  try {
    const found = await servers.request('a.py', 'textDocument/codeAction', { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, diagnostics: [] });
    assert.deepStrictEqual(found.actions.map((a) => [a.title, !!a.files.length, a.command?.command ?? null]), [['Edit and run', true, 'fake.after'], ['Bare', false, 'fake.bare']], 'an edit with a command, a bare command; a disabled one is not offered');
    await assert.rejects(servers.request('a.py', 'workspace/executeCommand', { command: 'fake.never' }), /not a command the language server offered/);
    const organize = await servers.request('a.py', 'textDocument/codeAction', { range: { start: { line: 0, character: 0 }, end: { line: 3, character: 0 } }, diagnostics: [], only: ['source.organizeImports', 'bad kind!'] });
    assert.strictEqual(organize.actions[0].kind, 'source.organizeImports', 'the kind asked for reached the server');
    const done = await servers.request('a.py', 'workspace/executeCommand', organize.actions[0].command);
    assert.deepStrictEqual(done.files, [{ path: 'a.py', edits: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, newText: 'organized' }] }]);
    assert.ok(root);
  } finally {
    servers.dispose();
  }
});

test('before a file is renamed the server says which imports change', async () => {
  const { servers } = await setup();
  try {
    const edit = await servers.willRename('a.py', 'b.py');
    assert.deepStrictEqual(edit.files.map((f) => f.path), ['user.ts']);
    assert.strictEqual(edit.files[0].edits[0].newText, './b');
    assert.strictEqual(await servers.willRename('nofile.txt', 'x.txt'), null, 'no server for that kind of file');
  } finally {
    servers.dispose();
  }
});

test('what the editor shows for a server\'s answers: folds, marks, coloured names, lenses and previews', async () => {
  const { foldRangeFor, semanticMarks, lensGroups, previewLines, occurrenceMarks } = await import('../src/renderer/lspfeatures.mjs');
  const { Text } = await import('@codemirror/state');
  const doc = Text.of(['function f() {', '  const a = 1;', '  return a;', '}', 'f();']);
  assert.deepStrictEqual(foldRangeFor([{ start: 0, end: 3 }], doc, 1), { from: 14, to: doc.line(4).to }, 'from the end of the first line to the end of the last');
  assert.strictEqual(foldRangeFor([{ start: 0, end: 3 }], doc, 2), null, 'no range starts on line 2');
  assert.strictEqual(foldRangeFor([{ start: 4, end: 4 }], doc, 5), null);
  assert.strictEqual(foldRangeFor([], doc, 1), null);
  const marks = semanticMarks(doc, { tokens: [[0, 9, 1, 0, 1], [1, 8, 1, 1, 3], [9, 0, 2, 0, 0], [2, 9, 1, 5, 0]], types: ['function', 'variable'], modifiers: ['declaration', 'readonly'] });
  const found = [];
  marks.between(0, doc.length, (from, to, deco) => found.push([from, to, deco.spec.class]));
  assert.deepStrictEqual(found, [[9, 10, 'cm-sem-function cm-sem-m-declaration'], [23, 24, 'cm-sem-variable cm-sem-m-declaration cm-sem-m-readonly']], 'a token past the end or of a type that is not listed is skipped');
  assert.deepStrictEqual(lensGroups([{ range: { start: { line: 3 } }, title: 'b' }, { range: { start: { line: 0 } }, title: 'a' }, { range: { start: { line: 3 } }, title: 'c' }]).map((g) => [g.line, g.items.map((i) => i.title)]), [[0, ['a']], [3, ['b', 'c']]]);
  const lines = previewLines('1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n11', 5, 2);
  assert.deepStrictEqual(lines.map((l) => [l.number, l.here]), [[3, false], [4, false], [5, true], [6, false], [7, false]]);
  assert.strictEqual(previewLines('a\nb', 1, 4).length, 2, 'near the top or the bottom, fewer lines');
  const occ = occurrenceMarks(doc, [{ range: { start: { line: 1, character: 8 }, end: { line: 1, character: 9 } }, write: true }, { range: { start: { line: 2, character: 9 }, end: { line: 2, character: 10 } }, write: false }]);
  const seen = [];
  occ.between(0, doc.length, (from, to, deco) => seen.push(deco.spec.class));
  assert.deepStrictEqual(seen, ['cm-occurrence cm-occurrence-write', 'cm-occurrence']);
});

test('expanding the selection takes a language server\'s ranges before the syntax tree', async () => {
  const { expandSelection, shrinkSelection } = await import('../src/renderer/textcommands.mjs');
  const { EditorState, EditorSelection } = await import('@codemirror/state');
  const view = { state: EditorState.create({ doc: 'abc def ghi', selection: EditorSelection.single(5) }) };
  view.dispatch = (spec) => { view.state = view.state.update(spec).state; };
  const sel = () => [view.state.selection.main.from, view.state.selection.main.to];
  assert.ok(expandSelection(view, [{ from: 5, to: 5 }, { from: 4, to: 7 }, { from: 0, to: 11 }]));
  assert.deepStrictEqual(sel(), [4, 7], 'the smallest range that is bigger than the selection');
  assert.ok(expandSelection(view, [{ from: 4, to: 7 }, { from: 0, to: 11 }]));
  assert.deepStrictEqual(sel(), [0, 11]);
  assert.ok(shrinkSelection(view));
  assert.deepStrictEqual(sel(), [4, 7]);
});
