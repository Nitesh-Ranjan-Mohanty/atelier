'use strict';
// A small MCP client. MCP (the Model Context Protocol) is JSON-RPC 2.0 between a client and a server that offers tools, resources and
// prompts. Nothing here involves a model: a person chooses a tool and its arguments and the server runs it. This covers the stable core:
// stdio and Streamable HTTP, initialize, tools, resources, prompts, ping and cancellation. It does not sign in with OAuth (an HTTP server
// is reached with the headers it is given), and it offers a server none of the client features (no sampling, roots or elicitation), so a
// server that wants a model to think for it is told, correctly, that there is none.
const { spawn } = require('node:child_process');

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const REQUEST_MS = 60_000;
const INIT_MS = 30_000;
const MAX_MESSAGE = 16 * 1024 * 1024;
const MAX_PAGES = 50;
const MAX_ITEMS = 5000;

class McpError extends Error {
  constructor(message, code = 'error', data) {
    super(message);
    this.code = code;
    if (data !== undefined) this.data = data;
  }
}

// What a server is started with: enough to run, not the whole environment, which may hold tokens meant for other things.
const SAFE_ENV = process.platform === 'win32'
  ? ['APPDATA', 'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA', 'PATH', 'PROCESSOR_ARCHITECTURE', 'SYSTEMDRIVE', 'SYSTEMROOT', 'TEMP', 'USERNAME', 'USERPROFILE', 'PROGRAMFILES']
  : ['HOME', 'LOGNAME', 'PATH', 'SHELL', 'TERM', 'USER', 'LANG', 'LC_ALL', 'TMPDIR'];
const safeEnv = () => Object.fromEntries(SAFE_ENV.flatMap((k) => (typeof process.env[k] === 'string' && !process.env[k].startsWith('()') ? [[k, process.env[k]]] : [])));

// ---- stdio: one JSON message a line, on the server's standard input and output ----
function stdioTransport(spec, { deliver, closed, log }) {
  const child = spawn(spec.command, spec.args ?? [], {
    cwd: spec.cwd || undefined, env: { ...safeEnv(), ...spec.env }, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true,
  });
  let buffer = '';
  let tail = '';
  let over = false;
  let exited = false;
  const gone = new Promise((ok) => child.once('close', ok));
  const stop = (error) => { if (!exited) { exited = true; closed(error); } };
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    buffer += chunk;
    for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
      const line = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      if (!line) continue;
      try { deliver(JSON.parse(line)); } catch { log(`Not a protocol message: ${line.slice(0, 200)}`); }
    }
    if (buffer.length > MAX_MESSAGE && !over) { over = true; stop(new McpError('The server sent a message larger than 16 MB', 'size')); kill('SIGKILL'); }
  });
  child.stderr.setEncoding('utf8').on('data', (text) => {
    tail = (tail + text).slice(-4000);
    for (const line of text.split('\n')) if (line.trim()) log(line.trim().slice(0, 500));
  });
  child.stdin.on('error', () => {}); // writing to a server that has stopped is reported when it exits
  child.on('error', (/** @type {NodeJS.ErrnoException} */ err) => stop(new McpError(err.code === 'ENOENT' ? `Could not start "${spec.command}": it was not found${process.platform === 'win32' ? '. Use the full path of the program; .cmd files such as npx are not started directly' : ' on PATH'}` : `Could not start "${spec.command}": ${err.message}`, 'start')));
  child.on('exit', (code, signal) => {
    const last = tail.trim().split('\n').filter(Boolean).at(-1);
    stop(new McpError(`The server stopped (${signal ?? `exit code ${code}`})${last ? `: ${last.slice(0, 200)}` : ''}`, 'exit'));
  });
  function kill(signal) {
    try {
      if (process.platform === 'win32') child.kill(signal);
      else process.kill(-child.pid, signal); // the whole group, so what npx started goes too
    } catch { /* already gone */ }
  }
  return {
    // Resolves once written. False: an answer, if there is one, arrives on its own.
    send: (message) => new Promise((ok, bad) => {
      if (exited || !child.stdin.writable) return bad(new McpError('The server is not running', 'closed'));
      return child.stdin.write(`${JSON.stringify(message)}\n`, (err) => (err ? bad(err) : ok(false)));
    }),
    killNow() { exited = true; kill('SIGTERM'); },
    async close() {
      exited = true;
      child.stdin.end();
      const wait = (ms) => Promise.race([gone, new Promise((r) => setTimeout(r, ms))]);
      await wait(1500);
      if (child.exitCode === null && child.signalCode === null) { kill('SIGTERM'); await wait(1500); }
      if (child.exitCode === null && child.signalCode === null) kill('SIGKILL');
      kill('SIGKILL'); // anything left in the group
    },
  };
}

