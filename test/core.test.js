'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const project = require('../src/main/project');

test('file access stays inside the folder and detects outside edits', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ce-'));
  const root = path.join(tmp, 'root');
  await fs.mkdir(path.join(root, 'node_modules'), { recursive: true });
  await fs.writeFile(path.join(tmp, 'secret'), 's');
  await fs.writeFile(path.join(root, 'a.js'), '1');
  await fs.writeFile(path.join(root, 'node_modules', 'x.js'), '');
  await fs.symlink(path.join(tmp, 'secret'), path.join(root, 'link'));

  assert.deepStrictEqual(await project.list(root), ['a.js']);
  await assert.rejects(project.read(root, '../secret'), /outside/);
  await assert.rejects(project.read(root, 'link'), /outside/);
  await assert.rejects(project.write(root, '../secret', 'x', null), /outside/);

  const { mtime } = await project.read(root, 'a.js');
  await fs.utimes(path.join(root, 'a.js'), new Date(), new Date(Date.now() + 5000));
  assert.deepStrictEqual(await project.write(root, 'a.js', '2', mtime), { conflict: true });
  await project.write(root, 'a.js', '3', null);
  assert.strictEqual((await project.read(root, 'a.js')).text, '3');
  await fs.rm(tmp, { recursive: true });
});

test('import edges and columns', async () => {
  const { edges, columns } = await import('../src/renderer/graph.mjs');
  const links = edges(new Map([
    ['src/app.ts', "import { a } from './lib/a';\nimport x from 'react';"],
    ['src/lib/a.ts', "const b = require('../b')"],
    ['src/b/index.js', ''],
    ['cmd/main.go', 'package main\nimport (\n  "fmt"\n  "example.com/m/internal/store"\n)\n'],
    ['internal/store/store.go', 'package store'],
  ]));
  assert.deepStrictEqual(links, [
    ['src/app.ts', 'src/lib/a.ts'],
    ['src/lib/a.ts', 'src/b/index.js'],
    ['cmd/main.go', 'internal/store/store.go'],
  ]);
  const col = columns(['a', 'b', 'c'], [['a', 'b'], ['b', 'c']]);
  assert.deepStrictEqual([...col.values()], [0, 1, 2]);
  assert.ok(Math.max(...columns(['a', 'b'], [['a', 'b'], ['b', 'a']]).values()) < 2);
});

test('create, rename and git status', async () => {
  const { execFileSync } = require('node:child_process');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ce-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: root });
  git('init', '-q');
  await fs.mkdir(path.join(root, 'sub'));
  await fs.writeFile(path.join(root, 'sub', 'a.js'), '1');
  await fs.writeFile(path.join(root, '.gitignore'), 'skip/\n');
  git('add', '-A');
  git('commit', '-qm', 'x');
  await fs.writeFile(path.join(root, 'sub', 'a.js'), '2');
  await fs.mkdir(path.join(root, 'skip'));
  await fs.writeFile(path.join(root, 'skip', 'x'), '');
  await project.create(root, 'sub/new.js', false);

  assert.deepStrictEqual(await project.status(root), { 'sub/a.js': 'M', 'sub/new.js': 'U', skip: 'I' });
  assert.deepStrictEqual(await project.status(path.join(root, 'sub')), { 'a.js': 'M', 'new.js': 'U' });
  assert.deepStrictEqual(await project.list(root), ['.gitignore', 'sub/a.js', 'sub/new.js']);
  assert.deepStrictEqual((await project.entries(root, '')).map((e) => e.name), ['skip', 'sub', '.gitignore']);

  await assert.rejects(project.create(root, 'sub/a.js', false), /EEXIST/);
  await assert.rejects(project.create(root, '../out', false), /outside/);
  await assert.rejects(project.rename(root, 'sub/a.js', 'sub/new.js'), /already exists/);
  await assert.rejects(project.target(root, '.'), /cannot be changed/);
  await project.rename(root, 'sub/a.js', 'b.js');
  assert.strictEqual((await project.read(root, 'b.js')).text, '2');
  await fs.rm(root, { recursive: true });
});

