'use strict';
// Which language server serves a file, finding it on the computer, and the newer requests.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createLanguageServers } = require('../src/main/lsp');

const tmpdir = async () => fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ce-lsp-')));
const at = (line, c0, c1) => ({ start: { line, character: c0 }, end: { line, character: c1 } });
const FAKE = path.join(__dirname, 'fixtures', 'fake-lsp-ide.js');

// An executable the project carries, which runs the fake server.
async function installFake(dir, name) {
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, name);
  await fs.writeFile(file, `#!${process.execPath}\nprocess.argv.splice(1, 1, ${JSON.stringify(FAKE)});\nrequire(${JSON.stringify(FAKE)});\n`);
  await fs.chmod(file, 0o755);
  return file;
}
const make = (settings = {}) => createLanguageServers({ log: () => {}, onDiagnostics: () => {}, settings: () => settings });

test('a server the project carries is used for its language, told the right language name', async () => {
  const root = await tmpdir();
  await installFake(path.join(root, '.venv', 'bin'), 'pylsp');
  await fs.writeFile(path.join(root, 'a.py'), 'def f():\n    pass\n');
  const servers = make();
  try {
    servers.setRoot(root);
    assert.deepStrictEqual(servers.status('a.py'), { available: true, install: servers.status('a.py').install });
    assert.match(servers.status('a.py').install, /pyright|python-lsp-server/);
    assert.strictEqual(servers.open('a.py', 'def f():\n    pass\n'), true);
    const told = JSON.parse((await servers.request('a.py', 'textDocument/hover', { position: { line: 0, character: 0 } })).contents);
    assert.strictEqual(told.opened, 'python');
  } finally {
    servers.dispose();
    await fs.rm(root, { recursive: true });
  }
});

test('without the server installed, the file has no language features and the person is told what to install', async () => {
  const root = await tmpdir();
  const servers = make();
  const path0 = process.env.PATH;
  try {
    process.env.PATH = path.join(root, 'empty');
    servers.setRoot(root);
    assert.strictEqual(servers.open('main.rs', 'fn main() {}'), false);
    const status = servers.status('main.rs');
    assert.strictEqual(status.available, false);
    assert.match(status.install, /rust-analyzer/);
    assert.strictEqual(servers.status('notes.txt'), null, 'a text file has no server to want');
    assert.strictEqual(servers.status('Dockerfile').available, false);
    assert.strictEqual(servers.status('Dockerfile.dev').available, false);
    assert.match(servers.status('Dockerfile').install, /dockerfile-language-server/);
    assert.strictEqual(await servers.request('main.rs', 'textDocument/hover', { position: { line: 0, character: 0 } }), null);
  } finally {
    process.env.PATH = path0;
    servers.dispose();
    await fs.rm(root, { recursive: true });
  }
});

test('commands from settings serve other file types, first, with their arguments', async () => {
  const root = await tmpdir();
  const bin = await installFake(path.join(root, 'tools'), 'zls');
  const servers = make({ 'languageServers.commands': [`zig+zon=${bin} --stdio "two words"`, 'nonsense', '=x', 'py=missing-server'] });
  try {
    servers.setRoot(root);
    assert.strictEqual(servers.status('build.zig').available, true);
    assert.strictEqual(servers.status('x.py').available, false, 'a setting for a missing program says so');
    assert.strictEqual(servers.open('build.zig', 'const x = 1;'), true);
    const told = JSON.parse((await servers.request('build.zig', 'textDocument/hover', { position: { line: 0, character: 0 } })).contents);
    assert.deepStrictEqual(told.args, ['--stdio', 'two words']);
    assert.strictEqual(told.opened, 'zig', 'an unknown language is told its extension');
    assert.strictEqual(servers.open('b.zon', 'x'), true, 'both extensions');
  } finally {
    servers.dispose();
    await fs.rm(root, { recursive: true });
  }
});

test('inlay hints, implementations and call hierarchy come back as plain data', async () => {
  const root = await tmpdir();
  await installFake(path.join(root, 'node_modules', '.bin'), 'vscode-css-language-server');
  await fs.writeFile(path.join(root, 'a.css'), 'a { }\n');
  // The hint request is for css here only because that server name is the easiest to put in the project.
  const text = 'let a = f(1);\nlet b = 2;\nx\n';
  await fs.writeFile(path.join(root, 'a.py'), text);
  await fs.writeFile(path.join(root, 'impl.py'), '\n\n\n\n  impl\n');
  await installFake(path.join(root, '.venv', 'bin'), 'pylsp');
  const servers = make();
  try {
    servers.setRoot(root);
    servers.open('a.py', text);
    const ask = (method, args) => servers.request('a.py', method, args);
    const position = { line: 0, character: 4 };

    assert.deepStrictEqual((await ask('textDocument/inlayHint', { range: at(0, 0, 3) })).hints, [
      { position: { line: 0, character: 5 }, label: 'count:', kind: 'parameter', left: false, right: true },
      { position: { line: 1, character: 2 }, label: ': number', kind: 'type', left: false, right: false },
    ], 'bad positions and empty labels are dropped');
    await assert.rejects(ask('textDocument/inlayHint', {}), /valid range/);

    assert.deepStrictEqual(await ask('textDocument/implementation', { position }), { path: 'impl.py', range: at(4, 2, 6) });
    assert.deepStrictEqual(await ask('textDocument/typeDefinition', { position }), { outside: true });

    const incoming = await ask('callHierarchy/incoming', { position });
    assert.strictEqual(incoming.count, 2);
    assert.strictEqual(incoming.outside, 1);
    assert.deepStrictEqual(incoming.files[0].path, 'a.py');
    assert.deepStrictEqual(incoming.files[0].matches.map((m) => m.line), [4, 6]);
    const outgoing = await ask('callHierarchy/outgoing', { position });
    assert.deepStrictEqual(outgoing.files.map((f) => [f.path, f.matches.map((m) => m.line)]), [['a.py', [7]]]);
  } finally {
    servers.dispose();
    await fs.rm(root, { recursive: true });
  }
});

test('the server is told the settings it asks about', async () => {
  const root = await tmpdir();
  const goBin = path.join(root, 'bin');
  await installFake(goBin, 'gopls');
  const path0 = process.env.PATH;
  const servers = make({ 'editor.inlayHints': true });
  try {
    process.env.PATH = `${goBin}${path.delimiter}${path0}`;
    servers.setRoot(root);
    assert.strictEqual(servers.open('main.go', 'package main\n'), true);
    await servers.request('main.go', 'textDocument/hover', { position: { line: 0, character: 0 } }); // starts the server
    await new Promise((resolve) => setTimeout(resolve, 300)); // it asks for its settings once running
    const told = JSON.parse((await servers.request('main.go', 'textDocument/hover', { position: { line: 0, character: 0 } })).contents);
    assert.strictEqual(told.opened, 'go');
    assert.strictEqual(told.configuration[0].hints.parameterNames, true);
    assert.strictEqual(told.configuration[1], null, 'a section nobody set is empty');
  } finally {
    process.env.PATH = path0;
    servers.dispose();
    await fs.rm(root, { recursive: true });
  }
});
