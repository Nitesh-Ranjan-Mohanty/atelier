'use strict';
// MCP used directly, with no model: the client against a real server (built with the official SDK) and against a hand-made one, and the
// manager that decides what may be started, called and shown.
const test = require('node:test');
const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Session, McpError } = require('../src/main/mcp-client');
const { createMcp, check, expand, shown, hashOf } = require('../src/main/mcp');

const FIXTURE = path.join(__dirname, 'mcp-server.fixture.js');
const RAW = path.join(__dirname, 'mcp-raw.fixture.js');
const stdio = (script = FIXTURE, ...args) => ({ command: process.execPath, args: [script, ...args] });

async function httpServer(t, env = {}) {
  const child = spawn(process.execPath, [FIXTURE, 'http'], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  const port = await new Promise((ok) => child.stdout.on('data', (d) => { const m = /listening (\d+)/.exec(String(d)); if (m) ok(m[1]); }));
  return `http://127.0.0.1:${port}/mcp`;
}
async function open(t, spec, options) {
  const session = new Session(spec, options);
  t.after(() => session.close());
  await session.start();
  return session;
}
const call = (s, name, args = {}, options) => s.request('tools/call', { name, arguments: args }, options);
const textOf = (r) => r.content.map((c) => c.text).join('');

// ---- the client ----
for (const kind of ['stdio', 'http']) {
  test(`${kind}: connect, list what the server offers, and call a tool`, async (t) => {
    const s = await open(t, kind === 'stdio' ? stdio(FIXTURE, 'stdio') : { url: await httpServer(t) });
    assert.deepStrictEqual([s.info.server.name, s.info.server.version], ['fixture', '1.2.3']);
    assert.strictEqual(s.info.protocolVersion, '2025-11-25');
    assert.match(s.info.instructions, /sums and echoes/);
    assert.deepStrictEqual(Object.keys(s.info.capabilities).sort(), ['prompts', 'resources', 'tools']);
    const tools = await s.list('tools/list', 'tools');
    assert.deepStrictEqual(tools.map((x) => x.name), ['add', 'echo', 'fail', 'slow', 'picture', 'wide']);
    assert.strictEqual(tools[0].annotations.readOnlyHint, true);
    assert.deepStrictEqual(tools.find((x) => x.name === 'echo').inputSchema.required, ['text']);
    assert.strictEqual(textOf(await call(s, 'add', { a: 2, b: 3 })), '5');
    assert.strictEqual(textOf(await call(s, 'echo', { text: 'hi', mode: 'upper', times: 2 })), 'HI HI');
    // A tool that fails says so in its answer; so does a tool that is not there (the SDK's server answers it that way).
    assert.deepStrictEqual((await call(s, 'fail')).isError, true);
    const missing = await call(s, 'nothing').catch((err) => err);
    assert.ok(missing instanceof McpError ? /nothing/i.test(missing.message) : missing.isError && /nothing/i.test(textOf(missing)), 'a tool that does not exist is reported');
    assert.deepStrictEqual((await s.list('resources/list', 'resources')).map((r) => r.uri), ['file:///readme']);
    assert.strictEqual((await s.request('resources/read', { uri: 'file:///readme' })).contents[0].text, 'hello from the readme');
    const prompt = await s.request('prompts/get', { name: 'greet', arguments: { name: 'Ann' } });
    assert.strictEqual(prompt.messages[0].content.text, 'Hello Ann');
  });

  test(`${kind}: a call that takes too long is given up on, and the next one still works; a call can also be cancelled`, async (t) => {
    const s = await open(t, kind === 'stdio' ? stdio(FIXTURE, 'stdio') : { url: await httpServer(t) });
    await assert.rejects(call(s, 'slow', { ms: 5000 }, { timeoutMs: 300 }), (err) => err.code === 'timeout' && /300 ms/.test(err.message));
    assert.strictEqual(textOf(await call(s, 'add', { a: 1, b: 1 })), '2');
    const stop = new AbortController();
    const waiting = call(s, 'slow', { ms: 5000 }, { signal: stop.signal });
    setTimeout(() => stop.abort(), 100);
    await assert.rejects(waiting, (err) => err.code === 'cancelled');
    assert.strictEqual(textOf(await call(s, 'add', { a: 2, b: 2 })), '4');
  });
}

test('stdio: the server stopping on its own is reported with what it said, and closing it ourselves is not news', async (t) => {
  const closed = [];
  const s = await open(t, stdio(RAW, 'exit'), { onClosed: (err) => closed.push(err?.message ?? null) });
  await new Promise((ok) => setTimeout(ok, 600));
  assert.match(closed[0], /exit code 3.*the database is gone/);
  await assert.rejects(call(s, 'x'), (err) => err.code === 'closed');
  const own = [];
  const t2 = new Session(stdio(FIXTURE, 'stdio'), { onClosed: (err) => own.push(err) });
  await t2.start();
  await t2.close();
  assert.deepStrictEqual(own, [null]);
});

test('a server is not started with the whole environment, and a missing program says so', async (t) => {
  process.env.ATELIER_TEST_SECRET = 'do-not-leak';
  t.after(() => { delete process.env.ATELIER_TEST_SECRET; });
  const probe = path.join(os.tmpdir(), `atelier-env-${process.pid}.js`);
  await fs.writeFile(probe, "require('node:fs').writeFileSync(process.argv[2], JSON.stringify({ secret: process.env.ATELIER_TEST_SECRET ?? null, given: process.env.GIVEN ?? null, path: !!process.env.PATH })); process.exit(0);");
  const out = `${probe}.json`;
  t.after(() => Promise.all([fs.rm(probe, { force: true }), fs.rm(out, { force: true })]));
  const s = new Session({ command: process.execPath, args: [probe, out], env: { GIVEN: 'yes' } });
  await assert.rejects(s.start(), /The server stopped/); // it is not a server; the environment it saw is what is being looked at
  await s.close();
  assert.deepStrictEqual(JSON.parse(await fs.readFile(out, 'utf8')), { secret: null, given: 'yes', path: true });
  await assert.rejects(new Session({ command: '/no/such/program' }).start(), (err) => err.code === 'start' && /not found/.test(err.message));
});

test('http: a token is sent, a server that wants one says so, and one that is not there is a plain message', async (t) => {
  const url = await httpServer(t, { REQUIRE_TOKEN: 'sekret' });
  await assert.rejects(new Session({ url }).start(), (err) => err.code === 'http' && /401/.test(err.message));
  const s = await open(t, { url, headers: { Authorization: 'Bearer sekret' } });
  assert.strictEqual(s.info.server.name, 'fixture');
  await assert.rejects(new Session({ url: 'http://127.0.0.1:9/mcp' }).start(), (err) => err.code === 'network' && /127\.0\.0\.1:9/.test(err.message));
});

test('the protocol: every page of a list, a server that asks for things, a line that is not a message, and a version nobody speaks', async (t) => {
  const logs = [];
  const notes = [];
  const s = await open(t, stdio(RAW, 'paged'), { onLog: (l) => logs.push(l), onNotification: (m, p) => notes.push([m, p.data ?? null]) });
  assert.deepStrictEqual((await s.list('tools/list', 'tools')).map((x) => x.name), ['tool0', 'tool1', 'tool2', 'tool3', 'tool4'], 'all three pages');
  assert.ok(logs.some((l) => /not a protocol message/i.test(l)), 'a stray line is noted and does not stop anything');
  assert.deepStrictEqual(notes, [['notifications/message', 'raw server is up']]);
  // The server asked for a ping, a model and the roots: the first is answered, the second refused, the third has nothing.
  const replies = JSON.parse(textOf(await call(s, 'replies')));
  assert.deepStrictEqual(replies['ping-1'], { result: {} });
  assert.deepStrictEqual(replies['sample-1'], { error: -32601 });
  assert.deepStrictEqual(replies['roots-1'], { result: { roots: [] } });
  await assert.rejects(new Session(stdio(RAW, 'badversion')).start(), (err) => err.code === 'version' && /1999-01-01/.test(err.message));
});

test('a server that sends an enormous line is cut off', async (t) => {
  const closed = [];
  const s = await open(t, stdio(RAW, 'paged'), { onClosed: (err) => closed.push(err?.code) });
  await assert.rejects(call(s, 'huge'), (err) => err.code === 'size');
  assert.deepStrictEqual(closed, ['size']);
}, { timeout: 30000 });

// ---- the manager ----
async function manager(t, { values = {}, project = null, audit = [] } = {}) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-mcp-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'project');
  await fs.mkdir(root);
  if (project) await fs.writeFile(path.join(root, '.mcp.json'), JSON.stringify(project));
  const config = { values: { 'mcp.enabled': true, 'terminal.enabled': true, 'mcp.allowedHosts': [], 'mcp.timeoutSeconds': 60, ...values }, locked: [] };
  const state = { trusted: true, changes: 0 };
  const mcp = createMcp({ file: path.join(dir, 'mcp-servers.json'), root: () => root, trusted: () => state.trusted, audit: (e) => audit.push(e), settings: () => config, version: '9.9', onChange: () => { state.changes++; } });
  t.after(() => mcp.dispose());
  return { mcp, config, state, root, dir, audit, run: (...a) => mcp.run(...a) };
}
const mine = { name: 'fixture', command: process.execPath, args: [FIXTURE, 'stdio'] };