// ---- Streamable HTTP: a POST for each message; the answer is JSON, or a stream of events ----
const OWN = new Set(['content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version', 'host', 'content-length']);

async function readEvents(body, deliver) {
  const decoder = new TextDecoder();
  let buffer = '';
  let data = [];
  let size = 0;
  const flush = () => {
    if (!data.length) return;
    const text = data.join('\n');
    data = [];
    try { deliver(JSON.parse(text)); } catch { /* an event that is not a message */ }
  };
  const lines = (text) => {
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      if (text[i] !== '\n') continue;
      const line = text.slice(start, i).replace(/\r$/, '');
      start = i + 1;
      if (line === '') flush();
      else if (!line.startsWith(':')) {
        const colon = line.indexOf(':');
        const field = colon < 0 ? line : line.slice(0, colon);
        if (field === 'data') data.push(colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, ''));
      }
    }
    return text.slice(start);
  };
  for await (const chunk of body) {
    size += chunk.length;
    if (size > MAX_MESSAGE * 4) throw new McpError('The server sent more than 64 MB in one answer', 'size');
    buffer = lines(buffer + decoder.decode(chunk, { stream: true }));
  }
  lines(`${buffer}${decoder.decode()}\n\n`);
}

function httpTransport(spec, { deliver, closed }) {
  const url = new URL(spec.url);
  let session = '';
  let version = '';
  let shut = false;
  const running = new Map(); // request id -> controller
  const headers = () => ({
    ...Object.fromEntries(Object.entries(spec.headers ?? {}).filter(([k]) => !OWN.has(k.toLowerCase()))),
    'content-type': 'application/json', accept: 'application/json, text/event-stream',
    ...(session ? { 'mcp-session-id': session } : {}), ...(version ? { 'mcp-protocol-version': version } : {}),
  });
  return {
    setProtocolVersion: (v) => { version = v; },
    async send(message) {
      if (shut) throw new McpError('The connection is closed', 'closed');
      const asks = message.method !== undefined && message.id !== undefined;
      const control = new AbortController();
      if (asks) running.set(message.id, control);
      try {
        const res = await fetch(url, { method: 'POST', headers: headers(), body: JSON.stringify(message), signal: control.signal, redirect: 'error' });
        const id = res.headers.get('mcp-session-id');
        if (id) session = id;
        if (res.status === 202) { await res.body?.cancel(); return false; }
        if (!res.ok) {
          const text = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
          if (res.status === 404 && session) { closed(new McpError('The server ended the session. Connect again', 'session')); shut = true; }
          throw new McpError(`The server answered ${res.status}${text ? `: ${text}` : ''}`, 'http');
        }
        if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) await readEvents(res.body, deliver);
        else deliver(await res.json());
        return asks;
      } catch (err) {
        if (err instanceof McpError) throw err;
        if (control.signal.aborted) throw new McpError('Cancelled', 'cancelled');
        throw new McpError(err.cause?.code === 'ECONNREFUSED' ? `Could not reach ${url.host}: connection refused` : `Could not reach ${url.host}: ${err.cause?.message ?? err.message}`, 'network');
      } finally {
        running.delete(message.id);
      }
    },
    abort: (id) => running.get(id)?.abort(),
    killNow() { shut = true; for (const c of running.values()) c.abort(); },
    async close() {
      shut = true;
      for (const c of running.values()) c.abort();
      // The server may keep a session for it; saying goodbye is polite and not required.
      if (session) await fetch(url, { method: 'DELETE', headers: headers(), signal: AbortSignal.timeout(2000), redirect: 'error' }).then((r) => r.body?.cancel(), () => {});
    },
  };
}

// ---- the session: requests and answers, whatever carries them ----
class Session {
  /**
   * @param {{ url?: string, headers?: Record<string, string>, command?: string, args?: string[], env?: Record<string, string>, cwd?: string }} spec
   * @param {{ clientInfo?: { name: string, version: string }, timeoutMs?: number, onNotification?: (method: string, params: any) => void, onLog?: (line: string) => void, onClosed?: (error: Error | null) => void }} [options]
   */
  constructor(spec, { clientInfo = { name: 'Atelier', version: '0' }, timeoutMs = REQUEST_MS, onNotification = () => {}, onLog = () => {}, onClosed = () => {} } = {}) {
    this.spec = spec;
    this.clientInfo = clientInfo;
    this.timeoutMs = timeoutMs;
    this.onNotification = onNotification;
    this.onLog = onLog;
    this.onClosed = onClosed;
    this.pending = new Map();
    this.next = 1;
    this.open = false;
    this.closing = false;
    /** @type {any} */
    this.info = null;
    /** @type {any} */
    this.transport = null;
  }

