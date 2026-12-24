'use strict';
const test = require('node:test');
const assert = require('node:assert');
const bp = require('../src/main/breakpoints');
const launch = require('../src/main/launch');

test('breakpoints are a line, or a line with a condition, a message, a hit count, or switched off; anything else is dropped', () => {
  assert.deepStrictEqual(bp.normalize(12), { line: 12, condition: '', log: '', hits: '', disabled: false });
  assert.deepStrictEqual(bp.normalize({ line: 3, condition: '  i > 2 ', hits: '>= 5', disabled: true }), { line: 3, condition: 'i > 2', log: '', hits: '>= 5', disabled: true });
  assert.strictEqual(bp.normalize({ line: 3, hits: 'often' }).hits, '', 'a hit count that is not a number is not kept');
  for (const bad of [0, -1, 1.5, '4', null, undefined, {}, { line: 'x' }, []]) assert.strictEqual(bp.normalize(bad), null, JSON.stringify(bad));
  assert.strictEqual(bp.normalize({ line: 1, condition: 'x'.repeat(5000) }).condition.length, 2000);
});

test('a message with braces becomes a template, and the whole breakpoint becomes the condition the inspector is given', () => {
  assert.strictEqual(bp.logTemplate('x is {x + 1}'), '`x is ${x + 1}`');
  assert.strictEqual(bp.logTemplate('a `tick` and ${ and \\'), '`a \\`tick\\` and \\${ and \\\\`', 'what is not meant as an expression stays text');
  assert.strictEqual(new Function('price', 'return ' + bp.logTemplate('cost ${price}'))(7), 'cost $7', 'a dollar sign before braces is a dollar sign, then the value');
  const plain = bp.normalize(5);
  assert.strictEqual(bp.conditionFor(plain, 'a.js:5'), '', 'an ordinary breakpoint always stops');
  assert.strictEqual(bp.conditionFor(bp.normalize({ line: 5, condition: 'i % 2' }), 'a.js:5'), '(i % 2)');
  const log = bp.conditionFor(bp.normalize({ line: 5, log: 'i={i}' }), 'a.js:5');
  assert.strictEqual(log, '(console.log(`i=${i}`), false)', 'a logpoint answers false, so it never stops');
  const both = bp.conditionFor(bp.normalize({ line: 5, condition: 'ok', log: 'hi' }), 'a.js:5');
  assert.ok(both.startsWith('(ok) && (console.log('), 'the message is only printed when the condition holds');
  // The hit count runs as real JavaScript here, the way the inspector would: it stops from the third time on.
  const run = (expression, n) => { const g = {}; return Array.from({ length: n }, () => new Function('globalThis', `return ${expression}`)(g)); };
  assert.deepStrictEqual(run(bp.conditionFor(bp.normalize({ line: 5, hits: '3' }), 'a.js:5'), 5), [false, false, true, false, false], 'a plain number is the third time');
  assert.deepStrictEqual(run(bp.conditionFor(bp.normalize({ line: 5, hits: '>= 3' }), 'a.js:5'), 5), [false, false, true, true, true]);
  assert.deepStrictEqual(run(bp.conditionFor(bp.normalize({ line: 5, hits: '< 3' }), 'k'), 4), [true, true, false, false]);
  assert.deepStrictEqual(run(bp.conditionFor(bp.normalize({ line: 5, hits: '% 2' }), 'k'), 4), [false, true, false, true], 'every second time');
  assert.deepStrictEqual(run(bp.conditionFor(bp.normalize({ line: 5, condition: 'false', hits: '1' }), 'k'), 3), [false, false, false], 'only the times the condition holds are counted');
  assert.notStrictEqual(bp.signature(plain, 'a'), bp.signature(bp.normalize({ line: 5, condition: 'x' }), 'a'), 'a changed breakpoint is put in again');
});

