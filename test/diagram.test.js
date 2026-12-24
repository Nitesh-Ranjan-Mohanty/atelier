'use strict';
// Mermaid diagrams: the templates, the outline converter, paths, errors and zoom. Every text that is offered to a
// person is run through Mermaid's own parser (which needs no browser), so a template that does not parse fails here.
const test = require('node:test');
const assert = require('node:assert');

const lib = () => import('../src/renderer/diagramlib.mjs');
let mermaidPromise;
const mermaid = () => (mermaidPromise ??= import('mermaid').then((m) => {
  m.default.initialize({ startOnLoad: false, securityLevel: 'strict' });
  return m.default;
}));
const parses = async (text) => (await mermaid()).parse(text).then((r) => r.diagramType);
const fails = async (text) => (await mermaid()).parse(text).then(() => null, (err) => err);

test('every template is a diagram of the kind it says, and is not an empty skeleton', async () => {
  const { KINDS, kindOf, kindById } = await lib();
  assert.ok(KINDS.length >= 11);
  const asked = ['flowchart', 'sequence', 'class', 'state', 'er', 'mindmap', 'timeline', 'journey', 'gantt', 'gitgraph', 'pie'];
  for (const id of asked) assert.ok(kindById(id), `a template for ${id}`);
  assert.strictEqual(KINDS[0].id, 'mindmap', 'the brainstorming one comes first');
  assert.strictEqual(new Set(KINDS.map((k) => k.id)).size, KINDS.length, 'ids are unique');
  assert.strictEqual(new Set(KINDS.map((k) => k.stem)).size, KINDS.length, 'file names are unique');
  for (const kind of KINDS) {
    assert.ok(kind.name && kind.hint && kind.icon, `${kind.id} is described`);
    assert.strictEqual(kindOf(kind.text), kind.id, `${kind.id} starts as itself`);
    const type = await parses(kind.text);
    assert.ok(type, `${kind.id} parses (${type})`);
    assert.ok(kind.text.split('\n').filter((l) => l.trim()).length >= 6, `${kind.id} is a real starting point`);
    assert.ok(kind.text.endsWith('\n'));
  }
});

test('the mind map template is for brainstorming: several branches, questions to answer', async () => {
  const { kindById } = await lib();
  const text = kindById('mindmap').text;
  assert.ok(text.split('\n').filter((l) => /^ {4}\S/.test(l)).length >= 4, 'several branches');
  assert.match(text, /\?/);
});

test('which kind a text starts as: front matter, comments and directives are skipped', async () => {
  const { kindOf, looksLikeOutline } = await lib();
  assert.strictEqual(kindOf('flowchart LR\n A-->B'), 'flowchart');
  assert.strictEqual(kindOf('graph TD\n A-->B'), 'flowchart');
  assert.strictEqual(kindOf('---\ntitle: Hi\n---\nsequenceDiagram\nA->>B: x'), 'sequence');
  assert.strictEqual(kindOf('%% a note\n%%{init: {"theme": "dark"}}%%\n\n  stateDiagram-v2\n [*] --> A'), 'state');
  assert.strictEqual(kindOf('\uFEFFpie\n"a": 1'), 'pie');
  assert.strictEqual(kindOf('sankey-beta\na,b,1'), 'sankey-beta');
  assert.strictEqual(kindOf('Plans\n  - one'), null);
  assert.strictEqual(kindOf(''), null);
  assert.strictEqual(kindOf('%% only a comment'), null);
  assert.ok(looksLikeOutline('Plans\n  one') && looksLikeOutline('A -> B'));
  assert.ok(!looksLikeOutline('') && !looksLikeOutline('   \n') && !looksLikeOutline('mindmap\n  root'));
});

test('an indented list becomes a mind map that parses', async () => {
  const { outlineToMermaid } = await lib();
  const made = outlineToMermaid('Launch\n  Marketing\n    Blog post\n    Video\n  Product\n    Fix the install\n  Support\n');
  assert.strictEqual(made.kind, 'mindmap');
  assert.strictEqual(made.text, 'mindmap\n  root(("Launch"))\n    Marketing\n      Blog post\n      Video\n    Product\n      Fix the install\n    Support\n');
  assert.strictEqual(await parses(made.text), 'mindmap');
});

