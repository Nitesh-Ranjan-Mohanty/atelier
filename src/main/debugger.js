'use strict';
// Debugging Node programs through the inspector protocol. The app starts the program itself, with
// its debugger on a random local port and stopped before the first line, so every breakpoint is in
// place before any of it runs. TypeScript files run with Node's own type stripping, which keeps
// line numbers as they are. Only one program is debugged at a time.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL, fileURLToPath } = require('node:url');
const project = require('./project');
const bp = require('./breakpoints');
const { skipPatterns } = require('./launch');

const RUNNABLE = /\.(?:m?js|cjs|m?ts|cts)$/;
const TYPESCRIPT = /\.(?:m?ts|cts)$/;
const MAX_PROPERTIES = 200;
const MAX_TEXT = 300;
const MAX_OUTPUT = 20000;
const EXCEPTIONS = new Set(['none', 'uncaught', 'all']);
const PORTS = (n) => Number.isInteger(n) && n >= 1 && n <= 65535;

function findNode() {
  const name = process.platform === 'win32' ? 'node.exe' : 'node';
  const found = (process.env.PATH ?? '').split(path.delimiter).map((d) => path.join(d, name)).find((p) => fs.existsSync(p));
  if (found) return { command: found, env: {} };
  // Inside the app, its own Node can run the program when there is none on the path.
  return process.versions.electron ? { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } } : null;
}

const clip = (text) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text);

// A value as the debugger shows it, with an id to open it when it has parts of its own.
function show(value) {
  if (!value) return { text: 'undefined', type: 'undefined', id: null };
  const { type, subtype, description, objectId } = value;
  if (type === 'string') return { text: JSON.stringify(clip(String(value.value))), type: 'string', id: null };
  if (type === 'number' || type === 'bigint' || type === 'boolean') return { text: value.unserializableValue ?? String(value.value), type, id: null };
  if (type === 'undefined') return { text: 'undefined', type, id: null };
  if (subtype === 'null') return { text: 'null', type: 'null', id: null };
  if (type === 'symbol') return { text: description ?? 'Symbol()', type, id: null };
  if (type === 'function') return { text: clip((description ?? 'function').split('\n')[0]), type, id: objectId ?? null };
  return { text: clip((description ?? value.className ?? type).split('\n')[0]), type: subtype ?? type, id: objectId ?? null };
}

/**
 * @param {{ onEvent: (type: string, payload?: any) => void, log?: (level: string, text: string) => void }} deps
 */
