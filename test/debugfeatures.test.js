'use strict';
// What breakpoints can be besides a line, and how a program is started or joined, with a real Node program behind the inspector.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createDebugger } = require('../src/main/debugger');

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
  const printed = () => seen.filter((e) => e.type === 'output' && e.payload.stream === 'out').map((e) => e.payload.text).join('');
  return { onEvent, next, seen, printed };
}

async function folder(files) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ce-debugfeat-')));
  for (const [name, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), text);
  }
  return root;
}

const LOOP = [
  'let total = 0;',
  'const box = { n: 1 };',
  'function bump(i) {',
  '  total += i;',
  '  return total;',
  '}',
  'for (let i = 0; i < 6; i++) {',
  '  bump(i);',
  '}',
  "console.log('total', total);",
  '',
].join('\n');

const local = async (debug, stop, name) => {
  const [scope] = debug.scopes(stop.frames[0].id);
  return (await debug.properties(scope.id)).find((p) => p.name === name)?.text;
};

test('a breakpoint with a condition stops only when it is true, and one with a hit count on the Nth time', async () => {
  const root = await folder({ 'loop.js': LOOP });
  const { onEvent, next } = listener();
  const debug = createDebugger({ onEvent });
  try {
    await debug.start(root, { file: 'loop.js', breakpoints: { 'loop.js': [{ line: 4, condition: 'i === 3' }] } });
    const stop = await next('paused');
    assert.strictEqual(stop.reason, 'breakpoint');
    assert.strictEqual(await local(debug, stop, 'i'), '3', 'it did not stop for 0, 1 or 2');
    assert.strictEqual((await debug.evaluate(stop.frames[0].id, 'total')).text, '3', 'the sum of 0, 1 and 2 so far');
    // Changed while stopped: the second time from now it is reached (4 is the first, 5 the second).
    await debug.breakpoints('loop.js', [{ line: 4, hits: '2' }]);
    await debug.resume();
    assert.strictEqual(await local(debug, await next('paused'), 'i'), '5');
    await debug.breakpoints('loop.js', []);
    await debug.resume();
    assert.strictEqual((await next('exited')).code, 0);
  } finally {
    await debug.stop();
  }
});

test('changing a breakpoint starts its hit count again', async () => {
  const root = await folder({ 'loop.js': LOOP });
  const { onEvent, next } = listener();
  const debug = createDebugger({ onEvent });
  try {
    await debug.start(root, { file: 'loop.js', breakpoints: { 'loop.js': [{ line: 4, hits: '2' }] } });
    assert.strictEqual(await local(debug, await next('paused'), 'i'), '1', 'the second time is i = 1');
    await debug.breakpoints('loop.js', [{ line: 4, hits: '2', condition: 'true' }]);
    await debug.resume();
    assert.strictEqual(await local(debug, await next('paused'), 'i'), '3', 'counted from the start again: 2 is the first, 3 the second');
    await debug.breakpoints('loop.js', [{ line: 4, disabled: true }, { line: 10 }]);
    await debug.resume();
    assert.strictEqual((await next('paused')).frames[0].line, 10, 'a disabled one is passed over');
    await debug.resume();
    await next('exited');
  } finally {
    await debug.stop();
  }
});

test('a logpoint prints its message with the values and never stops; a disabled breakpoint does not stop either', async () => {
  const root = await folder({ 'loop.js': LOOP });
  const { onEvent, next, printed } = listener();
  const debug = createDebugger({ onEvent });
  try {
    await debug.start(root, { file: 'loop.js', breakpoints: { 'loop.js': [{ line: 4, log: 'i={i} total={total}' }, { line: 5, disabled: true }, { line: 10 }] } });
    const stop = await next('paused');
    assert.strictEqual(stop.frames[0].line, 10, 'only the plain breakpoint stopped it');
    await debug.resume();
    await next('exited');
    const text = printed();
    for (let i = 0; i < 6; i++) assert.ok(text.includes(`i=${i} total=${[0, 0, 1, 3, 6, 10][i]}\n`), `logged ${i}: ${text}`);
    assert.ok(/total 15/.test(text), 'the program still ran to its end');
  } finally {
    await debug.stop();
  }
});

