'use strict';
// Edits from language servers, and replace in files.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { applyEdits, fromWorkspaceEdit, matchesAt, checkFiles } = require('../src/main/textedit');
const edits = require('../src/main/edits');
const { find, replaceAll, expand } = require('../src/main/search');
const { createLanguageServers } = require('../src/main/lsp');

const at = (line, c0, c1 = c0, line2 = line) => ({ start: { line, character: c0 }, end: { line: line2, character: c1 } });
const tmpdir = async () => fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ce-edit-')));

test('edits apply to the text as it was, keep line endings and refuse overlaps', () => {
  assert.strictEqual(applyEdits('abc\ndef\n', [
    { range: at(1, 0, 3), newText: 'XYZ' },
    { range: at(0, 1, 2), newText: '--' },
  ]), 'a--c\nXYZ\n');
  // New text takes the file's endings; a file is never left with a mixture.
  assert.strictEqual(applyEdits('a\r\nb\r\n', [{ range: at(0, 1), newText: '\nx\n' }]), 'a\r\nx\r\n\r\nb\r\n');
  // Past the end of a line is its end, past the last line is the end of the text.
  assert.strictEqual(applyEdits('ab\ncd', [{ range: at(0, 99), newText: '!' }, { range: at(9, 0), newText: '?' }]), 'ab!\ncd?');
  // Inserts at one place keep their order.
  assert.strictEqual(applyEdits('x', [{ range: at(0, 0), newText: '1' }, { range: at(0, 0), newText: '2' }]), '12x');
  assert.throws(() => applyEdits('abcdef', [{ range: at(0, 0, 4), newText: '' }, { range: at(0, 2, 5), newText: '' }]), /overlap/);
  assert.throws(() => applyEdits('abc', [{ range: at(0, 2, 1), newText: '' }]), /before it starts/);
  assert.throws(() => applyEdits('abc', [{ range: { start: { line: -1, character: 0 }, end: at(0, 0).end }, newText: '' }]), /valid/);
  assert.throws(() => applyEdits('abc', 'nope'), /valid/);
});

test('a workspace edit becomes edits for files inside the folder', () => {
  const relative = (uri) => (uri.startsWith('file:///work/') ? uri.slice('file:///work/'.length) : null);
  const one = { range: at(0, 0, 1), newText: 'x' };
  const viaChanges = fromWorkspaceEdit({ changes: { 'file:///work/a.ts': [one], 'file:///other/b.ts': [one, one] } }, relative);
  assert.deepStrictEqual(viaChanges, { files: [{ path: 'a.ts', edits: [one] }], outside: 2, unsupported: false });
  // documentChanges win over changes, and a file named twice is merged.
  const viaDocs = fromWorkspaceEdit({
    changes: { 'file:///work/ignored.ts': [one] },
    documentChanges: [
      { textDocument: { uri: 'file:///work/a.ts' }, edits: [one] },
      { textDocument: { uri: 'file:///work/a.ts' }, edits: [{ range: at(1, 0), newText: 'y' }] },
      { kind: 'rename', oldUri: 'file:///work/a.ts', newUri: 'file:///work/b.ts' },
    ],
  }, relative);
  assert.strictEqual(viaDocs.files.length, 1);
  assert.strictEqual(viaDocs.files[0].edits.length, 2);
  assert.strictEqual(viaDocs.unsupported, true);
  assert.deepStrictEqual(fromWorkspaceEdit(null, relative), { files: [], outside: 0, unsupported: false });
});

test('places are listed as matches with a preview of the line', () => {
  const [m] = matchesAt('const value = 1;\nsecond', [at(0, 6, 11)]);
  assert.deepStrictEqual(m, { line: 1, col: 6, length: 5, preview: 'const value = 1;', at: 6 });
  // A range that runs over several lines is shown up to the end of its first line.
  assert.strictEqual(matchesAt('abc\ndef', [at(0, 1, 2, 1)])[0].length, 2);
  assert.throws(() => checkFiles([{ path: 'a', edits: [{ range: at(0, 0), newText: 1 }] }]), /valid/);
  assert.throws(() => checkFiles('x'), /valid/);
});

