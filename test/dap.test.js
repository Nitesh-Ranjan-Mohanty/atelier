'use strict';
// Debugging through a Debug Adapter Protocol adapter: the framing, a whole session against an adapter that behaves like
// a real one, the ways starting can fail, and (when Python with debugpy is there) a real adapter.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createDapDebugger, encode, frameReader, kindOf } = require('../src/main/dap');

const FAKE = path.join(__dirname, 'fixtures', 'fake-dap.js');
const adapter = { command: process.execPath, args: [FAKE] };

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

async function folder() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ce-dap-')));
  await fs.writeFile(path.join(root, 'program.py'), 'x = 41\ndef work():\n    y = x\n    return y\nwork()\n');
  await fs.mkdir(path.join(root, 'sub'));
  return root;
}

test('messages are framed with a length, read back from pieces of a stream, and bad ones are dropped', () => {
  const got = [];
  const read = frameReader((m) => got.push(m));
  const a = encode({ seq: 1, type: 'request', command: 'héllo' });
  assert.match(a.toString('ascii', 0, 24), /^Content-Length: \d+\r\n\r\n/);
  assert.strictEqual(Number(/Content-Length: (\d+)/.exec(a.toString('latin1'))[1]), Buffer.byteLength(JSON.stringify({ seq: 1, type: 'request', command: 'héllo' })), 'the length is in bytes, not characters');
  const b = encode({ seq: 2, type: 'event', event: 'x' });
  const all = Buffer.concat([a, b, Buffer.from('Content-Length: 5\r\n\r\n{nope'), encode({ seq: 3 })]);
  for (let i = 0; i < all.length; i += 7) read(all.subarray(i, i + 7)); // in small pieces
  assert.deepStrictEqual(got.map((m) => m.seq), [1, 2, 3]);
  assert.strictEqual(got[0].command, 'héllo');
  assert.throws(() => read(Buffer.from('Content-Length: 999999999\r\n\r\n')), /too big/);
  assert.deepStrictEqual([kindOf('int'), kindOf('str'), kindOf('bool'), kindOf('NoneType'), kindOf('Dict[str, int]'), kindOf('', 'None')], ['number', 'string', 'boolean', 'null', 'dictstrint', 'null']);
});