test('exceptions: stop never, only when nothing catches them, or on every one', async () => {
  const root = await folder({ 'caught.js': "try { null.x; } catch (e) { console.log('caught'); }\nconsole.log('after');\n" });
  const run = async (mode) => {
    const { onEvent, next } = listener();
    const debug = createDebugger({ onEvent });
    try {
      await debug.start(root, { file: 'caught.js', exceptions: mode });
      const first = await Promise.race([next('paused').then((p) => ({ paused: p })), next('exited').then((e) => ({ exited: e }))]);
      if (first.paused) await debug.stop();
      return first;
    } finally {
      await debug.stop();
    }
  };
  assert.ok((await run('uncaught')).exited, 'a caught exception does not stop the default');
  assert.ok((await run('none')).exited);
  const all = await run('all');
  assert.strictEqual(all.paused.reason, 'exception');
  assert.match(all.paused.message, /TypeError/);
  const { onEvent } = listener();
  const debug = createDebugger({ onEvent });
  await assert.rejects(debug.exceptions('sometimes'), /Not a valid choice/);
  await debug.exceptions('all');
  assert.strictEqual(debug.exceptionMode, 'all');
});

test('a variable or a property can be given a new value while stopped, and pointing at code does not run it', async () => {
  const root = await folder({ 'loop.js': LOOP });
  const { onEvent, next } = listener();
  const debug = createDebugger({ onEvent });
  try {
    await debug.start(root, { file: 'loop.js', breakpoints: { 'loop.js': [10] } });
    const stop = await next('paused');
    const frame = stop.frames[0].id;
    const scopes = debug.scopes(frame);
    const script = scopes.find((s) => s.type === 'script' || s.type === 'module' || s.type === 'local');
    assert.ok(Number.isInteger(script.index));
    // `total` and `box` live in the script scope of a CommonJS file's function wrapper (local) or the script scope.
    const withTotal = (await Promise.all(scopes.map(async (s) => ({ s, rows: await debug.properties(s.id) })))).find(({ rows }) => rows.some((r) => r.name === 'total'));
    assert.ok(withTotal, 'found where total lives');
    assert.deepStrictEqual(await debug.setValue({ frameId: frame, scope: withTotal.s.index, name: 'total', expression: '100 + 1' }), { text: '101', type: 'number', id: null });
    assert.strictEqual((await debug.evaluate(frame, 'total')).text, '101');
    assert.strictEqual((await debug.properties(withTotal.s.id)).find((r) => r.name === 'total').text, '101', 'the list of variables shows it too (the engine lists them as they were when it stopped)');
    const box = await debug.evaluate(frame, 'box');
    assert.deepStrictEqual(await debug.setValue({ frameId: frame, objectId: box.id, name: 'n', expression: "'two'" }), { text: '"two"', type: 'string', id: null });
    assert.strictEqual((await debug.evaluate(frame, 'box.n')).text, '"two"');
    assert.match((await debug.setValue({ frameId: frame, scope: withTotal.s.index, name: 'total', expression: 'nope.nothing' })).error, /ReferenceError/);
    await assert.rejects(debug.setValue({ frameId: frame, name: 'total', expression: '1' }), /Nothing to change/);
    await assert.rejects(debug.setValue({ frameId: frame, scope: 99, name: 'total', expression: '1' }), /cannot be changed/);
    // Hovering: reading is fine, anything that changes the program is refused and does not happen.
    assert.strictEqual((await debug.evaluate(frame, 'total', true)).text, '101');
    assert.ok((await debug.evaluate(frame, 'total++', true)).error, 'a change is refused');
    assert.strictEqual((await debug.evaluate(frame, 'total')).text, '101');
    await debug.resume();
    await next('exited');
  } finally {
    await debug.stop();
  }
});

