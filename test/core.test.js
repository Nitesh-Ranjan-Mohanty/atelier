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