test('a program is run under an adapter: it stops where asked, shows its values, steps, changes them and runs to the end', async () => {
  const root = await folder();
  const { onEvent, next, seen, printed } = listener();
  const debug = createDapDebugger({ onEvent });
  try {
    await debug.start(root, {
      type: 'python', adapter, program: 'program.py', args: ['--fast', 'two words'], env: { FOO: 'bar' }, extra: { mode: 'debug' }, exceptions: 'all',
      breakpoints: { 'program.py': [{ line: 3, condition: 'x > 1', hits: '2', log: 'x={x}' }, { line: 5, disabled: true }, 7] },
    });
    await assert.rejects(debug.start(root, { type: 'python', adapter, program: 'program.py' }), /already being debugged/);
    const started = await next('started');
    assert.deepStrictEqual([started.file, started.attached], ['program.py', false]);
    const stop = await next('paused');
    assert.ok(seen.findIndex((e) => e.type === 'started') < 0, 'started was before the stop');
    assert.deepStrictEqual([stop.reason, stop.frames.map((f) => [f.name, f.path, f.line, f.col])], ['breakpoint', [['work', 'program.py', 3, 4], ['<module>', 'program.py', 1, 0], ['bootstrap', null, 9, 0]]]);

    // What was asked for reached the adapter: the program, its folder, and each breakpoint with its parts; not the disabled one.
    const out = JSON.parse(printed().slice('started '.length));
    assert.deepStrictEqual(out, { args: ['--fast', 'two words'], cwd: root, env: { FOO: 'bar' }, extra: 'debug' });
    const f = stop.frames[0].id;
    assert.deepStrictEqual(JSON.parse((await debug.evaluate(f, 'breakpoints')).text), [{ line: 3, condition: 'x > 1', hitCondition: '2', logMessage: 'x={x}' }, { line: 7 }]);
    assert.strictEqual(JSON.parse((await debug.evaluate(f, 'filters')).text).join(), 'raised', 'every exception: the adapter\'s "raised"');
    await debug.exceptions('uncaught');
    assert.strictEqual(JSON.parse((await debug.evaluate(f, 'filters')).text).join(), 'uncaught');
    await debug.exceptions('none');
    assert.strictEqual((await debug.evaluate(f, 'filters')).text, '[]');
    await assert.rejects(debug.exceptions('sometimes'), /Not a valid choice/);

    // Variables, from the adapter's own scopes; the global one is left out.
    const scopes = await debug.scopes(f);
    assert.deepStrictEqual(scopes.map((s) => [s.type, s.index, s.id]), [['local', 0, '11']]);
    const rows = await debug.properties(scopes[0].id);
    assert.deepStrictEqual(rows.map((r) => [r.name, r.text, r.type, r.id]), [['x', '41', 'number', null], ['user', "{'name': 'Ada'}", 'dict', '13'], ['none', 'None', 'null', null]]);
    assert.deepStrictEqual((await debug.properties('13')).map((r) => [r.name, r.text, r.type]), [['name', "'Ada'", 'string']]);
    await assert.rejects(debug.properties('nonsense'), /Not a valid object/);

    assert.deepStrictEqual(await debug.evaluate(f, 'x + 1'), { text: '42', type: 'number', id: null });
    assert.deepStrictEqual((await debug.evaluate(f, 'user')).id, '13');
    assert.deepStrictEqual(await debug.evaluate(f, 'nope'), { error: "NameError: name 'nope' is not defined" }, 'one line of the adapter\'s message');
    assert.strictEqual((await debug.evaluate(f, 'context')).text, 'repl');
    assert.strictEqual((await debug.evaluate(f, 'context', true)).text, 'hover', 'hovering says so, so the adapter can refuse to change anything');
    assert.ok((await debug.evaluate(f, 'x = 5', true)).error);
    await assert.rejects(debug.evaluate('9999', 'x'), /moved on/);

    assert.deepStrictEqual(await debug.setValue({ frameId: f, scope: 0, name: 'x', expression: '7' }), { text: '7', type: 'number', id: null });
    assert.strictEqual((await debug.evaluate(f, 'x + 1')).text, '8');
    assert.strictEqual((await debug.setValue({ frameId: f, objectId: '13', name: 'name', expression: "'Bo'" })).text, "'Bo'");
    await assert.rejects(debug.setValue({ frameId: f, scope: 9, name: 'x', expression: '1' }), /cannot be changed/);
    await assert.rejects(debug.setValue({ frameId: f, name: 'x', expression: '1' }), /cannot be changed/);

    // Stepping: it runs again (said at once, though the adapter says nothing), then stops one line on.
    await debug.stepOver();
    await next('resumed');
    const stepped = await next('paused');
    assert.deepStrictEqual([stepped.reason, stepped.frames[0].line], ['step', 4]);
    await debug.pause();
    assert.strictEqual((await next('paused')).reason, 'pause');
    await debug.resume();
    await next('resumed');
    const end = await next('exited');
    assert.deepStrictEqual([end.code, end.attached], [3, false]);
    assert.strictEqual(debug.running, false);
    assert.ok(/a warning/.test(seen.filter((e) => e.type === 'output' && e.payload.stream === 'err').map((e) => e.payload.text).join('')));
  } finally {
    await debug.stop();
  }
});

