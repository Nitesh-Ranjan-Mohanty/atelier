'use strict';
// Debugging a program in any language that has a Debug Adapter Protocol adapter: debugpy for Python, Delve for Go, and
// whatever else the settings name. The adapter is a program of its own that talks JSON over its input and output; this
// speaks to it and gives the page the same events and steps as the Node debugger (debugger.js) does, so one Debug
// window serves for both.
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const project = require('./project');
const bp = require('./breakpoints');

const MAX_MESSAGE = 32 * 1024 * 1024;
const MAX_TEXT = 300;
const MAX_OUTPUT = 20000;
const MAX_PROPERTIES = 200;
const clip = (text) => (String(text).length > MAX_TEXT ? `${String(text).slice(0, MAX_TEXT)}…` : String(text));

/** One message in the protocol's framing: a Content-Length header, a blank line, the JSON. */
const encode = (message) => {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body]);
};

/** Reads that framing from pieces of a stream; calls back with each message. A message that is not valid JSON is dropped. */
function frameReader(onMessage) {
  let buffer = Buffer.alloc(0);
  return (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const head = buffer.indexOf('\r\n\r\n');
      if (head < 0) return;
      const found = /Content-Length: *(\d+)/i.exec(buffer.subarray(0, head).toString('ascii'));
      if (!found) { buffer = buffer.subarray(head + 4); continue; }
      const length = Number(found[1]);
      if (length > MAX_MESSAGE) { buffer = Buffer.alloc(0); throw new Error('A message from the debug adapter is too big'); }
      if (buffer.length < head + 4 + length) return;
      const body = buffer.subarray(head + 4, head + 4 + length).toString('utf8');
      buffer = buffer.subarray(head + 4 + length);
      let message;
      try { message = JSON.parse(body); } catch { continue; }
      onMessage(message);
    }
  };
}

// What the page's colouring calls a value, from the name the adapter gives its type.
function kindOf(type = '', value = '') {
  const t = String(type).toLowerCase();
  if (/^(int|float|number|double|complex|long|uint|int\d+|float\d+)$/.test(t)) return 'number';
  if (/^(str|string|unicode)$/.test(t)) return 'string';
  if (/^(bool|boolean)$/.test(t)) return 'boolean';
  if (/^(nonetype|null|nil|undefined)$/.test(t) || value === 'None' || value === 'nil') return 'null';
  return t.replace(/[^\w-]/g, '').slice(0, 30) || 'object';
}

const shown = (v) => ({ text: clip(v.value ?? v.result ?? ''), type: kindOf(v.type, v.value ?? v.result), id: v.variablesReference ? String(v.variablesReference) : null });

/**
 * @param {{ onEvent: (type: string, payload?: any) => void, log?: (level: string, text: string) => void }} deps
 */
