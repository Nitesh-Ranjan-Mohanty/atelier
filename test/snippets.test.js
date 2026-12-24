'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jsonc = require('../src/main/jsonc');
const snippets = require('../src/main/snippets');

test('JSON with comments and trailing commas is read, and strings are left alone', () => {
  assert.deepStrictEqual(jsonc.parse('{\n // a comment\n "a": 1, /* inline */ "b": [1, 2,],\n}'), { a: 1, b: [1, 2] });
  assert.deepStrictEqual(jsonc.parse('{"url": "http://x//y", "q": "a /* not */ b", "c": ",}"}'), { url: 'http://x//y', q: 'a /* not */ b', c: ',}' });
  assert.deepStrictEqual(jsonc.parse('\ufeff{"a": "\\" // still a string"}'), { a: '" // still a string' });
  assert.deepStrictEqual(jsonc.parse(''), {});
  assert.deepStrictEqual(jsonc.parse('  // only a comment\n'), {});
  assert.throws(() => jsonc.parse('{"a": }'));
});

test('snippet files in VS Code format: a prefix or several, a body as text or lines, a scope', () => {
  const text = `{
    // a comment
    "Log": { "prefix": ["log", "cl"], "body": ["console.log($1);", "$0"], "description": "Print", "scope": "javascript, typescript" },
    "Todo": { "prefix": "todo", "body": "// TODO: $1" },
    "No prefix": { "body": "x" },
    "No body": { "prefix": "nb" },
    "Not an object": 5,
  }`;
  const list = snippets.parse(text, { source: 'user', file: 'x.code-snippets' });
  assert.deepStrictEqual(list.map((s) => [s.name, s.prefixes, s.body, s.scope]), [
    ['Log', ['log', 'cl'], 'console.log($1);\n$0', ['javascript', 'typescript']],
    ['Todo', ['todo'], '// TODO: $1', null],
  ]);
  assert.strictEqual(list[0].description, 'Print');
  assert.strictEqual(list[1].description, 'Todo', 'the name stands in for a missing description');
  const own = snippets.parse('{"A": {"prefix": "a", "body": "b", "scope": "go"}}', { language: 'python', source: 'user', file: 'python.json' });
  assert.deepStrictEqual(own[0].scope, ['python'], 'in a language file, the file says the language');
  assert.deepStrictEqual(snippets.parse('not json', { source: 'user', file: 'x' }), []);
  assert.deepStrictEqual(snippets.parse('[1, 2]', { source: 'user', file: 'x' }), []);
  assert.strictEqual(snippets.fileName('JavaScript'), 'javascript.json');
  assert.strictEqual(snippets.fileName('global'), 'global.code-snippets');
  assert.strictEqual(snippets.fileName('../../etc'), 'etc.json', 'a name cannot leave the folder');
  assert.ok(jsonc.parse(snippets.template('python')) && Object.keys(jsonc.parse(snippets.template('python'))).length === 0, 'the starting file parses, with the example commented out');
});

test('snippets are loaded from the user folder and from the project', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snip-'));
  const user = path.join(dir, 'user');
  const root = path.join(dir, 'project');
  fs.mkdirSync(user);
  fs.mkdirSync(path.join(root, '.vscode'), { recursive: true });
  fs.mkdirSync(path.join(root, '.atelier/snippets'), { recursive: true });
  fs.writeFileSync(path.join(user, 'go.json'), '{"Err": {"prefix": "ee", "body": "if err != nil {\\n\\t$1\\n}"}}');
  fs.writeFileSync(path.join(user, 'notes.txt'), 'ignored');
  fs.writeFileSync(path.join(user, 'all.code-snippets'), '{"Sig": {"prefix": "sig", "body": "-- me"}}');
  fs.writeFileSync(path.join(root, '.vscode/team.code-snippets'), '{"T": {"prefix": "tt", "body": "team", "scope": "go"}}');
  fs.writeFileSync(path.join(root, '.vscode/settings.json'), '{"prefix": "no"}');
  fs.writeFileSync(path.join(root, '.atelier/snippets/ts.json'), '{"U": {"prefix": "uu", "body": "ts"}}');
  const list = await snippets.load({ userDir: user, root });
  assert.deepStrictEqual(list.map((s) => `${s.source}:${s.file}:${s.prefixes[0]}`).sort(), ['project:team.code-snippets:tt', 'project:ts.json:uu', 'user:all.code-snippets:sig', 'user:go.json:ee']);
  assert.deepStrictEqual((await snippets.load({ userDir: path.join(dir, 'missing'), root: null })), [], 'no folder is no snippets');
});