test('manager: saved servers are checked, kept, listed, renamed and removed', async (t) => {
  const m = await manager(t);
  for (const bad of [{ name: '', command: 'x' }, { name: 'a/b', command: 'x' }, { name: 'ok' }, { name: 'ok', url: 'ftp://x' }, { name: 'ok', url: 'https://user:pw@x.example' }, { name: 'ok', url: 'nonsense' }]) {
    await assert.rejects(m.run('save', bad), Error, JSON.stringify(bad));
  }
  const id = await m.run('save', { ...mine, env: { GOOD: 'a', 'bad key': 'x' }, headers: { 'Content-Type': 'no' } });
  await assert.rejects(m.run('save', mine), /already exists/);
  let { servers, enabled } = await m.run('status');
  assert.strictEqual(enabled, true);
  assert.deepStrictEqual(servers.map((s) => [s.name, s.source, s.type, s.state]), [['fixture', 'yours', 'stdio', 'idle']]);
  assert.deepStrictEqual(servers[0].spec.env, { GOOD: 'a' }, 'a key that is not a name is dropped');
  const http = await m.run('save', { name: 'web', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer ${TOKEN}', 'Content-Type': 'no', Host: 'evil' } });
  ({ servers } = await m.run('status'));
  assert.deepStrictEqual(servers.find((s) => s.id === http).spec.headers, { Authorization: 'Bearer ${TOKEN}' }, 'the headers the protocol owns cannot be set');
  assert.strictEqual(await m.run('save', { ...mine, id, args: [FIXTURE, 'stdio', 'again'] }), id, 'saving over an id edits it');
  await m.run('remove', id);
  assert.deepStrictEqual((await m.run('status')).servers.map((s) => s.name), ['web']);
  assert.strictEqual((await fs.stat(path.join(m.dir, 'mcp-servers.json'))).mode & 0o777, 0o600);
});

test('manager: connect, use the tools and resources, and the audit log holds names but never arguments or answers', async (t) => {
  const m = await manager(t);
  const id = await m.run('save', mine);
  const d = await m.run('connect', id);
  assert.deepStrictEqual([d.state, d.server.name, d.protocolVersion], ['ready', 'fixture', '2025-11-25']);
  assert.deepStrictEqual(d.tools.map((x) => x.name), ['add', 'echo', 'fail', 'slow', 'picture', 'wide']);
  assert.strictEqual(d.tools[0].annotations.readOnlyHint, true);
  assert.deepStrictEqual(d.prompts[0].arguments, [{ name: 'name', description: '', required: true }]);
  assert.strictEqual((await m.run('status')).servers[0].state, 'ready');
  const sum = await m.run('call', id, 'add', { a: 40, b: 2 });
  assert.deepStrictEqual([sum.isError, sum.content], [false, [{ type: 'text', text: '42' }]]);
  assert.strictEqual((await m.run('call', id, 'fail')).isError, true);
  await assert.rejects(m.run('call', id, 'nope', {}), /no tool named nope/);
  assert.strictEqual(m.audit.at(-1).result, 'failed');
  const pic = await m.run('call', id, 'picture');
  assert.deepStrictEqual(pic.content.map((c) => c.type), ['image', 'text']);
  const wide = await m.run('call', id, 'wide');
  assert.deepStrictEqual(wide.content.map((c) => c.type), ['text', 'link', 'resource']);
  assert.deepStrictEqual(wide.structured, { ok: true, n: 3 });
  assert.strictEqual((await m.run('read', id, 'file:///readme')).content[0].text, 'hello from the readme');
  const greeting = await m.run('prompt', id, 'greet', { name: 'Ann' });
  assert.deepStrictEqual([greeting.messages[0].role, greeting.messages[0].text], ['user', 'Hello Ann']);
  await m.run('disconnect', id);
  assert.strictEqual((await m.run('status')).servers[0].state, 'idle');
  await assert.rejects(m.run('call', id, 'add', { a: 1, b: 1 }), /not connected/);
  const log = JSON.stringify(m.audit);
  assert.deepStrictEqual(m.audit.map((e) => e.operation), ['mcp:connect', ...Array(5).fill('mcp:tools/call'), 'mcp:resources/read', 'mcp:prompts/get', 'mcp:disconnect']);
  assert.ok(m.audit.every((e) => e.repository === 'mcp:fixture' && typeof e.user === 'string'));
  assert.deepStrictEqual(m.audit[1].details, ['add', 'arguments: a, b']);
  assert.ok(!/42|Ann|hello from/.test(log.replace('Hello', '')), 'no argument value or answer is in the log');
  assert.strictEqual(m.audit.find((e) => e.details[0] === 'nope').result, 'failed');
});

test('manager: what a server sends is made safe to show', () => {
  assert.strictEqual(shown({ type: 'image', mimeType: 'image/png', data: 'AAAA' }).type, 'image');
  assert.strictEqual(shown({ type: 'image', mimeType: 'image/svg+xml', data: 'PHN2Zz4=' }).type, 'other', 'an SVG can carry script');
  assert.strictEqual(shown({ type: 'image', mimeType: 'image/png', data: '" onerror="alert(1)' }).type, 'other', 'not base64');
  assert.strictEqual(shown({ type: 'image', mimeType: 'image/png', data: 'A'.repeat(4 * 1024 * 1024) }).type, 'other', 'too large');
  const long = shown({ type: 'text', text: 'x'.repeat(300000) });
  assert.strictEqual(long.text.length, 200000);
  assert.match(long.note, /Cut after/);
  assert.strictEqual(shown({ type: 'audio', mimeType: 'audio/wav', data: 'AAAA' }).type, 'other');
  assert.strictEqual(shown({ type: 'weird' }).type, 'other');
  assert.strictEqual(shown({ type: 'resource', resource: { uri: 'file:///x', blob: 'AAAA' } }).note, 'Binary content, which is not shown');
});

test('manager: policy decides what may start, and is checked again at every call', async (t) => {
  const off = await manager(t, { values: { 'mcp.enabled': false } });
  await assert.rejects(off.run('save', mine), /turned off/);
  const noTerminals = await manager(t, { values: { 'terminal.enabled': false } });
  const id = await noTerminals.run('save', mine);
  await assert.rejects(noTerminals.run('connect', id), /terminals are turned off/);
  const web = await manager(t, { values: { 'mcp.allowedHosts': ['allowed.example'] } });
  const bad = await web.run('save', { name: 'bad', url: 'https://elsewhere.example/mcp' });
  await assert.rejects(web.run('connect', bad), /not on the list/);
  const sub = await web.run('save', { name: 'sub', url: 'http://127.0.0.1:9/mcp' });
  await assert.rejects(web.run('connect', sub), /not on the list/);
  // Turning it off while connected stops further calls.
  const m = await manager(t);
  const live = await m.run('save', mine);
  await m.run('connect', live);
  m.config.values['mcp.enabled'] = false;
  await assert.rejects(m.run('call', live, 'add', { a: 1, b: 2 }), /turned off/);
});

test('manager: a project lists servers in .mcp.json, which only start once the window shows that exact definition and is told yes', async (t) => {
  const m = await manager(t, { project: { mcpServers: {
    fx: { command: process.execPath, args: [FIXTURE, 'stdio'], env: { TOKEN: '${HOME}' } },
    web: { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer ${T}' } },
    old: { type: 'sse', url: 'https://example.com/sse' },
    'bad/name': { command: 'x' },
  } } });
  const { servers, problems } = await m.run('status');
  assert.deepStrictEqual(servers.map((s) => [s.id, s.source]), [['project:fx', 'project'], ['project:web', 'project']]);
  assert.deepStrictEqual(servers.find((s) => s.id === 'project:web').spec.headers, ['Authorization'], 'header values are not sent to the window');
  assert.ok(problems.some((p) => /old.*SSE/.test(p)) && problems.some((p) => /bad\/name/.test(p)));
  const fx = servers.find((s) => s.id === 'project:fx');
  await assert.rejects(m.run('connect', 'project:fx'), /needs your approval/);
  await assert.rejects(m.run('connect', 'project:fx', 'not-the-hash'), /needs your approval/);
  assert.strictEqual((await m.run('connect', 'project:fx', fx.approval)).state, 'ready');
  await assert.rejects(m.run('remove', 'project:fx'), /remove it from that file/);
  assert.strictEqual((await m.run('status')).servers.filter((s) => s.source === 'project').length, 2, 'a project server cannot be removed from here');
  // The file changes: the old approval no longer fits.
  await m.run('disconnect', 'project:fx');
  await fs.writeFile(path.join(m.root, '.mcp.json'), JSON.stringify({ mcpServers: { fx: { command: process.execPath, args: [FIXTURE, 'stdio', 'changed'] } } }));
  await assert.rejects(m.run('connect', 'project:fx', fx.approval), /needs your approval/);
  // An untrusted folder lists nothing, and leaving a folder drops what it started.
  m.state.trusted = false;
  assert.deepStrictEqual((await m.run('status')).servers, []);
  m.state.trusted = true;
  const fresh = (await m.run('status')).servers[0];
  await m.run('connect', fresh.id, fresh.approval);
  await m.mcp.forgetProject();
  assert.strictEqual(m.mcp.connected(), 0);
});

test('manager: ${NAME} in a value comes from the environment, and one that is missing is said so before anything starts', async (t) => {
  process.env.ATELIER_T = 'abc';
  t.after(() => { delete process.env.ATELIER_T; });
  assert.strictEqual(expand('Bearer ${ATELIER_T}', 'x'), 'Bearer abc');
  assert.strictEqual(expand('${ATELIER_NOPE:-fallback}', 'x'), 'fallback');
  assert.throws(() => expand('${ATELIER_NOPE}', 'Header Authorization'), /Header Authorization uses ATELIER_NOPE, which is not set/);
  const url = await httpServer(t, { REQUIRE_TOKEN: 'abc' });
  const m = await manager(t);
  const id = await m.run('save', { name: 'tokened', url, headers: { Authorization: 'Bearer ${ATELIER_T}' } });
  assert.strictEqual((await m.run('connect', id)).server.name, 'fixture');
  const missing = await m.run('save', { name: 'untokened', url, headers: { Authorization: 'Bearer ${ATELIER_NOPE}' } });
  await assert.rejects(m.run('connect', missing), /ATELIER_NOPE/);
  assert.strictEqual((await m.run('status')).servers.find((s) => s.id === missing).state, 'idle');
});

test('manager: a server that stops is shown as closed with why, and can be connected again', async (t) => {
  const m = await manager(t);
  const id = await m.run('save', { name: 'raw', command: process.execPath, args: [RAW, 'exit'] });
  await m.run('connect', id);
  await new Promise((ok) => setTimeout(ok, 700));
  const s = (await m.run('status')).servers[0];
  assert.deepStrictEqual([s.state, /exit code 3.*the database is gone/.test(s.error)], ['idle', true]);
  assert.ok(m.state.changes > 1, 'the window was told');
  assert.ok(m.audit.some((e) => e.operation === 'mcp:closed' && e.result === 'failed'));
  assert.strictEqual((await m.run('connect', id)).state, 'ready', 'connecting again starts it again');
});

test('manager: quitting stops a server that is running, without waiting for anything', { skip: process.platform === 'win32' }, async (t) => {
  const m = await manager(t);
  const tag = `quit-${process.pid}-${Date.now()}`;
  const id = await m.run('save', { name: 'quit', command: process.execPath, args: [FIXTURE, 'stdio', tag] });
  await m.run('connect', id);
  const running = () => spawnSync('pgrep', ['-f', tag]).status === 0;
  assert.ok(running(), 'the server is running');
  m.mcp.disposeNow();
  for (let i = 0; i < 30 && running(); i++) await new Promise((ok) => setTimeout(ok, 100));
  assert.ok(!running(), 'and is gone');
  assert.strictEqual(m.mcp.connected(), 0);
});

test('check: what the form sends', () => {
  assert.deepStrictEqual(check({ name: ' s ', command: 'node', args: ['a', 3, 'b'], env: { A: 'x', 'b c': 'y' }, cwd: ' /tmp ' }), { name: 's', type: 'stdio', command: 'node', args: ['a', 'b'], env: { A: 'x' }, cwd: '/tmp' });
  assert.strictEqual(hashOf({ type: 'stdio', command: 'a', args: [], env: {} }).length, 12);
  assert.notStrictEqual(hashOf({ type: 'stdio', command: 'a', args: [] }), hashOf({ type: 'stdio', command: 'a', args: ['b'] }));
});