test('files are changed all or nothing, and an undo leaves what others touched', async () => {
  const root = await tmpdir();
  await fs.writeFile(path.join(root, 'a.txt'), 'one\n');
  await fs.writeFile(path.join(root, 'b.txt'), 'two\n');
  const read = (name) => fs.readFile(path.join(root, name), 'utf8');
  const project = require('../src/main/project');
  const a = await project.read(root, 'a.txt');
  const b = await project.read(root, 'b.txt');
  // The second file changes on disk before the write: nothing at all stays changed.
  await fs.utimes(path.join(root, 'b.txt'), new Date(), new Date(Date.now() + 9000));
  await assert.rejects(edits.writePlan(root, [
    { path: 'a.txt', before: a.text, after: 'ONE\n', mtime: a.mtime },
    { path: 'b.txt', before: b.text, after: 'TWO\n', mtime: b.mtime },
  ]), /Nothing was changed/);
  assert.deepStrictEqual([await read('a.txt'), await read('b.txt')], ['one\n', 'two\n']);

  const done = await edits.editFiles(root, [
    { path: 'a.txt', edits: [{ range: at(0, 0, 3), newText: 'uno' }] },
    { path: 'b.txt', edits: [{ range: at(0, 0, 3), newText: 'dos' }] },
  ]);
  assert.strictEqual(done.length, 2);
  assert.deepStrictEqual([await read('a.txt'), await read('b.txt')], ['uno\n', 'dos\n']);
  const outside = `${root}-outside.txt`;
  await fs.writeFile(outside, 'x\n');
  await assert.rejects(edits.editFiles(root, [{ path: `../${path.basename(outside)}`, edits: [{ range: at(0, 0, 1), newText: 'y' }] }]), /outside/);
  assert.strictEqual(await fs.readFile(outside, 'utf8'), 'x\n');
  await fs.rm(outside);

  await fs.writeFile(path.join(root, 'b.txt'), 'someone else\n');
  await fs.utimes(path.join(root, 'b.txt'), new Date(), new Date(Date.now() + 20000));
  const result = await edits.undo(root, done);
  assert.deepStrictEqual(result, { restored: ['a.txt'], skipped: ['b.txt'] });
  assert.deepStrictEqual([await read('a.txt'), await read('b.txt')], ['one\n', 'someone else\n']);
  await fs.rm(root, { recursive: true });
});

test('replace in files: literal, regular expression, chosen matches and files left alone', async () => {
  const root = await tmpdir();
  const write = (name, text) => fs.writeFile(path.join(root, name), text);
  const read = (name) => fs.readFile(path.join(root, name), 'utf8');
  await write('a.js', 'let cat = 1; // cat\r\nconst Cat = "$1";\r\n');
  await write('b.js', 'cat cat\n');
  await write('c.js', 'nothing\n');
  await write('dirty.js', 'cat\n');

  // Matches carry what they would become.
  const shown = await find(root, 'cat', { replace: 'dog' });
  assert.strictEqual(shown.files[0].matches[0].replacement, 'dog');
  assert.strictEqual(expand('$2-$1-$&-$$-$<w>', Object.assign(['ab', 'a', 'b'], { index: 0, groups: { w: 'W' } }), 'ab'), 'b-a-ab-$-W');

  // Not a regular expression: "$1" is just text, whole word and case are respected, endings stay.
  const first = await replaceAll(root, 'cat', { wholeWord: true, matchCase: true, include: 'a.js' }, '$1', null, []);
  assert.deepStrictEqual([first.files, first.count], [1, 2]);
  assert.strictEqual(await read('a.js'), 'let $1 = 1; // $1\r\nconst Cat = "$1";\r\n');
  assert.strictEqual(await read('b.js'), 'cat cat\n');

  // A regular expression uses its groups; files with unsaved edits are left alone and named.
  const second = await replaceAll(root, '(c)(a)t', { regex: true, include: '*.js' }, '$2$1', null, ['dirty.js']);
  assert.deepStrictEqual([second.files, second.count], [2, 3]);
  assert.strictEqual(await read('a.js'), 'let $1 = 1; // $1\r\nconst aC = "$1";\r\n');
  assert.deepStrictEqual(second.skipped, [{ path: 'dirty.js', reason: 'has unsaved changes' }]);
  assert.strictEqual(await read('b.js'), 'ac ac\n');
  assert.strictEqual(await read('dirty.js'), 'cat\n');

  // Only the chosen match changes; if the file moved on since the search, it is not touched.
  await write('d.js', 'x x x\n');
  const chosen = await replaceAll(root, 'x', {}, 'y', [{ path: 'd.js', matches: [{ line: 1, col: 2, length: 1 }] }], []);
  assert.strictEqual(chosen.count, 1);
  assert.strictEqual(await read('d.js'), 'x y x\n');
  const stale = await replaceAll(root, 'x', {}, 'z', [{ path: 'd.js', matches: [{ line: 1, col: 4, length: 1 }, { line: 3, col: 0, length: 1 }] }], []);
  assert.deepStrictEqual([stale.count, stale.skipped], [0, [{ path: 'd.js', reason: 'changed since the search' }]]);
  assert.strictEqual(await read('d.js'), 'x y x\n');

  await assert.rejects(replaceAll(root, '(', { regex: true }, 'x', null, []), /regular expression/i);
  await assert.rejects(replaceAll(root, 'x', {}, 7, null, []), /Nothing to replace with/);
  // A path outside the folder is never read or written.
  const outside = `${root}-outside.txt`;
  await fs.writeFile(outside, 'x\n');
  assert.strictEqual((await replaceAll(root, 'x', {}, 'y', [{ path: `../${path.basename(outside)}` }], [])).count, 0);
  assert.strictEqual(await fs.readFile(outside, 'utf8'), 'x\n');
  await fs.rm(outside);
  // Undo puts the files back.
  const undone = await edits.undo(root, chosen.undo);
  assert.deepStrictEqual(undone.restored, ['d.js']);
  assert.strictEqual(await read('d.js'), 'x x x\n');
  await fs.rm(root, { recursive: true });
});

