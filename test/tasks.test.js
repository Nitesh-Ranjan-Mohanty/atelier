'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { discover } = require('../src/main/tasks');

test('tasks are found in scripts, make targets, toolchains and the team file', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ce-tasks-')));
  const write = async (name, text) => {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), text);
  };
  assert.deepStrictEqual(await discover(root), { tasks: [], problems: [] });

  await write('package.json', JSON.stringify({ scripts: { build: 'x', test: 'x', pretest: 'x', prebuild: 'x', 'lint:fix': 'x', 'bad name; rm -rf /': 'x', start: 'x', num: 1 } }));
  await write('yarn.lock', '');
  await write('Makefile', 'CC := gcc\nall: build\n\nclean:\n\trm -f x\n.PHONY: all clean\nvalue = 1\n%.o: %.c\n\ttrue\n');
  await write('go.mod', 'module x\n');
  await write('.atelier/tasks.json', JSON.stringify({ tasks: [
    { label: 'Deploy preview', command: './deploy.sh --preview', cwd: 'ops', group: 'run' },
    { label: 'Escape', command: 'ls', cwd: '../elsewhere' },
    { label: 'Absolute', command: 'ls', cwd: '/etc' },
    { label: '', command: 'ls' },
    { label: 'No command' },
    { label: 'build', command: 'echo team build' },
  ] }));

  const { tasks, problems } = await discover(root);
  assert.deepStrictEqual(tasks.map((t) => t.id), [
    'team:Deploy preview', 'team:build', 'yarn:build', 'yarn:test', 'yarn:lint:fix', 'yarn:start',
    'make:all', 'make:clean', 'go:build', 'go:test', 'go:vet',
  ]);
  const by = (id) => tasks.find((t) => t.id === id);
  assert.deepStrictEqual([by('team:Deploy preview').command, by('team:Deploy preview').cwd, by('team:Deploy preview').group], ['./deploy.sh --preview', 'ops', 'run']);
  assert.strictEqual(by('yarn:test').command, 'yarn run test');
  assert.strictEqual(by('yarn:lint:fix').group, 'lint');
  assert.strictEqual(by('make:clean').command, 'make clean');
  assert.strictEqual(problems.length, 4, problems.join('; '));
  assert.ok(problems.some((p) => /Escape.*outside the project/.test(p)));
  assert.ok(problems.some((p) => /Absolute.*outside the project/.test(p)));

  await write('.atelier/tasks.json', '{ nope');
  assert.deepStrictEqual((await discover(root)).problems, ['.atelier/tasks.json is not valid JSON']);
  await fs.rm(root, { recursive: true });
});