test('launch.json: node configurations are read, others are named, and variables are filled in inside the folder', () => {
  const text = `{
    // as VS Code writes it
    "configurations": [
      { "name": "Run file", "type": "node", "request": "launch", "program": "\${file}", "args": ["--fast", 5, "x"], "env": { "A": "1", "bad name": "2", "N": 3 }, "stopOnEntry": true },
      { "name": "Server", "type": "pwa-node", "request": "launch", "program": "\${workspaceFolder}/src/server.js", "cwd": "\${workspaceFolder}/src", "runtimeExecutable": "node", "runtimeArgs": ["--require", "x.js"], "skipFiles": ["<node_internals>/**"] },
      { "name": "Attach", "type": "node", "request": "attach", "port": 9230 },
      { "name": "Attach badly", "type": "node", "request": "attach", "port": 99999 },
      { "name": "Chrome", "type": "chrome", "request": "launch" },
      { "type": "node", "request": "launch" },
      { "name": "Odd", "type": "node", "request": "restart" },
    ],
  }`;
  const { configurations, problems } = launch.parse(text);
  assert.deepStrictEqual(configurations.map((c) => [c.name, c.request]), [['Run file', 'launch'], ['Server', 'launch'], ['Attach', 'attach']]);
  assert.deepStrictEqual(configurations[0].args, ['--fast', 'x'], 'an argument that is not text is dropped');
  assert.deepStrictEqual(configurations[0].env, { A: '1' }, 'a name that is not a variable name, and a value that is not text, are dropped');
  assert.strictEqual(configurations[0].stopOnEntry, true);
  assert.strictEqual(configurations[2].port, 9230);
  assert.strictEqual(problems.length, 4);
  assert.match(problems.join('\n'), /no valid port/);
  assert.match(problems.join('\n'), /node is supported, and so is any type with a debug adapter/);
  assert.match(problems.join('\n'), /has no name/);
  assert.match(launch.parse('{ nope').problems[0], /not valid/);
  assert.deepStrictEqual(launch.parse('{}'), { configurations: [], problems: [] });

  const root = '/work/app';
  const file = launch.resolve(configurations[0], { root, file: 'src/run.js' });
  assert.strictEqual(file.program, 'src/run.js');
  const server = launch.resolve(configurations[1], { root, file: 'x.js' });
  assert.deepStrictEqual([server.program, server.cwd], ['src/server.js', 'src']);
  assert.throws(() => launch.resolve(configurations[0], { root, file: '' }), /Open the file to debug first/);
  assert.throws(() => launch.resolve({ ...configurations[1], program: '/etc/passwd' }, { root }), /outside the opened folder/);
  assert.throws(() => launch.resolve({ ...configurations[1], program: '${workspaceFolder}/../x.js' }, { root }), /outside the opened folder/);
  assert.strictEqual(launch.resolve({ ...configurations[0], env: { HOME_DIR: '${workspaceFolder}', V: '${env:__NOT_SET__}x' } }, { root, file: 'a.js' }).env.HOME_DIR, '/work/app');
  assert.deepStrictEqual(launch.resolve(configurations[2], { root }), configurations[2], 'attaching has nothing to fill in');
  assert.match(launch.TEMPLATE, /"request": "attach"/);
  const skip = launch.skipPatterns(['<node_internals>/**', '**/vendor/**', '/work/app/lib/*.js', 'a.b?']).map((p) => new RegExp(p));
  const skipped = (url) => skip.some((r) => r.test(url));
  assert.ok(skipped('node:fs') && skipped('file:///w/node_modules/x/i.js'), 'Node and packages are always skipped');
  assert.ok(skipped('file:///w/vendor/a.js') && skipped('file:///w/src/vendor/deep/a.js'));
  assert.ok(skipped('file:///work/app/lib/x.js') && !skipped('file:///work/app/lib/sub/x.js'), 'a star does not cross folders');
  assert.ok(skipped('file:///w/a.bX') && !skipped('file:///w/src/main.js'), 'a dot is a dot, a question mark is one character');
  assert.strictEqual(launch.parse(launch.TEMPLATE).configurations.length, 2, 'the starting file is a valid one');
});