  async start() {
    const hooks = { deliver: (m) => this.receive(m), closed: (err) => this.closedBy(err), log: (line) => this.onLog(line) };
    this.transport = this.spec.url ? httpTransport(this.spec, hooks) : stdioTransport(this.spec, hooks);
    this.open = true;
    try {
      const result = await this.request('initialize', { protocolVersion: VERSIONS[0], capabilities: {}, clientInfo: this.clientInfo }, { timeoutMs: INIT_MS });
      if (!VERSIONS.includes(result?.protocolVersion)) throw new McpError(`The server speaks protocol ${result?.protocolVersion}, which this app does not`, 'version');
      this.transport.setProtocolVersion?.(result.protocolVersion);
      this.info = { server: result.serverInfo ?? {}, capabilities: result.capabilities ?? {}, instructions: typeof result.instructions === 'string' ? result.instructions : '', protocolVersion: result.protocolVersion };
      await this.notify('notifications/initialized');
    } catch (err) {
      await this.close();
      throw err;
    }
    return this.info;
  }

  receive(message) {
    if (Array.isArray(message)) { for (const m of message) this.receive(m); return; }
    if (!message || message.jsonrpc !== '2.0') return;
    const asked = message.id !== undefined && message.id !== null;
    if (asked && message.method === undefined && ('result' in message || 'error' in message)) {
      const waiting = this.pending.get(message.id);
      if (!waiting) return;
      if (message.error) waiting.reject(new McpError(String(message.error.message ?? 'The server reported an error'), message.error.code ?? 'error', message.error.data));
      else waiting.resolve(message.result);
    } else if (asked && message.method) {
      // The server asks us for something. We can answer a ping, and have no roots; anything else needs a feature we do not offer.
      const reply = (body) => this.transport.send({ jsonrpc: '2.0', id: message.id, ...body }).catch(() => {});
      if (message.method === 'ping') reply({ result: {} });
      else if (message.method === 'roots/list') reply({ result: { roots: [] } });
      else reply({ error: { code: -32601, message: `This client does not support ${message.method}` } });
    } else if (message.method) {
      try { this.onNotification(message.method, message.params ?? {}); } catch { /* a listener's problem */ }
    }
  }

  closedBy(error) {
    if (!this.open) return;
    this.open = false;
    for (const waiting of [...this.pending.values()]) waiting.reject(error ?? new McpError('The connection closed', 'closed'));
    this.pending.clear();
    // Closing it ourselves is not news; the server going away on its own is.
    this.onClosed(this.closing ? null : error);
  }

  /**
   * @param {string} method
   * @param {object} [params]
   * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
   * @returns {Promise<any>}
   */
  request(method, params, { timeoutMs = this.timeoutMs, signal } = {}) {
    if (!this.open) return Promise.reject(new McpError('The server is not connected', 'closed'));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const finish = (fn, value) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        this.pending.delete(id);
        fn(value);
      };
      const cancel = (reason) => {
        this.transport.abort?.(id);
        this.transport.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason } }).catch(() => {});
      };
      const timer = setTimeout(() => { cancel('timed out'); finish(reject, new McpError(`No answer to ${method} in ${timeoutMs < 1000 ? `${timeoutMs} ms` : `${Math.round(timeoutMs / 1000)} s`}`, 'timeout')); }, timeoutMs);
      const abort = () => { cancel('cancelled'); finish(reject, new McpError('Cancelled', 'cancelled')); };
      signal?.addEventListener('abort', abort, { once: true });
      this.pending.set(id, { resolve: (v) => finish(resolve, v), reject: (e) => finish(reject, e) });
      this.transport.send({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }).then((complete) => {
        if (complete && this.pending.has(id)) finish(reject, new McpError('The server ended the stream without answering', 'stream'));
      }, (err) => { if (this.pending.has(id)) finish(reject, err); });
    });
  }

  notify(method, params) {
    return this.transport.send({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }).then(() => undefined);
  }

  // Every page of a list, up to a limit.
  async list(method, key, params = {}) {
    const out = [];
    let cursor;
    for (let page = 0; page < MAX_PAGES && out.length < MAX_ITEMS; page++) {
      const result = await this.request(method, cursor ? { ...params, cursor } : params);
      out.push(...(Array.isArray(result?.[key]) ? result[key] : []));
      cursor = result?.nextCursor;
      if (!cursor) break;
    }
    return out.slice(0, MAX_ITEMS);
  }

  killNow() {
    this.closing = true;
    this.transport?.killNow?.();
  }

  async close() {
    this.closing = true;
    this.closedBy(new McpError('The connection was closed', 'closed'));
    await this.transport?.close().catch(() => {});
  }
}

module.exports = { Session, McpError, VERSIONS, safeEnv, readEvents };