test('a program starts in the folder, with the arguments and environment it is given', async () => {
  const root = await folder({
    'app/main.js': "console.log(JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2), foo: process.env.FOO, noOptions: process.env.NODE_OPTIONS ?? null }));\n",
    'sub/.keep': '',
  });
  const { onEvent, next, printed } = listener();
  const debug = createDebugger({ onEvent });
  try {
    await assert.rejects(debug.start(root, { file: 'app/main.js', env: { 'bad name': 'x' } }), /environment/);
    await assert.rejects(debug.start(root, { file: 'app/main.js', cwd: '../elsewhere' }), /outside|ENOENT/);
    await assert.rejects(debug.start(root, { file: 'app/main.js', runtimeArgs: 'nope' }), /runtime arguments/);
    await assert.rejects(debug.start(root, { file: 'app/main.js', runtimeExecutable: '/bin/sh' }), /outside|Not a valid/);
    assert.strictEqual(debug.running, false);
    await debug.start(root, { file: 'app/main.js', cwd: 'sub', args: ['--fast', 'x y'], env: { FOO: 'bar' } });
    await next('exited');
    const got = JSON.parse(printed());
    assert.strictEqual(got.cwd, path.join(root, 'sub'));
    assert.deepStrictEqual(got.args, ['--fast', 'x y']);
    assert.strictEqual(got.foo, 'bar');
    assert.strictEqual(got.noOptions, null, 'what the app was started with does not reach the program');
  } finally {
    await debug.stop();
  }
});

test('a running program can be joined on its port, stopped at a breakpoint, and is left running when let go', async () => {
  const root = await folder({ 'server.js': ['let ticks = 0;', 'function tick() {', '  ticks++;', '  return ticks;', '}', 'setInterval(tick, 40);', ''].join('\n') });
  const child = spawn(process.execPath, ['--inspect=127.0.0.1:0', path.join(root, 'server.js')], { stdio: ['ignore', 'ignore', 'pipe'] });
  const port = await new Promise((resolve, reject) => {
    let text = '';
    const timer = setTimeout(() => reject(new Error('no port')), 10000);
    child.stderr.on('data', (d) => {
      text += d;
      const m = /ws:\/\/127\.0\.0\.1:(\d+)\//.exec(text);
      if (m) { clearTimeout(timer); resolve(Number(m[1])); }
    });
  });
  const { onEvent, next } = listener();
  const debug = createDebugger({ onEvent });
  try {
    await assert.rejects(debug.attach(root, { port: 0 }), /Not a valid port/);
    await assert.rejects(debug.attach(root, { port: 1 }), /No program is waiting/);
    await debug.attach(root, { port, breakpoints: { 'server.js': [3] } });
    assert.strictEqual((await next('started')).attached, true);
    const stop = await next('paused');
    assert.deepStrictEqual([stop.reason, stop.frames[0].name, stop.frames[0].path, stop.frames[0].line], ['breakpoint', 'tick', 'server.js', 3]);
    await debug.stop();
    const gone = await next('exited');
    assert.strictEqual(gone.attached, true);
    assert.strictEqual(debug.running, false);
    await new Promise((r) => setTimeout(r, 300));
    assert.strictEqual(child.exitCode, null, 'the program was not ended by letting go of it');
  } finally {
    await debug.stop();
    child.kill('SIGKILL');
  }
});

test('a changed parameter shows its new value in the list of variables until the program moves on', async () => {
  const root = await folder({ 'loop.js': LOOP });
  const { onEvent, next } = listener();
  const debug = createDebugger({ onEvent });
  try {
    await debug.start(root, { file: 'loop.js', breakpoints: { 'loop.js': [4] } });
    const stop = await next('paused');
    const frame = stop.frames[0].id;
    const [local] = debug.scopes(frame);
    assert.strictEqual((await debug.properties(local.id)).find((r) => r.name === 'i').text, '0');
    await debug.setValue({ frameId: frame, scope: local.index, name: 'i', expression: '40 + 2' });
    assert.strictEqual((await debug.properties(local.id)).find((r) => r.name === 'i').text, '42');
    assert.strictEqual((await debug.evaluate(frame, 'total += i; total')).text, '42', 'and the program uses it');
    await debug.resume();
    const again = await next('paused');
    const [fresh] = debug.scopes(again.frames[0].id);
    assert.strictEqual((await debug.properties(fresh.id)).find((r) => r.name === 'i').text, '1', 'the next call has its own value');
    await debug.breakpoints('loop.js', []);
    await debug.resume();
    await next('exited');
  } finally {
    await debug.stop();
  }
});
