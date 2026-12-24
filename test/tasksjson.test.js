'use strict';
// .vscode/tasks.json: tasks as VS Code writes them, what they depend on, the variables in them, and how they are run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const tasks = require('../src/main/tasks');

async function project(files) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ce-tasksjson-')));
  for (const [name, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), text);
  }
  return root;
}

const FILE = `{
  // comments and trailing commas are fine, as in VS Code
  "version": "2.0.0",
  "tasks": [
    { "label": "Build", "type": "shell", "command": "tsc", "args": ["-p", "tsconfig build.json"], "group": { "kind": "build", "isDefault": true },
      "problemMatcher": ["$tsc", { "pattern": { "regexp": "^(.*)!(\\\\d+): (.*)$", "file": 1, "line": 2, "message": 3 } }] },
    { "label": "Test", "type": "process", "command": "node", "args": ["--test", "\${relativeFile}"], "group": "test", "dependsOn": ["Build"], "options": { "env": { "CI": "1", "bad name": "x" } } },
    { "label": "Both", "type": "shell", "command": "echo both", "dependsOn": ["Build", "Lint"], "dependsOrder": "parallel" },
    { "label": "Lint", "type": "shell", "command": "echo lint", "options": { "cwd": "\${workspaceFolder}/sub" } },
    { "label": "Loop A", "type": "shell", "command": "echo a", "dependsOn": "Loop B" },
    { "label": "Loop B", "type": "shell", "command": "echo b", "dependsOn": ["Loop A"] },
    { "label": "Missing dep", "type": "shell", "command": "echo m", "dependsOn": ["Nope"] },
    { "label": "Outside", "type": "shell", "command": "ls", "options": { "cwd": "../elsewhere" } },
    { "label": "Input", "type": "shell", "command": "echo \${input:name}" },
    { "type": "npm", "script": "start" },
    { "label": "Gulp thing", "type": "gulp", "task": "x" },
    { "label": "No command", "type": "shell" },
    { "type": "shell", "command": "no label" },
    { "label": "Bad matcher", "type": "shell", "command": "echo x", "problemMatcher": "$nothing" },
  ],
}`;

test('tasks from .vscode/tasks.json are listed with their group, default and what they depend on, and what cannot run is named', async () => {
  const root = await project({ '.vscode/tasks.json': FILE, 'sub/.keep': '', 'package.json': JSON.stringify({ scripts: { start: 'x' } }), 'yarn.lock': '' });
  const { tasks: list, problems } = await tasks.discover(root);
  const ids = list.filter((t) => t.source === 'vscode').map((t) => t.label);
  assert.deepStrictEqual(ids, ['Build', 'Test', 'Both', 'Lint', 'Loop A', 'Loop B', 'Missing dep', 'Outside', 'Input', 'npm: start', 'Bad matcher']);
  const by = (label) => list.find((t) => t.label === label);
  assert.deepStrictEqual([by('Build').group, by('Build').isDefault, by('Test').group, by('Test').isDefault, by('Test').dependsOn], ['build', true, 'test', false, ['Build']]);
  assert.strictEqual(by('npm: start').command, 'yarn run start', 'an npm task uses the project\'s package manager');
  assert.deepStrictEqual(by('Test').env, { CI: '1' }, 'a variable that is not a name is dropped');
  assert.strictEqual(by('Build').matchers.length, 3, 'the $tsc matcher is two (plain and terminal form), and the one written out');
  const text = problems.join('\n');
  assert.match(text, /"Gulp thing" is of type "gulp", which is not supported/);
  assert.match(text, /"No command" needs a command/);
  assert.match(text, /task 13 needs a label/);
  assert.match(text, /"Bad matcher": the problem matcher \$nothing is not known/);
  // What the page is told never includes what is run.
  assert.deepStrictEqual(Object.keys(tasks.publicOf(by('Test'))).sort(), ['background', 'command', 'cwd', 'dependsOn', 'group', 'id', 'isDefault', 'label', 'source']);
});