test('language server answers are turned into paths, edits and lists', async () => {
  const root = await tmpdir();
  await fs.writeFile(path.join(root, 'a.ts'), 'class Box {\n  size = 1;\n}\n');
  await fs.writeFile(path.join(root, 'other.ts'), 'Box\n');
  const text = await fs.readFile(path.join(root, 'a.ts'), 'utf8');
  const servers = createLanguageServers({
    log: () => {},
    onDiagnostics: () => {},
    servers: { fake: { match: /\.ts$/, start: () => ({ command: process.execPath, args: [path.join(__dirname, 'fixtures', 'fake-lsp.js')], env: process.env }) } },
  });
  try {
    servers.setRoot(root);
    assert.strictEqual(servers.open('a.ts', text), true);
    const ask = (method, args) => servers.request('a.ts', method, args);
    const position = { line: 0, character: 7 };

    const refs = await ask('textDocument/references', { position });
    assert.strictEqual(refs.count, 2);
    assert.strictEqual(refs.outside, 1);
    assert.deepStrictEqual(refs.files, [{ path: 'a.ts', matches: [
      { line: 1, col: 6, length: 3, preview: 'class Box {', at: 6 },
      { line: 2, col: 6, length: 3, preview: '  size = 1;', at: 6 },
    ] }]);

    assert.deepStrictEqual(await ask('textDocument/prepareRename', { position }), { range: at(0, 6, 9), placeholder: 'abc' });
    const renamed = await ask('textDocument/rename', { position, newName: 'Crate' });
    assert.deepStrictEqual(renamed.files.map((f) => f.path), ['a.ts', 'other.ts']);
    assert.strictEqual(renamed.files[1].edits[0].newText, 'Crate');
    assert.strictEqual(renamed.outside, 0);

    assert.deepStrictEqual(await ask('textDocument/formatting', { options: { tabSize: 2, insertSpaces: true } }), { edits: [{ range: at(0, 0), newText: '  ' }] });
    assert.deepStrictEqual(await ask('textDocument/signatureHelp', { position }), {
      label: 'add(a: number, b: number): number', active: [16, 25], documentation: '',
    });
    assert.deepStrictEqual((await ask('textDocument/documentSymbol', {})).symbols, [
      { name: 'Box', kind: 'Class', container: '', line: 1, col: 6 },
      { name: 'size', kind: 'Field', container: 'Box', line: 2, col: 2 },
    ]);
    // Symbols from outside the opened folder are dropped.
    assert.deepStrictEqual((await ask('workspace/symbol', { query: 'run' })).symbols, [
      { name: 'run', kind: 'Function', container: 'mod', path: 'a.ts', line: 3, col: 4 },
    ]);

    // Edits inside the folder are offered, and so are actions that run a command (which the page may run only because the server offered it); one is fetched when chosen.
    const { actions } = await ask('textDocument/codeAction', { range: at(0, 0, 4), diagnostics: [{ range: at(0, 0, 4), message: 'unused' }] });
    assert.deepStrictEqual(actions.map((a) => a.title), ['Remove unused', 'Needs a command', 'Resolved later', 'Bare command']);
    assert.strictEqual(actions[0].preferred, true);
    assert.deepStrictEqual(actions[2].files, [{ path: 'a.ts', edits: [{ range: at(0, 0, 1), newText: 'Z' }] }]);
    assert.deepStrictEqual(actions.map((a) => a.files.length), [1, 0, 1, 0], 'a command has no edit of its own');
    assert.ok(actions[1].command?.command && actions[3].command?.command, 'and says what to run');

    // Bad questions never reach the server; a file that is not open, or an unknown method, has no answer.
    await assert.rejects(ask('textDocument/references', { position: { line: -1, character: 0 } }), /valid position/);
    await assert.rejects(ask('textDocument/rename', { position, newName: 'two\nlines' }), /valid name/);
    await assert.rejects(ask('textDocument/rangeFormatting', {}), /valid range/);
    assert.strictEqual(await servers.request('other.ts', 'textDocument/references', { position }), null);
    assert.strictEqual(await ask('textDocument/onTypeFormatting', { position }), null, 'a method that is not on the list');
    await assert.rejects(ask('workspace/executeCommand', { command: 'not.offered' }), /not a command the language server offered/);
  } finally {
    servers.dispose();
    await fs.rm(root, { recursive: true });
  }
});