test('search inside files', async () => {
  const { find, search } = require('../src/main/search');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ce-'));
  await fs.mkdir(path.join(root, 'src', 'deep'), { recursive: true });
  await fs.writeFile(path.join(root, 'src', 'deep', 'a.ts'), 'const Cat = 1;\r\nconcat(cat);\n');
  await fs.writeFile(path.join(root, 'b.js'), 'a.b(cat)\n' + 'x'.repeat(500) + 'needle');
  await fs.writeFile(path.join(root, 'bin'), Buffer.from([99, 97, 116, 0]));

  const hits = async (query, options) =>
    (await find(root, query, options)).files.flatMap((f) => f.matches.map((m) => `${f.path}:${m.line}:${m.col}`));
  assert.deepStrictEqual(await hits('cat'), ['b.js:1:4', 'src/deep/a.ts:1:6', 'src/deep/a.ts:2:3', 'src/deep/a.ts:2:7']);
  assert.deepStrictEqual(await hits('Cat', { matchCase: true }), ['src/deep/a.ts:1:6']);
  assert.deepStrictEqual(await hits('cat', { wholeWord: true, include: 'src/**/*.ts' }), ['src/deep/a.ts:1:6', 'src/deep/a.ts:2:7']);
  assert.deepStrictEqual(await hits('a.b('), ['b.js:1:0']);
  assert.deepStrictEqual(await hits('c.t', { regex: true, include: '*.js' }), ['b.js:1:4']);

  const long = (await find(root, 'needle')).files[0].matches[0];
  assert.strictEqual(long.preview.slice(long.at, long.at + long.length), 'needle');
  assert.match((await search(root, '(', { regex: true })).error, /regular expression/i);
  const first = search(root, 'cat');
  const second = search(root, 'needle');
  assert.deepStrictEqual(await first, { cancelled: true });
  assert.strictEqual((await second).count, 1);
  await fs.rm(root, { recursive: true });
});

test('policy, settings, backups and message framing', async () => {
  const { createStore, hostAllowed } = require('../src/main/store');
  const { frames } = require('../src/main/lsp');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ce-'));
  const policy = path.join(dir, 'policy.json');
  const store = createStore(path.join(dir, 'data'), policy);

  await store.saveSettings({ 'editor.fontSize': 16, 'terminal.enabled': 'yes', unknown: 1 });
  let config = await store.settings();
  assert.deepStrictEqual([config.values['editor.fontSize'], config.values['terminal.enabled'], config.locked], [16, true, []]);

  await fs.writeFile(policy, '{"terminal.enabled": false}');
  await store.saveSettings({ 'terminal.enabled': true });
  config = await store.settings();
  assert.deepStrictEqual([config.values['terminal.enabled'], config.locked], [false, ['terminal.enabled']]);

  await fs.writeFile(policy, '{ broken');
  config = await store.settings();
  assert.ok(config.policyError && !config.values['terminal.enabled'] && !config.values['languageServers.enabled'], 'a broken policy restricts');

  await store.backup('/r', 'a', 'text', 1);
  assert.deepStrictEqual(await store.backups('/r'), [{ path: 'a', text: 'text', mtime: 1 }]);
  await store.clearBackup('/r', 'a');
  assert.deepStrictEqual(await store.backups('/r'), []);

  assert.ok(hostAllowed('https://api.example.com/x', ['example.com']));
  assert.ok(!hostAllowed('https://notexample.com', ['example.com']));
  assert.ok(!hostAllowed('https://example.com@evil.test', ['example.com']));

  const got = [];
  const feed = frames((m) => got.push(m));
  const body = JSON.stringify({ id: 1, result: 'é' });
  const message = Buffer.from(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  feed(message.subarray(0, 10));
  feed(Buffer.concat([message.subarray(10), message]));
  assert.deepStrictEqual(got, [{ id: 1, result: 'é' }, { id: 1, result: 'é' }]);
  await fs.rm(dir, { recursive: true });
});

test('git operations', async () => {
  const git = require('../src/main/git');
  const { lanes } = await import('../src/renderer/gitgraph.mjs');
  const { execFileSync } = require('node:child_process');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ce-git-'));
  const root = path.join(tmp, 'work');
  const sh = (...a) => execFileSync('git', a, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  const put = (name, text) => fs.writeFile(path.join(root, name), text);
  execFileSync('git', ['init', '-q', '--bare', path.join(tmp, 'remote.git')]);
  await fs.mkdir(root);
  sh('init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@t'], ['commit.gpgsign', 'false'], ['tag.gpgsign', 'false']]) sh('config', k, v);
  sh('remote', 'add', 'origin', path.join(tmp, 'remote.git'));

  assert.deepStrictEqual(await git.log(root), [], 'a new repository has no history');
  await put('a.txt', 'one\n');
  await git.commit(root, 'first', { all: true });
  await git.push(root);
  await git.createBranch(root, 'side');
  await put('b.txt', 'b\n');
  await git.commit(root, 'on side', { all: true });
  await git.switchBranch(root, 'main');
  await put('a.txt', 'one\ntwo\n');
  await git.commit(root, 'second', { all: true });
  await git.merge(root, 'side');

  let state = await git.snapshot(root);
  assert.deepStrictEqual([state.branch, state.ahead, state.behind, state.changes], ['main', 3, 0, []]);
  const commits = await git.log(root);
  assert.strictEqual(commits.length, 4);
  const rows = lanes(commits);
  assert.strictEqual(Math.max(...rows.map((r) => r.width)), 2);
  assert.deepStrictEqual((await git.details(root, commits[0].hash)).files.map((f) => f.path), ['b.txt']);
  assert.deepStrictEqual((await git.log(root, { file: 'a.txt' })).map((c) => c.subject), ['second', 'first']);

  const blamed = await git.blame(root, 'a.txt', 'one\ntwo\nthree\n');
  assert.deepStrictEqual(blamed.lines.map((id) => blamed.commits[id].subject).slice(0, 2), ['first', 'second']);
  assert.match(blamed.lines[2], /^0+$/);

  await put('a.txt', 'edited\n');
  assert.strictEqual((await git.versions(root, 'a.txt', 'unstaged')).after, 'edited\n');
  await git.stashSave(root, 'wip');
  assert.strictEqual((await git.stashes(root)).length, 1);
  await git.stashPop(root, 0);
  await git.stage(root, 'a.txt');
  assert.deepStrictEqual(await git.versions(root, 'a.txt', 'staged'), { before: 'one\ntwo\n', after: 'edited\n' });
  await git.unstageAll(root);
  await git.restore(root, 'a.txt');
  assert.strictEqual((await git.snapshot(root)).changes.length, 0);

  await git.createTag(root, 'v1');
  assert.deepStrictEqual(await git.tags(root), ['v1']);
  assert.ok((await git.branches(root)).some((b) => b.remote && b.name === 'origin/main'));
  await git.deleteBranch(root, 'side', false);

  // Another clone pushes; fetch sees it and pull fast-forwards to it.
  await git.push(root);
  const other = path.join(tmp, 'other');
  execFileSync('git', ['clone', '-q', '-b', 'main', path.join(tmp, 'remote.git'), other], { stdio: 'ignore' });
  const there = (...a) => execFileSync('git', ['-c', 'user.name=o', '-c', 'user.email=o@o', '-c', 'commit.gpgsign=false', ...a], { cwd: other, stdio: 'ignore' });
  await fs.writeFile(path.join(other, 'c.txt'), 'c\n');
  there('add', '-A');
  there('commit', '-qm', 'from elsewhere');
  there('push', '-q');
  await git.fetch(root);
  assert.strictEqual((await git.snapshot(root)).behind, 1);
  await git.pull(root);
  assert.strictEqual((await git.log(root))[0].subject, 'from elsewhere');

  await assert.rejects(git.switchBranch(root, '--force'), /valid name/);
  await assert.rejects(git.details(root, '--all'), /commit id/);
  await assert.rejects(git.restore(root, '../x'), /outside/);
  await assert.rejects(git.reset(root, commits[0].hash, 'keep'), /reset mode/);
  await fs.rm(tmp, { recursive: true });
});