test('a body becomes a template: tab stops, choices, variables and escapes', async () => {
  const { toTemplate, variablesFor, appliesTo } = await import('../src/renderer/usersnippets.mjs');
  const vars = variablesFor({ path: 'src/app/widget.test.js', selection: 'picked', line: 7, now: new Date(2026, 0, 5, 9, 3, 4), uuid: () => 'U-1' });
  assert.strictEqual(toTemplate('a $1 b ${2:def} $0', vars), 'a ${1} b ${2:def} ${0}');
  assert.strictEqual(toTemplate(['if ($1) {', '\t$2', '}'], vars), 'if (${1}) {\n\t${2}\n}', 'lines are joined');
  assert.strictEqual(toTemplate('${1|one,two,three|} x', vars), '${1:one} x', 'a choice stands in as its first value');
  assert.strictEqual(toTemplate('$TM_FILENAME / ${TM_FILENAME_BASE} / $TM_DIRECTORY', vars), 'widget.test.js / widget.test / src/app');
  assert.strictEqual(toTemplate('© $CURRENT_YEAR-$CURRENT_MONTH-$CURRENT_DATE $CURRENT_HOUR:$CURRENT_MINUTE:$CURRENT_SECOND', vars), '© 2026-01-05 09:03:04');
  assert.strictEqual(toTemplate('${TM_LINE_NUMBER} ${SELECTION} $UUID', vars), '7 picked U-1');
  assert.strictEqual(toTemplate('${UNKNOWN:fallback} and $WHATEVER', vars), 'fallback and WHATEVER', 'an unknown variable gives its default, or its name');
  assert.strictEqual(toTemplate('${TM_FILENAME/(.*)\\..+$/$1/}', vars), 'widget.test.js', 'a transform is dropped, the value is kept');
  assert.strictEqual(toTemplate('cost: \\$5 and $1', vars), 'cost: $5 and ${1}', 'an escaped dollar is a dollar');
  assert.strictEqual(toTemplate('${SELECTION}', variablesFor({ selection: 'a{b}c' })), 'abc', 'braces in a value cannot make a tab stop');
  assert.strictEqual(vars.CURRENT_MONTH_NAME_SHORT, 'Jan');
  assert.strictEqual(vars.CURRENT_YEAR_SHORT, '26');
  assert.strictEqual(appliesTo({ scope: null }, 'py'), true);
  assert.strictEqual(appliesTo({ scope: ['javascript', 'typescript'] }, 'ts'), true, 'a VS Code language name covers its extensions');
  assert.strictEqual(appliesTo({ scope: ['javascript'] }, 'py'), false);
  assert.strictEqual(appliesTo({ scope: ['py'] }, 'py'), true, 'an extension also works');
});

test('Emmet wraps text, and tags are renamed in pairs and removed with their content kept', async () => {
  const { wrapWith } = await import('../src/renderer/emmet.mjs');
  assert.deepStrictEqual(wrapWith('div', 'hello'), { text: '<div>hello</div>', cursor: null });
  assert.deepStrictEqual(wrapWith('a', 'link'), { text: '<a href="">link</a>', cursor: 9 }, 'the text goes between the tags, the href is left to fill in');
  assert.strictEqual(wrapWith('ul>li', 'one\ntwo').text, '<ul>\n  <li>\n    one\n    two\n  </li>\n</ul>');
  assert.strictEqual(wrapWith('img', 'x'), null, 'a tag with nothing inside cannot wrap');
  assert.strictEqual(wrapWith('???', 'x'), null);

  const { linkedEdits, tagPair, removeTag } = await import('../src/renderer/linkedtags.mjs');
  const { EditorState } = await import('@codemirror/state');
  const { html } = await import('@codemirror/lang-html');
  const { javascript } = await import('@codemirror/lang-javascript');
  const make = (doc, ext = html()) => EditorState.create({ doc, extensions: [ext] });
  const rename = (doc, at, del, insert, ext) => {
    const before = make(doc, ext);
    const tr = before.update({ changes: { from: at, to: at + del, insert } });
    const edits = linkedEdits(before, tr.changes, tr.state);
    return tr.state.update({ changes: edits }).state.doc.toString();
  };
  assert.strictEqual(rename('<div><p>hi</p></div>', 6, 1, 'span'), '<div><span>hi</span></div>', 'typing in the opening name changes the closing one');
  assert.strictEqual(rename('<div><p>hi</p></div>', 12, 1, 'b'), '<div><b>hi</b></div>', 'and the other way round');
  assert.strictEqual(rename('<div class="a">x</div>', 6, 0, 'z'), '<div czlass="a">x</div>', 'an edit outside the name changes nothing else');
  assert.strictEqual(rename('<div>x</div>', 1, 3, ''), '<>x</div>', 'a name emptied is not copied');
  assert.strictEqual(rename('<ul><li>a</li></ul>', 2, 1, 'x'), '<ux><li>a</li></ux>');
  assert.strictEqual(rename('<Card><Item/></Card>', 5, 0, 's', javascript({ jsx: true })), '<Cards><Item/></Cards>', 'JSX components too');
  assert.strictEqual(tagPair(make('<br>text'), 2), null, 'a tag with no partner has nothing linked');
  const doc = '<ul>\n  <li>one <b>two</b></li>\n</ul>';
  const state = make(doc).update({ selection: { anchor: doc.indexOf('two') } }).state;
  assert.strictEqual(state.update(removeTag(state)).state.doc.toString(), '<ul>\n  <li>one two</li>\n</ul>', 'the nearest element goes, its content stays');
  assert.strictEqual(removeTag(make('plain text')), null);
});