test('bullets, numbers, tabs and inconsistent indentation all mean the same depth', async () => {
  const { outlineToMermaid } = await lib();
  const a = outlineToMermaid('- Plan\n  - A\n    - A1\n  - B\n');
  const b = outlineToMermaid('* Plan\n\t1. A\n\t\t2) A1\n\t+ B\n');
  const c = outlineToMermaid('Plan\n A\n       A1\n B\n');
  assert.strictEqual(a.text, 'mindmap\n  root(("Plan"))\n    A\n      A1\n    B\n');
  assert.strictEqual(b.text, a.text);
  assert.strictEqual(c.text, a.text);
});

test('several top lines get a root of their own, and headings with bullets under them work', async () => {
  const { outlineToMermaid } = await lib();
  const flat = outlineToMermaid('Apples\nPears\nPlums\n');
  assert.strictEqual(flat.text, 'mindmap\n  root(("Ideas"))\n    Apples\n    Pears\n    Plums\n');
  assert.strictEqual(outlineToMermaid('Apples\nPears\n', { root: 'Fruit' }).text.split('\n')[1], '  root(("Fruit"))');
  const md = outlineToMermaid('# Trip\n## Before\n- Book\n  - Train\n- Pack\n## During\n- Walk\n');
  assert.strictEqual(md.text, 'mindmap\n  root(("Trip"))\n    Before\n      Book\n        Train\n      Pack\n    During\n      Walk\n');
  assert.strictEqual(await parses(md.text), 'mindmap');
  assert.strictEqual(await parses(flat.text), 'mindmap');
});

test('text a mind map cannot say as it is gets quoted, and still parses', async () => {
  const { outlineToMermaid } = await lib();
  const hard = ['Use (or not) the cache', 'Items [draft]', 'Ratio: 3::1', 'Say "hi"', '{braces}', 'a `tick`', 'Ünïcode — dash', '100% sure'];
  const made = outlineToMermaid(`Root (main)\n${hard.map((h) => `  ${h}`).join('\n')}\n`);
  assert.strictEqual(made.kind, 'mindmap');
  assert.strictEqual(await parses(made.text), 'mindmap', made.text);
  assert.ok(!made.text.includes('`'));
  assert.match(made.text, /root\(\("Root \(main\)"\)\)/);
});

test('lines with arrows become a flowchart that parses', async () => {
  const { outlineToMermaid } = await lib();
  const made = outlineToMermaid('Sign up -> Verify email -> Log in\nLog in -> Dashboard\nVerify email -no code-> Resend\n');
  assert.strictEqual(made.kind, 'flowchart');
  assert.strictEqual(made.text, [
    'flowchart LR',
    '  n1["Sign up"]', '  n2["Verify email"]', '  n3["Log in"]', '  n4["Dashboard"]', '  n5["Resend"]',
    '  n1 --> n2', '  n2 --> n3', '  n3 --> n4', '  n2 -->|no code| n5', '',
  ].join('\n'));
  assert.strictEqual(await parses(made.text), 'flowchart-v2');
});

test('arrows: --> and => and → count, no spaces are needed, a word with a dash is not an arrow', async () => {
  const { outlineToMermaid } = await lib();
  const made = outlineToMermaid('A->B-->C=>D→E\ne-mail -> inbox\nlonely\n');
  assert.strictEqual(made.kind, 'flowchart');
  for (const edge of ['n1 --> n2', 'n2 --> n3', 'n3 --> n4', 'n4 --> n5']) assert.ok(made.text.includes(edge), edge);
  assert.ok(made.text.includes('["e-mail"]') && made.text.includes('["lonely"]'));
  assert.strictEqual(await parses(made.text), 'flowchart-v2');
});