test('a diff of a folder, a symlink or a deleted file does not fail', async () => {
  const git = require('../src/main/git');
  const { execFileSync } = require('node:child_process');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ce-git-'));
  const sh = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, stdio: 'ignore' });
  sh(root, 'init', '-q');
  await fs.mkdir(path.join(root, 'gone'));
  await fs.writeFile(path.join(root, 'gone', 'f'), 'z\n');
  sh(root, 'add', '.');
  sh(root, 'commit', '-q', '-m', 'one');
  await fs.rm(path.join(root, 'gone'), { recursive: true });
  // Git lists a repository inside the folder as one entry, not file by file.
  await fs.mkdir(path.join(root, 'nested'));
  sh(path.join(root, 'nested'), 'init', '-q');
  await fs.mkdir(path.join(root, 'real'));
  await fs.symlink('real', path.join(root, 'link'));
  await fs.symlink('missing', path.join(root, 'dangling'));

  assert.deepStrictEqual((await git.changes(root)).map((c) => c.path).sort(), ['dangling', 'gone/f', 'link', 'nested/']);
  assert.strictEqual((await git.versions(root, 'nested/', 'unstaged')).after, '');
  assert.strictEqual((await git.versions(root, 'link', 'unstaged')).after, 'real');
  assert.strictEqual((await git.versions(root, 'dangling', 'unstaged')).after, 'missing');
  assert.deepStrictEqual(await git.versions(root, 'gone/f', 'unstaged'), { before: 'z\n', after: '' });
  await assert.rejects(git.versions(root, '../x', 'unstaged'), /outside/);
  await fs.rm(root, { recursive: true });
});

test('data saved under the old name is copied once', async () => {
  const { adopt } = require('../src/main/store');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ce-'));
  const [old, next] = [path.join(tmp, 'old'), path.join(tmp, 'new')];
  await fs.mkdir(path.join(old, 'layouts'), { recursive: true });
  await fs.writeFile(path.join(old, 'layouts', 'a.json'), '1');
  await fs.writeFile(path.join(old, 'trust.json'), '["/x"]');
  assert.strictEqual(await adopt([path.join(tmp, 'none'), old], next), true);
  assert.strictEqual(await fs.readFile(path.join(next, 'layouts', 'a.json'), 'utf8'), '1');
  await fs.writeFile(path.join(next, 'trust.json'), '[]');
  assert.strictEqual(await adopt([old], next), false);
  assert.strictEqual(await fs.readFile(path.join(next, 'trust.json'), 'utf8'), '[]');
  assert.ok(await fs.stat(path.join(old, 'trust.json')), 'the old data stays');
  await fs.rm(tmp, { recursive: true });
});