test('a task is planned: its dependencies first, variables filled in, one folder or each its own', async () => {
  const root = await project({ '.vscode/tasks.json': FILE, 'sub/.keep': '', 'src/a.test.js': '' });
  const { tasks: list } = await tasks.discover(root);
  const run = (label, file = 'src/a.test.js') => tasks.plan(list, list.find((t) => t.label === label), { root, file });

  const single = await run('Build');
  assert.deepStrictEqual([single.cwd, single.command, single.steps], [root, "tsc -p 'tsconfig build.json'", ['Build']]);
  assert.strictEqual(single.matchers.length, 3);

  const chain = await run('Test');
  assert.strictEqual(chain.command, "tsc -p 'tsconfig build.json' && export CI=1 && node --test src/a.test.js", 'dependencies first, then the environment, then the task, each stopping the rest if it fails');
  assert.deepStrictEqual(chain.steps, ['Build', 'Test']);
  assert.strictEqual(chain.matchers.length, 3, 'the matchers of the task and its dependencies, once each');

  const mixed = await run('Both');
  assert.deepStrictEqual(mixed.steps, ['Build', 'Lint', 'Both']);
  assert.strictEqual(mixed.cwd, root);
  assert.ok(mixed.command.includes(`cd ${path.join(root, 'sub')} && echo lint`), mixed.command);
  assert.ok(mixed.command.startsWith(`cd ${root} && tsc`), 'when folders differ each step goes to its own');

  await assert.rejects(run('Loop A'), /depend on each other: Loop A → Loop B → Loop A/);
  await assert.rejects(run('Missing dep'), /depends on "Nope", which is not a task/);
  await assert.rejects(run('Outside'), /outside the project|does not exist/);
  await assert.rejects(run('Input'), /\$\{input:name\} is not supported/);
  await assert.rejects(run('Test', ''), /needs a file open/);
  const noFile = await run('Build', '');
  assert.strictEqual(noFile.command, "tsc -p 'tsconfig build.json'", 'a task that uses no file does not need one');
});

test('variables, quoting, and a matcher folder are resolved when a task runs', async () => {
  const { expand, quote } = tasks;
  const ctx = { root: '/work/app', file: 'src/lib/util.test.ts' };
  assert.strictEqual(expand('${workspaceFolder}/${relativeFile}', ctx), '/work/app/src/lib/util.test.ts');
  assert.strictEqual(expand('${fileBasenameNoExtension}${fileExtname} ${fileDirname} ${workspaceFolderBasename}', ctx), 'util.test.ts /work/app/src/lib app');
  assert.strictEqual(expand('${env:__NOT_SET__}x', ctx), 'x');
  assert.throws(() => expand('${command:thing}', ctx), /not supported/);
  assert.throws(() => expand('${file}', { root: '/work/app', file: '' }), /needs a file/);
  assert.strictEqual(quote('plain-word_1.2/x'), 'plain-word_1.2/x');
  if (process.platform !== 'win32') {
    assert.strictEqual(quote("it's here"), "'it'\\''s here'");
    assert.strictEqual(quote('$(rm -rf ~)'), "'$(rm -rf ~)'", 'nothing in an argument is run by the shell');
    assert.strictEqual(quote('a;b'), "'a;b'");
  }
  const root = await project({ 'pkg/.keep': '', '.vscode/tasks.json': JSON.stringify({ tasks: [{ label: 'T', command: 'x', problemMatcher: { fileLocation: ['relative', '${workspaceFolder}/pkg'], pattern: { regexp: '^(.*):(\\d+): (.*)$', file: 1, line: 2, message: 3 } } }] }) });
  const { tasks: list } = await tasks.discover(root);
  const planned = await tasks.plan(list, list[0], { root, file: '' });
  assert.strictEqual(planned.matchers[0].file.base, 'pkg', 'relative to the folder the project is opened in');
});

test('a starting tasks.json is made once, and is a valid one', async () => {
  const root = await project({ 'package.json': '{}' });
  assert.strictEqual(await tasks.ensure(root), '.vscode/tasks.json');
  const first = await fs.readFile(path.join(root, '.vscode/tasks.json'), 'utf8');
  await fs.writeFile(path.join(root, '.vscode/tasks.json'), `${first}\n`);
  await tasks.ensure(root);
  assert.strictEqual(await fs.readFile(path.join(root, '.vscode/tasks.json'), 'utf8'), `${first}\n`, 'an existing file is left alone');
  const { tasks: list, problems } = await tasks.discover(root);
  assert.deepStrictEqual(problems, []);
  assert.deepStrictEqual(list.filter((t) => t.source === 'vscode').map((t) => [t.label, t.group, t.isDefault]), [['Build', 'build', true], ['Test', 'test', true]]);
});