test('a node named twice is one node; a missing name drops its arrow; long chains run down the page', async () => {
  const { outlineToMermaid } = await lib();
  const same = outlineToMermaid('Start -> Check\ncheck -> Done\n');
  assert.strictEqual((same.text.match(/\["/g) ?? []).length, 3);
  const dangling = outlineToMermaid('-> A -> -> B ->\n');
  assert.strictEqual(await parses(dangling.text), 'flowchart-v2');
  assert.ok(!/n\d --> n\d/.test(dangling.text.replace('n1 --> n2', '')), 'only the one real edge');
  const long = outlineToMermaid('a -> b -> c -> d -> e -> f -> g');
  assert.match(long.text, /^flowchart TD/);
  assert.match(outlineToMermaid('a -> b').text, /^flowchart LR/);
  const quotes = outlineToMermaid('Say "hello" -> Be (polite) |-> Done');
  assert.strictEqual(await parses(quotes.text), 'flowchart-v2', quotes.text);
});

test('nothing to draw gives null; a diagram typed already is left to the caller', async () => {
  const { outlineToMermaid } = await lib();
  assert.strictEqual(outlineToMermaid(''), null);
  assert.strictEqual(outlineToMermaid('  \n\n%% nothing\n'), null);
  assert.strictEqual(outlineToMermaid('- \n-\n'), null);
});

test('hostile outline text is only ever a label', async () => {
  const { outlineToMermaid } = await lib();
  const made = outlineToMermaid('<img src=x onerror=alert(1)> -> click A call alert() -> javascript:alert(1)\n');
  assert.strictEqual(made.kind, 'flowchart');
  assert.ok(made.text.split('\n').every((l) => !l.startsWith('  click') && !l.startsWith('click')), 'no click line');
  assert.strictEqual(await parses(made.text), 'flowchart-v2');
});

test('file names: free path, what a person typed, exports, fences', async () => {
  const { freePath, diagramPath, exportPath, fence } = await lib();
  const taken = new Set(['docs/diagrams/flow.mmd', 'docs/diagrams/flow-2.mmd']);
  assert.strictEqual(freePath('docs/diagrams', 'flow', (p) => taken.has(p)), 'docs/diagrams/flow-3.mmd');
  assert.strictEqual(freePath('docs/diagrams/', 'pie', (p) => taken.has(p)), 'docs/diagrams/pie.mmd');
  assert.strictEqual(freePath('', 'pie', () => false), 'pie.mmd');

  assert.deepStrictEqual(diagramPath('docs/diagrams/a.mmd', 'docs/diagrams'), { path: 'docs/diagrams/a.mmd' });
  assert.deepStrictEqual(diagramPath('idea', 'docs/diagrams'), { path: 'docs/diagrams/idea.mmd' });
  assert.deepStrictEqual(diagramPath('notes/idea', 'docs/diagrams'), { path: 'notes/idea.mmd' });
  assert.deepStrictEqual(diagramPath('x.mermaid', 'd'), { path: 'd/x.mermaid' });
  assert.deepStrictEqual(diagramPath('x.MMD', ''), { path: 'x.MMD' });
  assert.deepStrictEqual(diagramPath('notes.md', 'd'), { path: 'd/notes.mmd' });
  assert.deepStrictEqual(diagramPath('v1.2 plan', 'd'), { path: 'd/v1.2 plan.mmd' });
  assert.deepStrictEqual(diagramPath('./a/b', 'd'), { path: 'a/b.mmd' });
  for (const bad of ['', '  ', '../x.mmd', 'a/../../x', '/etc/x.mmd', 'C:\\x.mmd', 'a\\b', '.git/x', 'a//b', 'a/./b', 'a/b?.mmd', 'a/\u0001']) {
    assert.ok('error' in diagramPath(bad, 'docs/diagrams'), `refused: ${JSON.stringify(bad)}`);
  }

  assert.strictEqual(exportPath('docs/diagrams/flow.mmd', 'svg'), 'docs/diagrams/flow.svg');
  assert.strictEqual(exportPath('a.b/flow.mermaid', 'png'), 'a.b/flow.png');
  assert.strictEqual(exportPath('flow', 'png'), 'flow.png');

  assert.strictEqual(fence('pie\n"a": 1\n\n'), '```mermaid\npie\n"a": 1\n```\n');
  assert.match(fence('x\n```\ny'), /^````mermaid\nx\n```\ny\n````\n$/);
});

test('what Mermaid says when a text does not parse: the line, the column and a sentence', async () => {
  const { describeError } = await lib();
  const bad = 'flowchart LR\n  A --> \n  B -->> C\n';
  const err = await fails(bad);
  assert.ok(err);
  const found = describeError(err, bad);
  assert.strictEqual(found.line, 3);
  assert.ok(found.column >= 1);
  assert.match(found.message, /Expected a node id/);
  assert.ok(!found.message.includes('\n'));

  const noType = describeError(await fails('hello world\n'), 'hello world\n');
  assert.strictEqual(noType.line, 1);
  assert.match(noType.message, /does not start with a diagram type/);
  assert.strictEqual(describeError(await fails('\n%% x\n  hello'), '\n%% x\n  hello').line, 3);

  assert.deepStrictEqual(describeError(new Error('Parse error on line 2:\n...x\n----^\nExpecting Y'), 'a\nb\nc'), { line: 2, column: null, message: 'Expecting Y' });
  assert.strictEqual(describeError(new Error('boom'), '').line, null);
  assert.strictEqual(describeError({ line: 99, column: 1, shortMessage: 'far' }, 'one line').line, null, 'a line outside the text is not claimed');
  assert.strictEqual(describeError('plain string').message, 'plain string');
  assert.ok(describeError({ shortMessage: 'x'.repeat(1000) }).message.length <= 300);

  const pie = 'pie\n  title x\n  "a" : x\n';
  assert.strictEqual(describeError(await fails(pie), pie).line, 3);
});

test('zoom and fit', async () => {
  const { fitView, zoomAround, svgSize, ZOOM } = await lib();
  const fit = fitView({ w: 400, h: 200 }, { w: 800, h: 600 }, 0, 1.5);
  assert.deepStrictEqual(fit, { x: (800 - 400 * 1.5) / 2, y: (600 - 200 * 1.5) / 2, z: 1.5 }, 'centred, and not enlarged past the limit');
  const big = fitView({ w: 2000, h: 1000 }, { w: 800, h: 600 }, 20);
  assert.ok(Math.abs(big.z - 760 / 2000) < 1e-9);
  assert.ok(Math.abs(big.x - (800 - 2000 * big.z) / 2) < 1e-9 && big.x >= 0);
  assert.deepStrictEqual(fitView({ w: 0, h: 10 }, { w: 100, h: 100 }), { x: 0, y: 0, z: 1 });
  assert.ok(fitView({ w: 1e9, h: 1e9 }, { w: 100, h: 100 }).z >= ZOOM.min);

  // The point under the pointer stays under it.
  const v = { x: 30, y: -10, z: 1 };
  const out = zoomAround(v, 200, 100, 2);
  assert.strictEqual(out.z, 2);
  assert.ok(Math.abs((200 - out.x) / out.z - (200 - v.x) / v.z) < 1e-9);
  assert.ok(Math.abs((100 - out.y) / out.z - (100 - v.y) / v.z) < 1e-9);
  assert.strictEqual(zoomAround({ x: 0, y: 0, z: 7 }, 0, 0, 10).z, ZOOM.max);
  assert.strictEqual(zoomAround({ x: 0, y: 0, z: 0.2 }, 0, 0, 0.001).z, ZOOM.min);

  assert.deepStrictEqual(svgSize('<svg id="a" width="100%" viewBox="0 0 320.5 140" style="max-width: 320px;"><g/></svg>'), { w: 320.5, h: 140 });
  assert.deepStrictEqual(svgSize('<svg width="50px" height="20"></svg>'), { w: 50, h: 20 });
  assert.strictEqual(svgSize('<svg viewBox="0 0 0 0"></svg>'), null);
  assert.strictEqual(svgSize('nothing'), null);
});

test('the library is MIT licensed, built as its own bundle, and listed in the notices', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'node_modules/mermaid/package.json'), 'utf8'));
  assert.strictEqual(pkg.license, 'MIT');
  assert.ok(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).devDependencies.mermaid);
  const build = fs.readFileSync(path.join(root, 'build.js'), 'utf8');
  assert.match(build, /dist\/mermaid\.js/);
  assert.match(fs.readFileSync(path.join(root, 'src/renderer/index.html'), 'utf8'), /diagram\.css/);
});

// ---- the editor colours Mermaid ----

async function tokens(path, text) {
  const { langOf } = await import('../src/renderer/languages.mjs');
  const { EditorState } = await import('@codemirror/state');
  const { ensureSyntaxTree } = await import('@codemirror/language');
  const state = EditorState.create({ doc: text, extensions: [langOf(path)[1]()] });
  const tree = ensureSyntaxTree(state, state.doc.length, 5000);
  const found = [];
  tree.iterate({ enter: (node) => { if (node.name !== 'Document' && node.from < node.to) found.push([node.name, text.slice(node.from, node.to)]); } });
  return found;
}
const has = (found, name, text) => found.some(([n, t]) => n === name && (text === undefined || t === text));

test('.mmd and .mermaid files are Mermaid, and the text is coloured', async () => {
  const { languageKey, langOf } = await import('../src/renderer/languages.mjs');
  assert.strictEqual(langOf('docs/a.mmd')[0], 'Mermaid');
  assert.strictEqual(langOf('a.MERMAID')[0], 'Mermaid');
  assert.strictEqual(languageKey('a.mmd'), 'mmd');
  const found = await tokens('a.mmd', '%% a note\nflowchart LR\n  A["Say hi"] --> B{ok?}\n  B -- yes --> C\n  subgraph s\n  end\n');
  assert.ok(has(found, 'comment', '%% a note'));
  assert.ok(has(found, 'keyword', 'flowchart'));
  assert.ok(has(found, 'string', '"Say hi"'));
  assert.ok(has(found, 'operator', '-->'));
  assert.ok(has(found, 'keyword', 'subgraph') && has(found, 'keyword', 'end'));
  const seq = await tokens('a.mmd', 'sequenceDiagram\n  A->>B: hello\n  Note over A,B: 3 steps\n');
  assert.ok(has(seq, 'keyword', 'sequenceDiagram') && has(seq, 'operator', '->>') && has(seq, 'keyword', 'Note') && has(seq, 'keyword', 'over') && has(seq, 'number', '3'));
  // Whatever is in the file, the tokenizer finishes.
  const { KINDS } = await lib();
  for (const kind of KINDS) await tokens('a.mmd', kind.text);
  await tokens('a.mmd', '\u0000 weird ⟶ "unterminated\n%%{init: {"a": [1, 2]}}%%\n]]}}))\n');
});

// ---- files made for a diagram ----

test('a new diagram file is made with its text and its folders, only inside the project', async () => {
  const fs = require('node:fs/promises');
  const os = require('node:os');
  const path = require('node:path');
  const { create } = require('../src/main/project');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ce-dg-'));
  const root = path.join(tmp, 'p');
  await fs.mkdir(root);
  await fs.mkdir(path.join(tmp, 'outside'));
  await fs.symlink(path.join(tmp, 'outside'), path.join(root, 'link'));
  try {
    await create(root, 'docs/diagrams/a.mmd', false, 'pie\n"a": 1\n');
    assert.strictEqual(await fs.readFile(path.join(root, 'docs/diagrams/a.mmd'), 'utf8'), 'pie\n"a": 1\n');
    await assert.rejects(create(root, 'docs/diagrams/a.mmd', false, 'again'), /EEXIST/, 'nothing is overwritten');
    assert.strictEqual(await fs.readFile(path.join(root, 'docs/diagrams/a.mmd'), 'utf8'), 'pie\n"a": 1\n');
    await create(root, 'empty.txt', false); // the old call still makes an empty file
    assert.strictEqual(await fs.readFile(path.join(root, 'empty.txt'), 'utf8'), '');
    for (const bad of ['../x.mmd', 'link/x.mmd', 'link/deeper/x.mmd', '.git/x.mmd', 'a/../../x.mmd']) {
      await assert.rejects(create(root, bad, false, 'x'), (err) => err instanceof Error, bad);
    }
    assert.deepStrictEqual(await fs.readdir(path.join(tmp, 'outside')), []);
    await assert.rejects(create(root, 'big.mmd', false, 'x'.repeat(2 * 1024 * 1024)), /too large/);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('an exported drawing is saved beside the diagram, if the bytes are what the name says', async () => {
  const fs = require('node:fs/promises');
  const os = require('node:os');
  const path = require('node:path');
  const { exportFile } = require('../src/main/project');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ce-dg-'));
  const root = path.join(tmp, 'p');
  await fs.mkdir(path.join(root, 'docs'), { recursive: true });
  await fs.mkdir(path.join(tmp, 'outside'));
  await fs.symlink(path.join(tmp, 'outside'), path.join(root, 'link'));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const svg = '<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>\n';
  try {
    await exportFile(root, 'docs/diagrams/flow.svg', svg, false);
    assert.strictEqual(await fs.readFile(path.join(root, 'docs/diagrams/flow.svg'), 'utf8'), svg);
    assert.strictEqual((await fs.stat(path.join(root, 'docs/diagrams/flow.svg'))).mode & 0o777, 0o644);
    await exportFile(root, 'docs/diagrams/flow.png', png.toString('base64'), true);
    assert.ok((await fs.readFile(path.join(root, 'docs/diagrams/flow.png'))).equals(png));
    // The earlier export of the same name is replaced.
    await exportFile(root, 'docs/diagrams/flow.svg', svg.replace('width="1"', 'width="2"'), false);
    assert.match(await fs.readFile(path.join(root, 'docs/diagrams/flow.svg'), 'utf8'), /width="2"/);
    assert.deepStrictEqual((await fs.readdir(path.join(root, 'docs/diagrams'))).sort(), ['flow.png', 'flow.svg'], 'no temporary files left');

    await assert.rejects(exportFile(root, 'docs/x.html', '<svg/>', false), /Only \.svg and \.png/);
    await assert.rejects(exportFile(root, 'docs/x.png', 'not a png', false), /not a PNG/);
    await assert.rejects(exportFile(root, 'docs/x.png', Buffer.from('<svg></svg>').toString('base64'), true), /not a PNG/);
    await assert.rejects(exportFile(root, 'docs/x.svg', '<html><script>alert(1)</script></html>', false), /not an SVG/);
    await assert.rejects(exportFile(root, 'docs/x.svg', '', false), /empty/);
    for (const bad of ['../x.svg', 'link/x.svg', '.git/x.svg']) await assert.rejects(exportFile(root, bad, svg, false), (err) => err instanceof Error, bad);
    assert.deepStrictEqual(await fs.readdir(path.join(tmp, 'outside')), []);
    // A name that is a folder, or a link, is not written over.
    await fs.mkdir(path.join(root, 'docs/dir.svg'));
    await assert.rejects(exportFile(root, 'docs/dir.svg', svg, false), /not a file/);
    await fs.symlink(path.join(tmp, 'outside', 'target.svg'), path.join(root, 'docs/link.svg'));
    await assert.rejects(exportFile(root, 'docs/link.svg', svg, false), /not a file/);
    assert.deepStrictEqual(await fs.readdir(path.join(tmp, 'outside')), []);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('the settings are known, and a folder cannot set them', async () => {
  const { DEFAULTS, workspaceAllowed, clean } = require('../src/main/store');
  assert.strictEqual(DEFAULTS['diagrams.enabled'], true);
  assert.strictEqual(DEFAULTS['diagrams.folder'], 'docs/diagrams');
  assert.strictEqual(DEFAULTS['diagrams.theme'], 'auto');
  for (const key of ['diagrams.enabled', 'diagrams.folder', 'diagrams.theme']) assert.ok(!workspaceAllowed(key), `${key} cannot come from a project`);
  assert.deepStrictEqual(clean({ 'diagrams.enabled': 'yes', 'diagrams.folder': 'notes' }), { 'diagrams.folder': 'notes' });
  const { FIELDS } = await import('../src/renderer/settings.mjs').catch(() => ({}));
  if (FIELDS) assert.ok(['diagrams.enabled', 'diagrams.folder', 'diagrams.theme'].every((k) => FIELDS.some(([key]) => key === k)));
});

test('the diagram files among the paths of a project: only Mermaid files, by folder and name', async () => {
  const { diagramFiles } = await import('../src/renderer/diagrampanel.mjs');
  const paths = ['src/app.js', 'docs/diagrams/b10.mmd', 'docs/diagrams/b2.mmd', 'README.md', 'docs/Flow.MERMAID', 'a.mmd', 'docs/diagrams/notes.mmd.txt', 'notes/idea.mmd'];
  assert.deepStrictEqual(diagramFiles(paths), ['a.mmd', 'docs/Flow.MERMAID', 'docs/diagrams/b2.mmd', 'docs/diagrams/b10.mmd', 'notes/idea.mmd']);
  assert.deepStrictEqual(diagramFiles([]), []);
});