function createDapDebugger({ onEvent, log = () => {} }) {
  /** @type {any} */
  let session = null;
  /** @type {Map<string, Map<number, any>>} */
  const wanted = new Map(); // path -> breakpoints by line
  let exceptionMode = 'uncaught';

  function wantFor(rel, items) {
    const lines = new Map();
    for (const item of (Array.isArray(items) ? items : []).slice(0, 500)) {
      const spec = bp.normalize(item);
      if (spec) lines.set(spec.line, spec);
    }
    if (lines.size) wanted.set(rel, lines);
    else wanted.delete(rel);
  }

  function request(command, args = {}, timeout = 30000) {
    const s = session;
    if (!s?.child || s.child.exitCode !== null || s.child.killed) return Promise.reject(new Error('The debug adapter is not running'));
    return new Promise((resolve, reject) => {
      const seq = s.seq++;
      const timer = setTimeout(() => { s.pending.delete(seq); reject(new Error(`${command} timed out`)); }, timeout);
      s.pending.set(seq, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      s.write(encode({ seq, type: 'request', command, arguments: args }), (err) => { if (err) { clearTimeout(timer); s.pending.delete(seq); reject(err); } });
    });
  }

  const relativeOf = (file) => {
    if (!session || typeof file !== 'string') return null;
    const rel = path.relative(session.root, file);
    return rel.startsWith('..') || path.isAbsolute(rel) ? null : rel.split(path.sep).join('/');
  };

  async function sendBreakpoints(rel) {
    const s = session;
    if (!s?.ready) return;
    const specs = [...(wanted.get(rel) ?? new Map()).values()].filter((x) => !x.disabled);
    const body = await request('setBreakpoints', {
      source: { path: path.join(s.root, rel) },
      breakpoints: specs.map((x) => ({ line: x.line, ...(x.condition ? { condition: x.condition } : {}), ...(x.hits ? { hitCondition: x.hits } : {}), ...(x.log ? { logMessage: x.log } : {}) })),
      lines: specs.map((x) => x.line),
    }).catch(() => null);
    return body;
  }

  // The adapter names the kinds of exception it can stop for; "all" and "uncaught" are the nearest of them.
  async function sendExceptions() {
    const s = session;
    if (!s?.ready) return;
    const offered = (s.caps?.exceptionBreakpointFilters ?? []).map((f) => f.filter);
    const pick = exceptionMode === 'all' ? ['raised', 'all', 'panic'] : exceptionMode === 'uncaught' ? ['uncaught', 'userUnhandled', 'unhandled'] : [];
    const filters = pick.filter((f) => offered.includes(f)).slice(0, 1);
    if (offered.length || filters.length) await request('setExceptionBreakpoints', { filters }).catch(() => {});
  }

  function output(stream, text) {
    const s = String(text);
    onEvent('output', { stream, text: s.length > MAX_OUTPUT ? `${s.slice(0, MAX_OUTPUT)}…\n` : s });
  }

  async function stopped(body) {
    const s = session;
    if (!s) return;
    s.threadId = body.threadId ?? s.threadId ?? (await request('threads').then((r) => r.threads?.[0]?.id).catch(() => 1));
    let list = [];
    try {
      list = (await request('stackTrace', { threadId: s.threadId, startFrame: 0, levels: 50 })).stackFrames ?? [];
    } catch (err) {
      log('warn', `stack trace: ${err.message}`);
    }
    if (session !== s) return;
    s.running = false;
    s.frames = list.map((f) => ({ id: String(f.id), name: f.name || '(anonymous)', path: relativeOf(f.source?.path), url: f.source?.path ?? f.source?.name ?? '', line: f.line ?? 1, col: Math.max((f.column ?? 1) - 1, 0) }));
    const reason = body.reason === 'exception' ? 'exception' : body.reason === 'breakpoint' ? 'breakpoint' : body.reason === 'entry' ? 'entry' : body.reason === 'pause' ? 'pause' : 'step';
    onEvent('paused', { reason, message: reason === 'exception' ? clip(body.text ?? body.description ?? 'An exception was raised').split('\n')[0] : '', frames: s.frames });
  }

  function onMessage(msg) {
    const s = session;
    if (!s) return;
    if (msg.type === 'response') {
      const waiting = s.pending.get(msg.request_seq);
      s.pending.delete(msg.request_seq);
      if (!waiting) return;
      if (msg.success) waiting.resolve(msg.body ?? {});
      else waiting.reject(new Error(String(msg.message ?? msg.body?.error?.format ?? `${msg.command} failed`).split('\n')[0]));
    } else if (msg.type === 'event') {
      const body = msg.body ?? {};
      if (msg.event === 'initialized') s.gotInitialized();
      else if (msg.event === 'output') { if (body.category !== 'telemetry') output(body.category === 'stderr' ? 'err' : 'out', body.output ?? ''); }
      else if (msg.event === 'stopped') stopped(body).catch(() => {});
      else if (msg.event === 'continued') resumed();
      else if (msg.event === 'exited') s.exitCode = body.exitCode ?? null;
      else if (msg.event === 'terminated') end();
    } else if (msg.type === 'request') {
      // Nothing the adapter may ask of this side is supported (a terminal of its own, starting another session).
      s.write(encode({ seq: s.seq++, type: 'response', request_seq: msg.seq, success: false, command: msg.command, message: `${msg.command} is not supported` }), () => {});
    }
  }

  function resumed() {
    const s = session;
    if (!s || s.running) return;
    s.running = true;
    s.frames = [];
    s.scopes.clear();
    onEvent('resumed');
  }

  // The program has finished (or been let go): say so once, and let the adapter go.
  function finish(code) {
    const s = session;
    if (!s) return;
    session = null;
    for (const w of s.pending.values()) w.reject(new Error('The program ended'));
    s.pending.clear();
    onEvent('exited', { code: s.exitCode ?? code ?? null, signal: null, attached: s.attached });
    s.done();
  }

  function end() {
    const s = session;
    if (!s || s.ending) return;
    s.ending = true;
    request('disconnect', { terminateDebuggee: !s.attached }, 3000).catch(() => {}).finally(() => {
      setTimeout(() => { if (s.child.exitCode === null) s.child.kill('SIGKILL'); }, 1500).unref();
      finish(null);
      s.socket?.destroy();
      s.child.kill('SIGTERM');
    });
  }

  // An adapter that listens on a port instead of speaking on its input and output (Delve does): it says where, once, and only
  // this computer is ever connected to.
  function connectTcp(s, child, onData) {
    return new Promise((resolve, reject) => {
      let seen = '';
      const timer = setTimeout(() => reject(new Error('The debug adapter did not say where it listens')), 30000);
      child.stdout.on('data', (d) => {
        // After that, what the adapter's own output carries is the program's (Delve runs it with the adapter's output).
        if (s.socket) return output('out', d);
        if (s.connecting) return;
        seen += d;
        const found = /(?:127\.0\.0\.1|localhost|\[?::1\]?):(\d{2,5})\b/.exec(seen);
        if (!found) return;
        s.connecting = true;
        clearTimeout(timer);
        const socket = net.connect({ host: '127.0.0.1', port: Number(found[1]) });
        socket.once('error', reject);
        socket.once('connect', () => {
          s.socket = socket;
          s.write = (b, cb) => socket.write(b, cb);
          socket.on('data', onData);
          socket.on('error', () => {});
          socket.on('close', () => { if (session === s) { if (s.ready) finish(null); } });
          resolve();
        });
      });
      child.once('exit', () => { clearTimeout(timer); reject(new Error('The debug adapter stopped before it was ready')); });
    });
  }

  /**
   * @param {string} root the opened folder
   * @param {{ type: string, adapter: { command: string, args: string[], transport?: string, hint?: string }, request?: 'launch' | 'attach', program?: string, args?: string[], cwd?: string,
   *   env?: Record<string, string>, extra?: Record<string, unknown>, breakpoints?: Record<string, any[]>, exceptions?: string, stopOnEntry?: boolean, label?: string }} options
   */
  async function start(root, options) {
    if (session) throw new Error('A program is already being debugged; stop it first');
    const { type, adapter, request: kind = 'launch', args = [], env, extra = {}, breakpoints = {}, exceptions, stopOnEntry = false } = options;
    if (!adapter?.command || typeof adapter.command !== 'string' || !Array.isArray(adapter.args)) throw new Error(`There is no debug adapter set up for ${type}`);
    if (!Array.isArray(args) || args.length > 50 || !args.every((a) => typeof a === 'string' && a.length <= 1000)) throw new Error('Not valid arguments');
    const launchArgs = { ...extra };
    if (kind === 'launch') {
      if (typeof options.program !== 'string' || !options.program) throw new Error('Nothing to run: this configuration has no program');
      const program = await project.resolve(root, options.program);
      Object.assign(launchArgs, { program, args, cwd: options.cwd ? await project.resolve(root, options.cwd) : path.dirname(program), ...(env && Object.keys(env).length ? { env } : {}), stopOnEntry });
    }
    wanted.clear();
    for (const [rel, items] of Object.entries(breakpoints)) wantFor(rel, items);
    if (exceptions !== undefined) exceptionMode = ['none', 'uncaught', 'all'].includes(exceptions) ? exceptions : 'uncaught';

    const child = spawn(adapter.command, adapter.args, { cwd: root, env: { ...process.env, PYTHONUNBUFFERED: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
    /** @type {any} */
    const s = { root, child, socket: null, write: (b, cb) => child.stdin.write(b, cb), seq: 1, pending: new Map(), caps: {}, frames: [], scopes: new Map(), threadId: null, ready: false, running: true, ending: false, attached: kind === 'attach', exitCode: null, done: () => {}, gotInitialized: () => {} };
    session = s;
    s.ended = new Promise((ok) => { s.done = ok; });
    const initialized = new Promise((ok) => { s.gotInitialized = ok; });
    const read = frameReader(onMessage);
    const onData = (d) => { try { read(d); } catch (err) { output('err', `${err.message}\n`); end(); } };
    const tcp = adapter.transport === 'tcp';
    if (!tcp) child.stdout.on('data', onData);
    child.stderr.on('data', (d) => output('err', d));
    child.stdin.on('error', () => {});
    const failed = new Promise((_, reject) => {
      child.on('error', (/** @type {any} */ err) => reject(new Error(err.code === 'ENOENT' || err.code === 'EACCES' ? `The debug adapter "${adapter.command}" is not installed. ${adapter.hint ?? ''}`.trim() : err.message)));
      child.on('exit', (code) => { if (!s.ready) reject(new Error(`The debug adapter stopped before it was ready${code ? ` (exit ${code})` : ''}`)); else { finish(code); } });
    });
    failed.catch(() => {});

    try {
      const work = (async () => {
        if (tcp) await connectTcp(s, child, onData);
        s.caps = await request('initialize', { clientID: 'atelier', clientName: 'Atelier', adapterID: type, locale: 'en', linesStartAt1: true, columnsStartAt1: true, pathFormat: 'path', supportsVariableType: true, supportsRunInTerminalRequest: false, supportsStartDebuggingRequest: false });
        // The adapter answers the launch only once configuration is done, so it is not waited for yet.
        const launched = request(kind, launchArgs, 60000);
        launched.catch(() => {});
        let waiting;
        await Promise.race([initialized, new Promise((_, no) => { waiting = setTimeout(() => no(new Error('The debug adapter did not say it was ready')), 20000); }), launched.then(() => null)]).finally(() => clearTimeout(waiting));
        s.ready = true;
        for (const rel of wanted.keys()) await sendBreakpoints(rel);
        await sendExceptions();
        onEvent('started', { file: options.label ?? options.program ?? type, attached: s.attached });
        if (s.caps.supportsConfigurationDoneRequest) await request('configurationDone');
        await launched;
      })();
      work.catch(() => {}); // when the adapter dies first its requests fail too, and nobody is waiting for them
      await Promise.race([failed, work]);
    } catch (err) {
      await stop();
      throw err;
    }
  }

  /** Ends the program (or lets go of one that was joined) and resolves once it has gone. */
  function stop() {
    const s = session;
    if (!s) return Promise.resolve();
    end();
    return s.ended;
  }

  const frameOf = (id) => {
    const frame = session?.frames.find((f) => f.id === String(id));
    if (!frame) throw new Error('The program has moved on; look again');
    return frame;
  };
  const thread = () => session?.threadId ?? 1;
  const go = (command) => async () => {
    await request(command, { threadId: thread() });
    resumed();
    return null;
  };

  async function scopeList(frameId) {
    const frame = frameOf(frameId);
    if (!session.scopes.has(frame.id)) session.scopes.set(frame.id, (await request('scopes', { frameId: Number(frame.id) })).scopes ?? []);
    return session.scopes.get(frame.id);
  }

  async function evaluate(frameId, expression, sideEffectFree = false) {
    if (typeof expression !== 'string' || !expression.trim() || expression.length > 5000) throw new Error('Nothing to evaluate');
    const frame = frameOf(frameId);
    try {
      return shown(await request('evaluate', { expression, frameId: Number(frame.id), context: sideEffectFree ? 'hover' : 'repl' }));
    } catch (err) {
      return { error: clip(err.message) };
    }
  }

  return {
    start,
    stop,
    get running() { return !!session; },
    get exceptionMode() { return exceptionMode; },
    resume: go('continue'),
    pause: async () => { await request('pause', { threadId: thread() }); return null; },
    stepOver: go('next'),
    stepInto: go('stepIn'),
    stepOut: go('stepOut'),
    async breakpoints(rel, items) {
      if (typeof rel !== 'string' || !Array.isArray(items)) throw new Error('Not valid breakpoints');
      wantFor(rel, items);
      await sendBreakpoints(rel);
      return null;
    },
    async exceptions(mode) {
      if (!['none', 'uncaught', 'all'].includes(mode)) throw new Error('Not a valid choice');
      exceptionMode = mode;
      await sendExceptions();
      return null;
    },
    /** The scopes of one frame: where its variables are, by the adapter's own names. */
    async scopes(frameId) {
      const list = await scopeList(frameId);
      return list.map((sc, index) => ({ type: /local/i.test(sc.name) ? 'local' : /global/i.test(sc.name) ? 'global' : sc.name, name: sc.name, id: String(sc.variablesReference), index }))
        .filter((sc) => sc.type !== 'global' || list.length === 1);
    },
    async properties(id) {
      const ref = Number(id);
      if (!Number.isInteger(ref) || ref <= 0) throw new Error('Not a valid object');
      const body = await request('variables', { variablesReference: ref });
      return (body.variables ?? []).slice(0, MAX_PROPERTIES).map((v) => ({ name: v.name, ...shown(v) }));
    },
    evaluate,
    async setValue({ frameId, scope, objectId, name, expression }) {
      if (typeof name !== 'string' || !name || name.length > 200 || typeof expression !== 'string' || !expression.trim() || expression.length > 5000) throw new Error('Nothing to change');
      frameOf(frameId);
      let ref;
      if (Number.isInteger(scope)) ref = (await scopeList(frameId))[scope]?.variablesReference;
      else if (typeof objectId === 'string') ref = Number(objectId);
      if (!ref) throw new Error('That scope cannot be changed');
      try {
        return shown(await request('setVariable', { variablesReference: ref, name, value: expression }));
      } catch (err) {
        return { error: clip(err.message) };
      }
    },
  };
}

module.exports = { createDapDebugger, encode, frameReader, kindOf };
