'use strict';
// Debugging a real Node program through the inspector.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createDebugger, show } = require('../src/main/debugger');

// Events as a queue, so a test can wait for the next one of a kind.
function listener() {
  const seen = [];
  const waiting = [];
  const onEvent = (type, payload) => {
    seen.push({ type, payload });
    for (const w of [...waiting]) if (w.type === type) { waiting.splice(waiting.indexOf(w), 1); w.resolve(payload); }
  };
  const next = (type, ms = 20000) => new Promise((resolve, reject) => {
    const earlier = seen.findIndex((e) => e.type === type);
    if (earlier >= 0) return resolve(seen.splice(earlier, 1)[0].payload);
    const timer = setTimeout(() => reject(new Error(`no ${type} event; saw ${seen.map((e) => e.type)}`)), ms);
    waiting.push({ type, resolve: (p) => { clearTimeout(timer); seen.splice(seen.findIndex((e) => e.type === type), 1); resolve(p); } });
  });
  return { onEvent, next, seen };
}

test('values are shown as the debugger shows them', () => {
  assert.deepStrictEqual(show({ type: 'string', value: 'hi' }), { text: '"hi"', type: 'string', id: null });
  assert.deepStrictEqual(show({ type: 'number', value: 5, description: '5' }), { text: '5', type: 'number', id: null });
  assert.deepStrictEqual(show({ type: 'number', unserializableValue: 'NaN' }).text, 'NaN');
  assert.deepStrictEqual(show({ type: 'object', subtype: 'null', value: null }), { text: 'null', type: 'null', id: null });
  assert.deepStrictEqual(show({ type: 'object', subtype: 'array', description: 'Array(3)', objectId: '7' }), { text: 'Array(3)', type: 'array', id: '7' });
  assert.deepStrictEqual(show({ type: 'function', description: 'function f() {\n  body\n}', objectId: '8' }).text, 'function f() {');
  assert.strictEqual(show({ type: 'string', value: 'x'.repeat(1000) }).text.length, 303);
});

test('a program stops at a breakpoint, shows its values, steps, and runs to the end', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ce-debug-')));
  await fs.writeFile(path.join(root, 'prog.js'), [
    'function add(a, b) {',
    '  const sum = a + b;',
    '  return sum;',
    '}',
    "const user = { name: 'Ada', tags: ['x', 'y'] };",
    "console.log('result', add(2, 3), user.name);",
    '',
  ].join('\n'));
  const { onEvent, next } = listener();
  const debug = createDebugger({ onEvent });
  try {
    await assert.rejects(debug.start(root, { file: 'notes.txt' }), /JavaScript and TypeScript/);
    await assert.rejects(debug.start(root, { file: '../outside.js' }), /outside|ENOENT/);
    assert.strictEqual(debug.running, false);

    await debug.start(root, { file: 'prog.js', breakpoints: { 'prog.js': [2] } });
    await assert.rejects(debug.start(root, { file: 'prog.js' }), /already being debugged/);
    const stop = await next('paused');
    assert.strictEqual(stop.reason, 'breakpoint');
    assert.deepStrictEqual([stop.frames[0].name, stop.frames[0].path, stop.frames[0].line], ['add', 'prog.js', 2]);
    assert.strictEqual(stop.frames[1].path, 'prog.js', 'the caller is in the project too');
    assert.ok(stop.frames.some((f) => f.path === null) || stop.frames.length >= 2);

    const [local] = debug.scopes(stop.frames[0].id);
    assert.strictEqual(local.type, 'local');
    const values = Object.fromEntries((await debug.properties(local.id)).map((p) => [p.name, p.text]));
    assert.strictEqual(values.a, '2');
    assert.strictEqual(values.b, '3');
    assert.deepStrictEqual(await debug.evaluate(stop.frames[0].id, 'a * 10 + b'), { text: '23', type: 'number', id: null });
    assert.match((await debug.evaluate(stop.frames[0].id, 'nope.nothing')).error, /ReferenceError/);

    // Stepping moves to the next line; the new value is there.
    await debug.stepOver();
    const stepped = await next('paused');
    assert.deepStrictEqual([stepped.reason, stepped.frames[0].line], ['step', 3]);
    assert.strictEqual((await debug.evaluate(stepped.frames[0].id, 'sum')).text, '5');
    // Out of the function, and then the object in the caller can be opened.
    await debug.stepOut();
    const out = await next('paused');
    assert.strictEqual(out.frames[0].line, 6);
    const [, ...rest] = debug.scopes(out.frames[0].id);
    const everything = [];
    for (const scope of [debug.scopes(out.frames[0].id)[0], ...rest]) everything.push(...(await debug.properties(scope.id)));
    const user = everything.find((p) => p.name === 'user');
    assert.ok(user?.id, 'an object can be opened');
    assert.deepStrictEqual((await debug.properties(user.id)).map((p) => [p.name, p.text]).slice(0, 1), [['name', '"Ada"']]);

    // No breakpoints left, so it runs to the end.
    await debug.breakpoints('prog.js', []);
    await debug.resume();
    const exited = await next('exited');
    assert.strictEqual(exited.code, 0);
    assert.strictEqual(debug.running, false);
    const printed = [];
    for (let e; (e = await next('output', 100).catch(() => null)); ) printed.push(e.text);
    assert.match(printed.join(''), /result 5 Ada/);
  } finally {
    await debug.stop();
    await fs.rm(root, { recursive: true });
  }
});

test('a program can be stopped while paused, and an uncaught error pauses it', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ce-debug-')));
  await fs.writeFile(path.join(root, 'boom.js'), "const x = 1;\nthrow new Error('boom ' + x);\n");
  const { onEvent, next } = listener();
  const debug = createDebugger({ onEvent });
  try {
    await debug.start(root, { file: 'boom.js' });
    const stop = await next('paused');
    assert.strictEqual(stop.reason, 'exception');
    assert.match(stop.message, /boom 1/);
    assert.strictEqual(stop.frames[0].line, 2);
    await debug.stop();
    const exited = await next('exited');
    assert.ok(exited.signal === 'SIGTERM' || exited.code !== 0);
    assert.strictEqual(debug.running, false);
  } finally {
    await debug.stop();
    await fs.rm(root, { recursive: true });
  }
});