function createDebugger({ onEvent, log = () => {} }) {
  /** @type {any} */
  let session = null;
  /** @type {Map<string, Map<number, ReturnType<typeof bp.normalize>>>} */
  const wanted = new Map(); // path -> breakpoints by line (1-based), whether or not a program is running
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

  function connect(url) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.addEventListener('open', () => resolve(socket), { once: true });
      socket.addEventListener('error', () => reject(new Error('Could not connect to the debugger')), { once: true });
    });
  }

  function relativeOf(url) {
    if (!session || typeof url !== 'string' || !url.startsWith('file:')) return null;
    try {
      const rel = path.relative(session.root, fileURLToPath(url));
      return rel.startsWith('..') || path.isAbsolute(rel) ? null : rel.split(path.sep).join('/');
    } catch {
      return null;
    }
  }

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const s = session;
    if (!s?.socket || s.socket.readyState !== 1) return reject(new Error('The program is not being debugged'));
    const id = s.next++;
    const timer = setTimeout(() => { s.pending.delete(id); reject(new Error(`${method} timed out`)); }, 20000);
    s.pending.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    s.socket.send(JSON.stringify({ id, method, params }));
  });

  // Each breakpoint is put in with the condition that makes it what it is (see breakpoints.js); one that was
  // edited, switched off or taken away is removed first, and its hit count starts again.
  async function syncBreakpoints(rel) {
    const s = session;
    if (!s?.ready) return;
    const specs = wanted.get(rel) ?? new Map();
    const have = s.breakpoints.get(rel) ?? new Map();
    const where = (line) => `${rel}:${line}`;
    for (const [line, entry] of have) {
      const spec = specs.get(line);
      if (spec && !spec.disabled && entry.sig === bp.signature(spec, where(line))) continue;
      have.delete(line);
      await send('Debugger.removeBreakpoint', { breakpointId: entry.id }).catch(() => {});
      await send('Runtime.evaluate', { expression: `globalThis.__atelierHits && delete globalThis.__atelierHits[${JSON.stringify(where(line))}]`, silent: true }).catch(() => {});
    }
    for (const [line, spec] of specs) {
      if (spec.disabled || have.has(line)) continue;
      const condition = bp.conditionFor(spec, where(line));
      const found = await send('Debugger.setBreakpointByUrl', { lineNumber: line - 1, url: pathToFileURL(path.join(s.root, rel)).href, ...(condition ? { condition } : {}) }).catch(() => null);
      if (found) have.set(line, { id: found.breakpointId, sig: bp.signature(spec, where(line)) });
    }
    s.breakpoints.set(rel, have);
  }

  function paused(params) {
    const s = session;
    if (!s) return;
    // Stopped before its first line: carry on, unless asked to stop there.
    if (s.first) {
      s.first = false;
      if (!s.stopOnEntry && !params.hitBreakpoints?.length) return void send('Debugger.resume').catch(() => {});
    }
    s.frames = params.callFrames.map((f, i) => {
      const url = s.scripts.get(f.location.scriptId) ?? f.url ?? '';
      return { id: f.callFrameId, index: i, name: f.functionName || (i === params.callFrames.length - 1 ? '(program)' : '(anonymous)'), path: relativeOf(url), url, line: f.location.lineNumber + 1, col: f.location.columnNumber ?? 0, scopes: f.scopeChain };
    });
    const exception = params.reason === 'exception' || params.reason === 'promiseRejection';
    onEvent('paused', {
      reason: exception ? 'exception' : params.hitBreakpoints?.length ? 'breakpoint' : params.reason === 'other' ? 'pause' : params.reason === 'Break on start' ? 'entry' : 'step',
      message: exception ? clip(params.data?.description ?? params.data?.value ?? 'An exception was thrown').split('\n')[0] : '',
      frames: s.frames.map(({ id, name, path: p, url, line, col }) => ({ id, name, path: p, url, line, col })),
    });
  }

  function message(data) {
    const s = session;
    let msg;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    if (msg.id !== undefined) {
      const waiting = s.pending.get(msg.id);
      s.pending.delete(msg.id);
      if (msg.error) waiting?.reject(new Error(msg.error.message));
      else waiting?.resolve(msg.result);
    } else if (msg.method === 'Debugger.scriptParsed') {
      s.scripts.set(msg.params.scriptId, msg.params.url);
    } else if (msg.method === 'Debugger.paused') {
      s.edited.clear();
      paused(msg.params);
    } else if (msg.method === 'Debugger.resumed') {
      s.frames = [];
      s.edited.clear();
      onEvent('resumed');
    }
  }

  function output(stream, chunk) {
    const text = String(chunk);
    onEvent('output', { stream, text: text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}…\n` : text });
  }

  function finish(code, signal) {
    const s = session;
    if (!s) return;
    session = null;
    for (const w of s.pending.values()) w.reject(new Error('The program ended'));
    try {
      s.socket?.close();
    } catch {
      // Already closed.
    }
    onEvent('exited', { code, signal, attached: !s.child });
    s.done();
  }

  /** Connects to the inspector of a session, then lets it know what is wanted: exceptions, files to skip, breakpoints. */
  async function connectSession(s, url) {
    s.socket = await connect(url);
    s.socket.addEventListener('message', (e) => message(e.data));
    s.socket.addEventListener('close', () => {
      if (session !== s) return;
      if (!s.child) finish(null, null); // attached: the program carries on without us
      else if (!s.letGo) stop();
    });
    await send('Runtime.enable');
    await send('Debugger.enable');
    await send('Debugger.setPauseOnExceptions', { state: exceptionMode });
    // Node's own code and installed packages are stepped over, and whatever else a configuration asks to skip.
    await send('Debugger.setBlackboxPatterns', { patterns: s.skip }).catch(() => {});
    s.ready = true;
    for (const rel of wanted.keys()) await syncBreakpoints(rel);
  }

  function takeWanted(breakpoints, exceptions) {
    wanted.clear();
    for (const [rel, items] of Object.entries(breakpoints ?? {})) wantFor(rel, items);
    if (exceptions !== undefined) exceptionMode = EXCEPTIONS.has(exceptions) ? exceptions : 'uncaught';
  }

  /** A command for the runtime: a name on the path, or a program inside the folder. */
  async function runtimeFor(root, runtimeExecutable) {
    if (!runtimeExecutable) return null;
    if (typeof runtimeExecutable !== 'string' || runtimeExecutable.length > 500) throw new Error('Not a valid runtime');
    if (/^[\w.+-]+$/.test(runtimeExecutable)) return { command: runtimeExecutable, env: {} };
    return { command: await project.resolve(root, runtimeExecutable), env: {} };
  }

  const validEnv = (env) => {
    if (env === undefined) return {};
    if (!env || typeof env !== 'object' || Array.isArray(env) || Object.keys(env).length > 100) throw new Error('Not a valid environment');
    for (const [k, v] of Object.entries(env)) if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || typeof v !== 'string' || v.length > 5000) throw new Error('Not a valid environment');
    return env;
  };

  const validList = (list, what, max) => {
    if (list === undefined) return [];
    if (!Array.isArray(list) || list.length > max || !list.every((a) => typeof a === 'string' && a.length <= 1000)) throw new Error(`Not valid ${what}`);
    return list;
  };

  /**
   * Runs a program under the debugger.
   * @param {string} root the opened folder
   * @param {{ file: string, args?: string[], breakpoints?: Record<string, any[]>, stopOnEntry?: boolean, exceptions?: string,
   *   cwd?: string, env?: Record<string, string>, runtimeExecutable?: string, runtimeArgs?: string[], skipFiles?: string[] }} options
   */
  async function start(root, { file, args = [], breakpoints = {}, stopOnEntry = false, exceptions, cwd = '', env: extraEnv, runtimeExecutable = '', runtimeArgs, skipFiles }) {
    if (session) throw new Error('A program is already being debugged; stop it first');
    if (typeof file !== 'string' || !RUNNABLE.test(file)) throw new Error('Only JavaScript and TypeScript files can be debugged');
    validList(args, 'arguments', 50);
    const absolute = await project.resolve(root, file);
    const folder = cwd ? await project.resolve(root, cwd) : path.dirname(absolute);
    const runtime = await runtimeFor(root, runtimeExecutable);
    const node = runtime ?? findNode();
    if (!node) throw new Error('Node.js is needed on your PATH to debug');
    takeWanted(breakpoints, exceptions);
    /** @type {Record<string, string | undefined>} */
    const env = { ...process.env, ...node.env, ...validEnv(extraEnv) };
    delete env.NODE_OPTIONS;
    const child = spawn(node.command, ['--inspect-brk=127.0.0.1:0', ...validList(runtimeArgs, 'runtime arguments', 20), ...(TYPESCRIPT.test(file) ? ['--experimental-strip-types'] : []), absolute, ...args], { cwd: folder, env, stdio: ['ignore', 'pipe', 'pipe'] });
    /** @type {any} */
    const s = { root, child, socket: null, next: 1, pending: new Map(), scripts: new Map(), frames: [], breakpoints: new Map(), first: true, ready: false, stopOnEntry, skip: skipPatterns(skipFiles), edited: new Map(), done: () => {} };
    session = s;
    const ended = new Promise((ok) => { s.done = ok; });
    s.ended = ended;
    child.stdout.on('data', (d) => output('out', d));
    child.on('error', (err) => { output('err', `${err.message}\n`); finish(null, null); });
    child.on('exit', (code, signal) => finish(code, signal));

    // The address is on stderr, followed by the program's own messages.
    const url = await new Promise((resolve, reject) => {
      let buffered = '';
      const timer = setTimeout(() => reject(new Error('The debugger did not start')), 15000);
      child.stderr.on('data', (d) => {
        // At the end of the program Node waits for the debugger to let go before it exits.
        if (s.socket && /Waiting for the debugger to disconnect/.test(String(d))) {
          const text = String(d).replace(/^Waiting for the debugger to disconnect\.\.\.\r?\n?/m, '');
          if (text.trim()) output('err', text);
          s.letGo = true; // the program is ending by itself; do not stop it
          return s.socket.close();
        }
        if (s.socket) return output('err', d);
        buffered += d;
        const found = /Debugger listening on (ws:\/\/\S+)/.exec(buffered);
        if (!found) return;
        clearTimeout(timer);
        const rest = buffered.slice(buffered.indexOf('\n', found.index) + 1).replace(/^For help, see: \S+\r?\n?/m, '').replace(/^Debugger attached\.\r?\n?/m, '');
        if (rest.trim()) output('err', rest);
        resolve(found[1]);
      });
      child.once('exit', () => { clearTimeout(timer); reject(new Error('The program ended before the debugger started')); });
    }).catch((err) => { stop(); throw err; });

    try {
      await connectSession(s, url);
      onEvent('started', { file });
      await send('Runtime.runIfWaitingForDebugger');
    } catch (err) {
      stop();
      throw err;
    }
  }

  /**
   * Debugs a program that is already running with --inspect, on this computer. Stopping lets go of it; it is not ended.
   * @param {string} root
   * @param {{ port: number, breakpoints?: Record<string, any[]>, exceptions?: string, skipFiles?: string[] }} options
   */
  async function attach(root, { port, breakpoints = {}, exceptions, skipFiles }) {
    if (session) throw new Error('A program is already being debugged; stop it first');
    if (!PORTS(port)) throw new Error('Not a valid port');
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json()).catch(() => null);
    const target = Array.isArray(targets) ? targets.find((t) => typeof t?.webSocketDebuggerUrl === 'string') : null;
    if (!target) throw new Error(`No program is waiting for a debugger on port ${port}. Start it with node --inspect=${port}`);
    // Only the local computer is ever connected to, whatever address the program reports for itself.
    const url = `ws://127.0.0.1:${port}${new URL(target.webSocketDebuggerUrl).pathname}`;
    takeWanted(breakpoints, exceptions);
    /** @type {any} */
    const s = { root, child: null, socket: null, next: 1, pending: new Map(), scripts: new Map(), frames: [], breakpoints: new Map(), first: false, ready: false, stopOnEntry: false, skip: skipPatterns(skipFiles), edited: new Map(), done: () => {} };
    session = s;
    s.ended = new Promise((ok) => { s.done = ok; });
    try {
      await connectSession(s, url);
      onEvent('started', { file: `port ${port}`, attached: true });
      await send('Runtime.runIfWaitingForDebugger');
    } catch (err) {
      stop();
      throw err;
    }
  }

  /** Ends the program and resolves once it has gone. */
  function stop() {
    const s = session;
    if (!s) return Promise.resolve();
    if (!s.child) {
      // Attached: let go, and the program carries on.
      s.letGo = true;
      finish(null, null);
      return s.ended;
    }
    s.child.kill('SIGTERM');
    const timer = setTimeout(() => s.child.kill('SIGKILL'), 2000);
    return s.ended.then(() => clearTimeout(timer));
  }

  const frameOf = (id) => {
    const frame = session?.frames.find((f) => f.id === id);
    if (!frame) throw new Error('The program has moved on; look again');
    return frame;
  };

  // With sideEffectFree (hovering over code) the engine refuses anything that would change the program, so
  // pointing at a call does not run it.
  async function evaluate(frameId, expression, sideEffectFree = false) {
    frameOf(frameId);
    const result = await evaluateRaw(frameId, expression, sideEffectFree);
    return result.error ? result : show(result.result);
  }

  // The new value of a variable (in one of the scopes of a frame) or of a property of an object, from an expression.
  async function setValue({ frameId, scope, objectId, name, expression }) {
    if (typeof name !== 'string' || !name || name.length > 200) throw new Error('Not a valid name');
    const frame = frameOf(frameId);
    const evaluated = await evaluateRaw(frameId, expression);
    if (evaluated.error) return evaluated;
    const r = evaluated.result;
    const value = r.objectId ? { objectId: r.objectId } : r.unserializableValue ? { unserializableValue: r.unserializableValue } : r.type === 'undefined' ? {} : { value: r.value };
    if (Number.isInteger(scope)) {
      const target = frame.scopes[scope];
      if (!target || target.type === 'global') throw new Error('That scope cannot be changed');
      await send('Debugger.setVariableValue', { scopeNumber: scope, variableName: name, newValue: value, callFrameId: frameId });
      // The engine hands out a scope's variables as they were when it stopped, so what was changed is remembered
      // and shown in their place until the program moves on.
      const edits = session.edited.get(target.object.objectId) ?? new Map();
      edits.set(name, show(r));
      session.edited.set(target.object.objectId, edits);
    } else if (typeof objectId === 'string') {
      const done = await send('Runtime.callFunctionOn', { objectId, functionDeclaration: 'function (name, value) { this[name] = value; }', arguments: [{ value: name }, value], silent: true });
      if (done.exceptionDetails) return { error: clip((done.exceptionDetails.exception?.description ?? done.exceptionDetails.text ?? 'Error').split('\n')[0]) };
    } else throw new Error('Nothing to change');
    return show(r);
  }

  async function evaluateRaw(frameId, expression, sideEffectFree = false) {
    if (typeof expression !== 'string' || !expression.trim() || expression.length > 5000) throw new Error('Nothing to evaluate');
    const result = await send('Debugger.evaluateOnCallFrame', { callFrameId: frameId, expression, silent: true, generatePreview: false, ...(sideEffectFree ? { throwOnSideEffect: true } : {}) });
    if (result.exceptionDetails) {
      const e = result.exceptionDetails.exception;
      return { error: clip((e?.description ?? result.exceptionDetails.text ?? 'Error').split('\n')[0]) };
    }
    return result;
  }

  return {
    start,
    attach,
    stop,
    setValue,
    /** When it stops for an exception: never, only for those nothing catches, or for every one. */
    async exceptions(mode) {
      if (!EXCEPTIONS.has(mode)) throw new Error('Not a valid choice');
      exceptionMode = mode;
      if (session?.ready) await send('Debugger.setPauseOnExceptions', { state: mode });
      return null;
    },
    get exceptionMode() { return exceptionMode; },
    get running() { return !!session; },
    resume: () => send('Debugger.resume').then(() => null),
    pause: () => send('Debugger.pause').then(() => null),
    stepOver: () => send('Debugger.stepOver').then(() => null),
    stepInto: () => send('Debugger.stepInto').then(() => null),
    stepOut: () => send('Debugger.stepOut').then(() => null),
    /** The breakpoints in one file (lines, or a line with what it needs); the whole list for that file each time. */
    async breakpoints(rel, items) {
      if (typeof rel !== 'string' || !Array.isArray(items)) throw new Error('Not valid breakpoints');
      wantFor(rel, items);
      await syncBreakpoints(rel);
      return null;
    },
    /** The scopes of one frame of the call stack, innermost first, without the global one. */
    scopes(frameId) {
      return frameOf(frameId).scopes
        .filter((sc) => sc.type !== 'global' && sc.object?.objectId)
        .map((sc) => ({ type: sc.type, name: sc.name ?? '', id: sc.object.objectId, index: frameOf(frameId).scopes.indexOf(sc) }));
    },
    async properties(objectId) {
      if (typeof objectId !== 'string') throw new Error('Not a valid object');
      const result = await send('Runtime.getProperties', { objectId, ownProperties: true, generatePreview: false });
      const edits = session?.edited.get(objectId);
      return result.result
        .filter((p) => p.name !== '__proto__' && (p.value || p.get))
        .slice(0, MAX_PROPERTIES)
        .map((p) => ({ name: p.name, ...(edits?.get(p.name) ?? (p.value ? show(p.value) : { text: '(getter)', type: 'accessor', id: null })) }));
    },
    evaluate,
  };
}

module.exports = { createDebugger, findNode, show };