test('with no breakpoint the program just runs to its end; stopping while it is stopped ends it once', async () => {
  const root = await folder();
  const quick = listener();
  const a = createDapDebugger({ onEvent: quick.onEvent });
  await a.start(root, { type: 'python', adapter, program: 'program.py' });
  assert.strictEqual((await quick.next('exited')).code, 0);
  assert.strictEqual(quick.seen.filter((e) => e.type === 'paused').length, 0);

  const held = listener();
  const b = createDapDebugger({ onEvent: held.onEvent });
  await b.start(root, { type: 'python', adapter, program: 'program.py', stopOnEntry: true });
  assert.strictEqual((await held.next('paused')).reason, 'entry');
  await b.stop();
  assert.strictEqual(held.seen.filter((e) => e.type === 'exited').length, 1, 'said once');
  assert.strictEqual(b.running, false);
  await b.stop(); // nothing to stop is not an error
});

test('breakpoints can be changed while stopped, and a program can be joined rather than started', async () => {
  const root = await folder();
  const { onEvent, next } = listener();
  const debug = createDapDebugger({ onEvent });
  try {
    await debug.start(root, { type: 'python', adapter, request: 'attach', breakpoints: { 'program.py': [4] }, label: 'port 5678' });
    const started = await next('started');
    assert.deepStrictEqual([started.file, started.attached], ['port 5678', true]);
    const stop = await next('paused');
    assert.strictEqual(stop.frames[0].line, 4);
    await debug.breakpoints('program.py', [{ line: 9, condition: 'true' }]);
    assert.deepStrictEqual(JSON.parse((await debug.evaluate(stop.frames[0].id, 'breakpoints')).text), [{ line: 9, condition: 'true' }]);
    await assert.rejects(debug.breakpoints(5, []), /Not valid breakpoints/);
    await debug.stop();
    assert.strictEqual((await next('exited')).attached, true, 'it was let go, not ended');
  } finally {
    await debug.stop();
  }
});

test('starting fails clearly: no adapter, an adapter that dies, nothing to run, a program outside the folder', async () => {
  const root = await folder();
  const run = (options) => createDapDebugger({ onEvent: () => {} }).start(root, options);
  await assert.rejects(run({ type: 'python', adapter: { command: 'definitely-not-installed-adapter', args: [], hint: 'Install it.' }, program: 'program.py' }), /"definitely-not-installed-adapter" is not installed. Install it./);
  await assert.rejects(run({ type: 'python', adapter: { command: process.execPath, args: ['-e', 'process.exit(2)'] }, program: 'program.py' }), /stopped before it was ready \(exit 2\)/);
  await assert.rejects(run({ type: 'python', adapter, program: '' }), /no program/);
  await assert.rejects(run({ type: 'python', adapter, program: '../outside.py' }), /outside|ENOENT/);
  await assert.rejects(run({ type: 'python', adapter: null, program: 'program.py' }), /no debug adapter/);
  await assert.rejects(run({ type: 'python', adapter, program: 'program.py', args: 'no' }), /Not valid arguments/);
});

// A real adapter, when there is Python with debugpy: the same kind of session.
const python = (() => {
  for (const candidate of [process.env.ATELIER_TEST_PYTHON, 'python3', 'python'].filter(Boolean)) {
    try { execFileSync(candidate, ['-c', 'import debugpy'], { stdio: 'ignore' }); return candidate; } catch { /* not this one */ }
  }
  return null;
})();

