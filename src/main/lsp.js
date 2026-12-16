'use strict';
// Language servers, spoken to over stdio. Only started for trusted folders.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL, fileURLToPath } = require('node:url');

const REQUESTS = new Set(['textDocument/completion', 'textDocument/hover', 'textDocument/definition']);

function findGopls() {
  const dirs = [...(process.env.PATH ?? '').split(path.delimiter), path.join(os.homedir(), 'go', 'bin')];
  return dirs.map((d) => path.join(d, process.platform === 'win32' ? 'gopls.exe' : 'gopls')).find((p) => fs.existsSync(p));
}

// In a packaged app the server's files are unpacked beside the archive.
const unpacked = (file) => file.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);

const SERVERS = {
  typescript: {
    match: /\.(m?js|cjs|jsx|ts|tsx)$/,
    start: () => ({
      command: process.execPath,
      args: [unpacked(path.join(path.dirname(require.resolve('typescript-language-server/package.json')), 'lib', 'cli.mjs')), '--stdio'],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      options: { tsserver: { path: unpacked(path.join(path.dirname(require.resolve('typescript/package.json')), 'lib')) } },
    }),
  },
  go: {
    match: /\.go$/,
    start: () => {
      const command = findGopls();
      return command && { command, args: [], env: process.env };
    },
  },
};

const languageId = (rel) => ({ js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascriptreact', ts: 'typescript', tsx: 'typescriptreact', go: 'go' })[rel.split('.').pop()];

// Messages are JSON with a Content-Length header.
function frames(onMessage) {
  let buffer = Buffer.alloc(0);
  return (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) return;
      const length = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, end).toString())?.[1]);
      if (!Number.isFinite(length)) { buffer = buffer.subarray(end + 4); continue; }
      if (buffer.length < end + 4 + length) return;
      const body = buffer.subarray(end + 4, end + 4 + length).toString();
      buffer = buffer.subarray(end + 4 + length);
      try {
        onMessage(JSON.parse(body));
      } catch {
        // A malformed message is dropped.
      }
    }
  };
}

function createClient(root, spec, onDiagnostics, log) {
  const child = spawn(spec.command, spec.args, { cwd: root, env: spec.env, stdio: ['pipe', 'pipe', 'ignore'] });
  const pending = new Map();
  let nextId = 1;
  let dead = false;

  const send = (message) => {
    if (dead) return;
    const body = JSON.stringify({ jsonrpc: '2.0', ...message });
    child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  };
  const request = (method, params) => new Promise((ok) => {
    if (dead) return ok(null);
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); ok(null); }, 20000);
    pending.set(id, (result) => { clearTimeout(timer); ok(result); });
    send({ id, method, params });
  });
  const stop = (reason) => {
    if (dead) return;
    dead = true;
    for (const done of pending.values()) done(null);
    pending.clear();
    if (reason) log('warn', `language server stopped: ${reason}`);
  };

  child.on('error', (err) => stop(err.message));
  child.on('exit', (code) => stop(`exit ${code}`));
  child.stdin.on('error', () => {});
  child.stdout.on('data', frames((msg) => {
    if (msg.id !== undefined && msg.method) {
      // The server asks us something; answer with nothing configured.
      send({ id: msg.id, result: msg.method === 'workspace/configuration' ? msg.params.items.map(() => null) : null });
    } else if (msg.id !== undefined) {
      pending.get(msg.id)?.(msg.result ?? null);
      pending.delete(msg.id);
    } else if (msg.method === 'textDocument/publishDiagnostics') {
      onDiagnostics(msg.params);
    }
  }));

  const rootUri = pathToFileURL(root).href;
  const ready = request('initialize', {
    processId: process.pid,
    rootUri,
    workspaceFolders: [{ uri: rootUri, name: path.basename(root) }],
    initializationOptions: spec.options,
    capabilities: {
      textDocument: {
        publishDiagnostics: {},
        completion: { completionItem: { snippetSupport: false } },
        hover: { contentFormat: ['plaintext'] },
        definition: {},
      },
      workspace: { configuration: true, workspaceFolders: true },
    },
  }).then(() => send({ method: 'initialized', params: {} }));

  return {
    notify: (method, params) => ready.then(() => send({ method, params })),
    request: (method, params) => ready.then(() => request(method, params)),
    dispose: () => { stop(); child.kill(); },
    get dead() { return dead; },
  };
}

function createLanguageServers({ onDiagnostics, log }) {
  let root = null;
  const clients = new Map();
  const versions = new Map();

  const relative = (uri) => {
    const rel = path.relative(root, fileURLToPath(uri));
    return rel.startsWith('..') || path.isAbsolute(rel) ? null : rel.split(path.sep).join('/');
  };
  const uri = (rel) => pathToFileURL(path.join(root, rel)).href;

  function clientFor(rel) {
    const entry = Object.entries(SERVERS).find(([, s]) => s.match.test(rel));
    if (!root || !entry) return null;
    const [name, server] = entry;
    if (!clients.has(name)) {
      const spec = server.start();
      clients.set(name, spec ? createClient(root, spec, (p) => {
        const file = relative(p.uri);
        if (file) onDiagnostics(file, p.diagnostics);
      }, log) : null);
    }
    return clients.get(name);
  }

  function dispose() {
    for (const client of clients.values()) client?.dispose();
    clients.clear();
    versions.clear();
  }

  return {
    setRoot(next) { dispose(); root = next; },
    dispose,
    open(rel, text) {
      const client = clientFor(rel);
      if (!client) return false;
      versions.set(rel, 1);
      client.notify('textDocument/didOpen', { textDocument: { uri: uri(rel), languageId: languageId(rel), version: 1, text } });
      return true;
    },
    change(rel, text) {
      if (!versions.has(rel)) return;
      const version = versions.get(rel) + 1;
      versions.set(rel, version);
      clientFor(rel)?.notify('textDocument/didChange', { textDocument: { uri: uri(rel), version }, contentChanges: [{ text }] });
    },
    close(rel) {
      if (versions.delete(rel)) clientFor(rel)?.notify('textDocument/didClose', { textDocument: { uri: uri(rel) } });
    },
    async request(rel, method, position) {
      if (!REQUESTS.has(method) || !versions.has(rel)) return null;
      const result = await clientFor(rel).request(method, { textDocument: { uri: uri(rel) }, position });
      if (method !== 'textDocument/definition') return result;
      const first = [result].flat()[0];
      if (!first) return null;
      const target = first.targetUri ?? first.uri;
      const range = first.targetSelectionRange ?? first.range;
      const file = target.startsWith('file:') ? relative(target) : null;
      return file ? { path: file, range } : { outside: true };
    },
  };
}

module.exports = { createLanguageServers, frames };