test('launch.json: a type with a debug adapter keeps its own fields for the adapter, and variables are filled in them too', () => {
  const text = `{ "configurations": [
    { "name": "Py", "type": "python", "request": "launch", "program": "\${workspaceFolder}/app/main.py", "args": ["-v"], "justMyCode": false, "module": null, "env": { "A": "\${workspaceFolder}" }, "console": "internalConsole", "nested": { "deep": ["\${fileBasename}", 3, true] } },
    { "name": "Py attach", "type": "python", "request": "attach", "connect": { "host": "localhost", "port": 5678 } },
    { "name": "Go", "type": "go", "request": "launch", "mode": "test" },
    { "name": "Unknown", "type": "ruby", "request": "launch" },
    { "name": "Node still", "type": "node", "request": "launch", "program": "x.js" }
  ] }`;
  assert.deepStrictEqual(launch.parse(text).configurations.map((c) => c.name), ['Node still'], 'without adapters only node is known');
  const { configurations, problems } = launch.parse(text, new Set(['python', 'go']));
  assert.deepStrictEqual(configurations.map((c) => [c.name, c.type, c.request]), [['Py', 'python', 'launch'], ['Py attach', 'python', 'attach'], ['Go', 'go', 'launch'], ['Node still', 'node', 'launch']]);
  assert.match(problems.join('\n'), /Unknown\) is of type "ruby"/);
  assert.deepStrictEqual(configurations[0].extra, { justMyCode: false, module: null, console: 'internalConsole', nested: { deep: ['${fileBasename}', 3, true] } }, 'the fields the adapter understands, cut down to plain data');
  assert.deepStrictEqual(configurations[1].extra, { connect: { host: 'localhost', port: 5678 } });
  const run = launch.resolve(configurations[0], { root: '/work/app', file: 'src/util.py' });
  assert.deepStrictEqual([run.program, run.env.A, run.extra.nested.deep[0], run.args], ['app/main.py', '/work/app', 'util.py', ['-v']]);
  assert.throws(() => launch.resolve({ ...configurations[0], program: '/etc/passwd' }, { root: '/work/app' }), /outside the opened folder/);
  assert.deepStrictEqual(launch.resolve(configurations[1], { root: '/work/app' }).extra, { connect: { host: 'localhost', port: 5678 } });
  assert.strictEqual(launch.resolve(configurations[2], { root: '/work/app', file: 'cmd/main.go' }).program, 'cmd/main.go', 'with no program, the file in front');
});

test('debug adapters: the built-in ones, the ones the settings add, and which kind of program a file is', () => {
  const adapters = require('../src/main/adapters');
  const map = adapters.adaptersFrom(['ruby = rdbg --open --port 0', "lua=/opt/lua dap 'two words'", 'bad entry', '9x=nothing', 'python=my-python -m debugpy.adapter']);
  assert.deepStrictEqual([map.get('go').command, map.get('go').args, map.get('go').transport], ['dlv', ['dap', '--listen=127.0.0.1:0'], 'tcp'], 'Delve listens on a port');
  assert.strictEqual(adapters.adaptersFrom(['zig=tcp zdap --port 0']).get('zig').transport, 'tcp');
  assert.deepStrictEqual(adapters.adaptersFrom(['zig=tcp']).get('zig'), { command: 'tcp', args: [], hint: 'It is set in the debugger.adapters setting.', defaults: undefined }, 'tcp with nothing after it is a command called tcp');
  assert.strictEqual(map.get('debugpy'), adapters.BUILTIN.python);
  assert.deepStrictEqual([map.get('ruby').command, map.get('ruby').args], ['rdbg', ['--open', '--port', '0']]);
  assert.deepStrictEqual(map.get('lua').args, ['dap', 'two words']);
  assert.deepStrictEqual([map.get('python').command, map.get('python').defaults.justMyCode], ['my-python', true], 'a setting replaces the command, and the defaults stay');
  assert.ok(!map.has('bad entry') && !map.has('9x'));
  assert.strictEqual(adapters.adaptersFrom('not a list').size, Object.keys(adapters.BUILTIN).length);
  assert.deepStrictEqual(['a/b.py', 'main.GO', 'x.js', 'noext', ''].map(adapters.typeOfFile), ['python', 'go', null, null, null]);
});