test('debugpy: Python stops at a breakpoint, shows its values, steps and runs to the end', { skip: python ? false : 'Python with debugpy is not installed' }, async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ce-debugpy-')));
  await fs.writeFile(path.join(root, 'prog.py'), ['def add(a, b):', '    total = a + b', '    return total', '', 'user = {"name": "Ada"}', 'print("result", add(2, 3), user["name"])', ''].join('\n'));
  const { onEvent, next, printed } = listener();
  const debug = createDapDebugger({ onEvent });
  try {
    await debug.start(root, { type: 'python', adapter: { command: python, args: ['-m', 'debugpy.adapter'] }, program: 'prog.py', extra: { console: 'internalConsole', justMyCode: true }, breakpoints: { 'prog.py': [{ line: 2 }] } });
    const stop = await next('paused');
    assert.deepStrictEqual([stop.reason, stop.frames[0].name, stop.frames[0].path, stop.frames[0].line], ['breakpoint', 'add', 'prog.py', 2]);
    const f = stop.frames[0].id;
    const [local] = await debug.scopes(f);
    const names = Object.fromEntries((await debug.properties(local.id)).map((r) => [r.name, r.text]));
    assert.strictEqual(names.a, '2');
    assert.strictEqual(names.b, '3');
    assert.strictEqual((await debug.evaluate(f, 'a * 10 + b')).text, '23');
    assert.ok((await debug.evaluate(f, 'nope.nothing')).error);
    assert.strictEqual((await debug.setValue({ frameId: f, scope: local.index, name: 'a', expression: '40' })).text, '40');
    assert.strictEqual((await debug.evaluate(f, 'a + b')).text, '43');
    await debug.stepOver();
    const stepped = await next('paused');
    assert.deepStrictEqual([stepped.reason, stepped.frames[0].line], ['step', 3]);
    assert.strictEqual((await debug.evaluate(stepped.frames[0].id, 'total')).text, '43', 'the changed value was used');
    await debug.breakpoints('prog.py', []);
    await debug.resume();
    const end = await next('exited');
    assert.strictEqual(end.code, 0);
    assert.match(printed(), /result 43 Ada/);
  } finally {
    await debug.stop();
  }
});

// Delve, when it is installed (go install github.com/go-delve/delve/cmd/dlv@latest) and so is Go.
const delve = (() => {
  for (const candidate of [process.env.ATELIER_TEST_DLV, 'dlv'].filter(Boolean)) {
    try { execFileSync(candidate, ['version'], { stdio: 'ignore' }); execFileSync('go', ['version'], { stdio: 'ignore' }); return candidate; } catch { /* not this one */ }
  }
  return null;
})();

test('delve: a Go program stops at a breakpoint, shows its values, steps and runs to the end', { skip: delve ? false : 'Delve and Go are not installed', timeout: 120000 }, async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ce-delve-')));
  await fs.writeFile(path.join(root, 'main.go'), ['package main', '', 'import "fmt"', '', 'func add(a, b int) int {', '\ttotal := a + b', '\treturn total', '}', '', 'func main() {', '\tfmt.Println("result", add(2, 3))', '}', ''].join('\n'));
  const { onEvent, next, printed } = listener();
  const debug = createDapDebugger({ onEvent });
  try {
    await debug.start(root, { type: 'go', adapter: { ...require('../src/main/adapters').BUILTIN.go, command: delve }, program: 'main.go', extra: { mode: 'debug' }, breakpoints: { 'main.go': [{ line: 6 }] } });
    const stop = await next('paused', 90000);
    assert.deepStrictEqual([stop.reason, stop.frames[0].name, stop.frames[0].path, stop.frames[0].line], ['breakpoint', 'main.add', 'main.go', 6]);
    const f = stop.frames[0].id;
    const names = {};
    for (const scope of await debug.scopes(f)) for (const r of await debug.properties(scope.id)) names[r.name] = r.text;
    assert.strictEqual(names.a, '2');
    assert.strictEqual(names.b, '3');
    assert.strictEqual((await debug.evaluate(f, 'a * 10 + b')).text, '23');
    await debug.stepOver();
    const stepped = await next('paused');
    assert.deepStrictEqual([stepped.reason, stepped.frames[0].line], ['step', 7]);
    assert.strictEqual((await debug.evaluate(stepped.frames[0].id, 'total')).text, '5');
    await debug.breakpoints('main.go', []);
    await debug.resume();
    assert.strictEqual((await next('exited', 60000)).code, 0);
    assert.match(printed(), /result 5/);
  } finally {
    await debug.stop();
  }
});
