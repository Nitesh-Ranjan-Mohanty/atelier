'use strict';
// Language servers, spoken to over stdio. Only started for trusted folders.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL, fileURLToPath } = require('node:url');
const project = require('./project');
const { fromWorkspaceEdit, matchesAt } = require('./textedit');

// What the page may ask a server. Everything else is refused.
const AT_POSITION = new Set(['textDocument/completion', 'textDocument/hover', 'textDocument/definition', 'textDocument/references',
  'textDocument/prepareRename', 'textDocument/rename', 'textDocument/signatureHelp', 'textDocument/implementation',
  'textDocument/typeDefinition', 'textDocument/declaration', 'callHierarchy/incoming', 'callHierarchy/outgoing',
  'textDocument/documentHighlight', 'textDocument/selectionRange', 'textDocument/linkedEditingRange']);
const REQUESTS = new Set([...AT_POSITION, 'textDocument/formatting', 'textDocument/rangeFormatting', 'textDocument/documentSymbol',
  'textDocument/codeAction', 'workspace/symbol', 'textDocument/inlayHint', 'textDocument/foldingRange', 'textDocument/codeLens',
  'textDocument/semanticTokens/full', 'workspace/executeCommand']);

// The kinds of action the page may ask for on their own (organize imports, fix all).
const ONLY = /^(?:quickfix|refactor(?:\.[a-z]+)*|source(?:\.[A-Za-z]+)*)$/;
const MAX_TOKENS = 30000;

const KINDS = ['', 'File', 'Module', 'Namespace', 'Package', 'Class', 'Method', 'Property', 'Field', 'Constructor', 'Enum', 'Interface',
  'Function', 'Variable', 'Constant', 'String', 'Number', 'Boolean', 'Array', 'Object', 'Key', 'Null', 'EnumMember', 'Struct', 'Event',
  'Operator', 'TypeParameter'];
const MAX_PLACES = 1000;
const MAX_SYMBOLS = 2000;

const isPosition = (p) => p && Number.isInteger(p.line) && Number.isInteger(p.character) && p.line >= 0 && p.character >= 0;
const isRange = (r) => r && isPosition(r.start) && isPosition(r.end);
const byPlace = (a, b) => a.start.line - b.start.line || a.start.character - b.start.character;

// Servers are found on the computer; none is bundled except the TypeScript one. Project folders come
// first, so a pinned version wins; the folder is trusted before any server starts.
function findExecutable(names, root) {
  const dirs = [
    ...(root ? [path.join(root, 'node_modules', '.bin'), path.join(root, '.venv', 'bin'), path.join(root, 'venv', 'bin')] : []),
    ...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean),
    path.join(os.homedir(), 'go', 'bin'), path.join(os.homedir(), '.cargo', 'bin'), path.join(os.homedir(), '.local', 'bin'),
    path.join(os.homedir(), '.npm-global', 'bin'),
  ];
  for (const name of names) {
    for (const dir of dirs) {
      const file = path.join(dir, process.platform === 'win32' ? `${name}.exe` : name);
      try {
        if (fs.statSync(file).isFile()) return file;
      } catch {
        // not in this folder
      }
    }
  }
  return null;
}
const findGopls = () => findExecutable(['gopls']);

// In a packaged app the server's files are unpacked beside the archive.
const unpacked = (file) => file.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);

/**
 * Servers that are used when installed. extensions: the files they take; id: the language name the server
 * is told; commands: what to look for, in order, with the arguments each takes; install: what to tell the
 * person when none is found.
 */
const KNOWN = [
  { name: 'python', ext: ['py', 'pyi'], id: 'python', commands: [['pyright-langserver', '--stdio'], ['basedpyright-langserver', '--stdio'], ['pylsp'], ['jedi-language-server'], ['ruff', 'server']], install: 'npm install -g pyright   or   pip install python-lsp-server' },
  { name: 'rust', ext: ['rs'], id: 'rust', commands: [['rust-analyzer']], install: 'rustup component add rust-analyzer' },
  { name: 'clangd', ext: ['c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hh'], id: { c: 'c', h: 'c' }, fallback: 'cpp', commands: [['clangd']], install: 'install clangd (apt install clangd, brew install llvm)' },
  { name: 'css', ext: ['css', 'scss', 'less'], id: { css: 'css', scss: 'scss', less: 'less' }, commands: [['vscode-css-language-server', '--stdio']], install: 'npm install -g vscode-langservers-extracted' },
  { name: 'html', ext: ['html', 'htm'], id: 'html', commands: [['vscode-html-language-server', '--stdio']], install: 'npm install -g vscode-langservers-extracted' },
  { name: 'json', ext: ['json', 'jsonc'], id: { json: 'json', jsonc: 'jsonc' }, commands: [['vscode-json-language-server', '--stdio']], install: 'npm install -g vscode-langservers-extracted' },
  { name: 'yaml', ext: ['yaml', 'yml'], id: 'yaml', commands: [['yaml-language-server', '--stdio']], install: 'npm install -g yaml-language-server' },
  { name: 'shell', ext: ['sh', 'bash', 'zsh'], id: 'shellscript', commands: [['bash-language-server', 'start']], install: 'npm install -g bash-language-server' },
  { name: 'docker', ext: ['dockerfile'], id: 'dockerfile', commands: [['docker-langserver', '--stdio']], install: 'npm install -g dockerfile-language-server-nodejs' },
  { name: 'java', ext: ['java'], id: 'java', commands: [['jdtls']], install: 'install the Eclipse JDT language server (jdtls)' },
  { name: 'csharp', ext: ['cs'], id: 'csharp', commands: [['csharp-ls'], ['OmniSharp', '-lsp']], install: 'dotnet tool install -g csharp-ls' },
  { name: 'php', ext: ['php'], id: 'php', commands: [['intelephense', '--stdio']], install: 'npm install -g intelephense' },
  { name: 'ruby', ext: ['rb'], id: 'ruby', commands: [['ruby-lsp'], ['solargraph', 'stdio']], install: 'gem install ruby-lsp' },
  { name: 'lua', ext: ['lua'], id: 'lua', commands: [['lua-language-server']], install: 'install lua-language-server' },
  { name: 'kotlin', ext: ['kt', 'kts'], id: 'kotlin', commands: [['kotlin-language-server']], install: 'install kotlin-language-server' },
  { name: 'terraform', ext: ['tf', 'tfvars'], id: 'terraform', commands: [['terraform-ls', 'serve']], install: 'install terraform-ls' },
  { name: 'toml', ext: ['toml'], id: 'toml', commands: [['taplo', 'lsp', 'stdio']], install: 'cargo install taplo-cli --features lsp' },
  { name: 'markdown', ext: ['md', 'markdown'], id: 'markdown', commands: [['marksman', 'server']], install: 'install marksman' },
];
const extOf = (rel) => (/(?:^|\/)dockerfile(?:\.[^/]*)?$/i.test(rel) ? 'dockerfile' : rel.slice(rel.lastIndexOf('.') + 1).toLowerCase());

// "py+pyi=pylsp --stdio" -> { ext: ['py', 'pyi'], command: 'pylsp', args: ['--stdio'] }; anything else is skipped.
function parseCommands(list) {
  const out = [];
  for (const entry of Array.isArray(list) ? list : []) {
    const m = /^\s*([\w+.-]+)\s*=\s*(\S.*)$/.exec(String(entry));
    if (!m) continue;
    const words = [...m[2].matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((w) => w[1] ?? w[2] ?? w[3]);
    out.push({ ext: m[1].toLowerCase().split('+').map((e) => e.replace(/^\./, '')).filter(Boolean), command: words[0], args: words.slice(1) });
  }
  return out;
}

function knownServers(getRoot, getCommands) {
  const servers = {};
  for (const k of KNOWN) {
    servers[k.name] = {
      match: new RegExp(`(?:^|/)(?:${k.ext.includes('dockerfile') ? 'dockerfile(?:\\.[^/]*)?|' : ''}[^/]*\\.(?:${k.ext.filter((e) => e !== 'dockerfile').join('|')}))$`, 'i'),
      id: (rel) => (typeof k.id === 'string' ? k.id : k.id[extOf(rel)] ?? k.fallback),
      install: k.install,
      available: () => !!k.commands.some(([c]) => findExecutable([c], getRoot())),
      start: () => {
        for (const [command, ...args] of k.commands) {
          const found = findExecutable([command], getRoot());
          if (found) return { command: found, args, env: process.env };
        }
        return null;
      },
    };
  }
  // What the person added comes first, so it can replace one of the above.
  const extra = parseCommands(getCommands());
  extra.forEach((c, i) => {
    servers[`custom${i}`] = {
      match: new RegExp(`\\.(?:${c.ext.join('|')})$`, 'i'),
      id: (rel) => extOf(rel),
      install: `Check the command in settings: ${c.command}`,
      available: () => !!(path.isAbsolute(c.command) ? fs.existsSync(c.command) : findExecutable([c.command], getRoot())),
      start: () => {
        const command = path.isAbsolute(c.command) ? c.command : findExecutable([c.command], getRoot());
        return command && { command, args: c.args, env: process.env };
      },
    };
  });
  return extra.length ? { ...Object.fromEntries(Object.entries(servers).filter(([name]) => name.startsWith('custom'))), ...servers } : servers;
}

const SERVERS = {
  typescript: {
    match: /\.(m?js|cjs|jsx|ts|tsx|mts|cts)$/,
    id: (rel) => ({ js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascriptreact', ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'typescriptreact' })[extOf(rel)],
    available: () => true,
    start: (settings = {}) => ({
      command: process.execPath,
      args: [unpacked(path.join(path.dirname(require.resolve('typescript-language-server/package.json')), 'lib', 'cli.mjs')), '--stdio'],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      // Notes above functions (how many places use them) cost the server work, so they are asked for only when wanted.
      settings: settings['editor.codeLens'] ? Object.fromEntries(['typescript', 'javascript'].map((k) => [k, { referencesCodeLens: { enabled: true, showOnAllFunctions: false }, implementationsCodeLens: { enabled: true } }])) : {},
      options: {
        tsserver: { path: unpacked(path.join(path.dirname(require.resolve('typescript/package.json')), 'lib')) },
        ...(settings['editor.inlayHints'] ? { preferences: {
          includeInlayParameterNameHints: 'literals', includeInlayParameterNameHintsWhenArgumentMatchesName: false,
          includeInlayFunctionParameterTypeHints: true, includeInlayVariableTypeHints: true, includeInlayVariableTypeHintsWhenTypeMatchesName: false,
          includeInlayPropertyDeclarationTypeHints: true, includeInlayFunctionLikeReturnTypeHints: true, includeInlayEnumMemberValueHints: true,
        } } : {}),
      },
    }),
  },
  go: {
    match: /\.go$/,
    id: () => 'go',
    install: 'go install golang.org/x/tools/gopls@latest',
    available: () => !!findGopls(),
    start: (settings = {}) => {
      const command = findGopls();
      return command && { command, args: [], env: process.env, settings: settings['editor.inlayHints'] ? { gopls: { hints: {
        assignVariableTypes: true, compositeLiteralFields: true, compositeLiteralTypes: true, constantValues: true,
        functionTypeParameters: true, parameterNames: true, rangeVariableTypes: true } } } : {} };
    },
  },
};

const languageId = (rel, servers = SERVERS) => {
  const server = Object.values(servers).find((s) => s.match.test(rel));
  return server?.id?.(rel) ?? extOf(rel);
};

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
  let caps = null; // what the server said it can do
  let capture = null; // edits a server sends while a command runs, for the page to apply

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
      // The server asks us something; answer with nothing configured. Edits it sends while a command runs are kept for the page.
      if (msg.method === 'workspace/applyEdit') {
        if (capture && msg.params?.edit) capture.push(msg.params.edit);
        send({ id: msg.id, result: { applied: !!capture } });
      } else send({ id: msg.id, result: msg.method === 'workspace/configuration' ? msg.params.items.map((item) => spec.settings?.[item.section] ?? null) : null });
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
        implementation: {},
        typeDefinition: {},
        declaration: {},
        callHierarchy: {},
        inlayHint: {},
        documentHighlight: {},
        selectionRange: {},
        foldingRange: { lineFoldingOnly: true },
        codeLens: {},
        linkedEditingRange: {},
        semanticTokens: { requests: { full: true }, tokenTypes: TOKEN_TYPES, tokenModifiers: TOKEN_MODIFIERS, formats: ['relative'] },
        references: {},
        rename: { prepareSupport: true },
        formatting: {},
        rangeFormatting: {},
        signatureHelp: { signatureInformation: { documentationFormat: ['plaintext'], parameterInformation: { labelOffsetSupport: true } } },
        documentSymbol: { hierarchicalDocumentSymbolSupport: true },
        codeAction: {
          codeActionLiteralSupport: { codeActionKind: { valueSet: ['quickfix', 'refactor', 'refactor.extract', 'refactor.inline', 'refactor.rewrite', 'source', 'source.organizeImports'] } },
          isPreferredSupport: true,
          dataSupport: true,
          resolveSupport: { properties: ['edit'] },
        },
      },
      workspace: { configuration: true, workspaceFolders: true, symbol: {}, workspaceEdit: { documentChanges: true }, applyEdit: true, executeCommand: {}, fileOperations: { willRename: true } },
    },
  }).then((init) => {
    caps = init?.capabilities ?? null;
    send({ method: 'initialized', params: {} });
    if (spec.settings && Object.keys(spec.settings).length) send({ method: 'workspace/didChangeConfiguration', params: { settings: spec.settings } });
  });

  return {
    notify: (method, params) => ready.then(() => send({ method, params })),
    capabilities: () => caps,
    whenReady: () => ready,
    // Runs a command the server offered, and returns the edits it asked to be applied while it ran.
    execute: async (command, args) => {
      await ready;
      capture = [];
      try {
        const result = await request('workspace/executeCommand', { command, arguments: args });
        return { result, edits: capture };
      } finally {
        capture = null;
      }
    },
    request: (method, params) => ready.then(() => request(method, params)),
    dispose: () => { stop(); child.kill(); },
    get dead() { return dead; },
  };
}

// Hints shown inside the code: what a server says, with only the parts the page needs.
function hintsFrom(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 2000).flatMap((h) => {
    if (!isPosition(h?.position)) return [];
    const label = typeof h.label === 'string' ? h.label : Array.isArray(h.label) ? h.label.map((part) => part?.value ?? '').join('') : '';
    if (!label) return [];
    return [{ position: h.position, label: label.slice(0, 120), kind: h.kind === 1 ? 'type' : h.kind === 2 ? 'parameter' : '', left: !!h.paddingLeft, right: !!h.paddingRight }];
  });
}

const textOf = (doc) => (typeof doc === 'string' ? doc : doc?.value ?? '');

// The signature being typed, with the part of its text that is the current parameter.
function signatureOf(help) {
  const sig = help?.signatures?.[help.activeSignature ?? 0] ?? help?.signatures?.[0];
  if (!sig) return null;
  const param = sig.parameters?.[sig.activeParameter ?? help.activeParameter ?? 0];
  let active = null;
  if (Array.isArray(param?.label)) active = param.label;
  else if (typeof param?.label === 'string' && sig.label.includes(param.label)) active = [sig.label.indexOf(param.label), sig.label.indexOf(param.label) + param.label.length];
  return { label: sig.label, active, documentation: textOf(param?.documentation) || textOf(sig.documentation) };
}

function formatOptions(o) {
  const size = Number(o?.tabSize);
  return { tabSize: Number.isInteger(size) && size >= 1 && size <= 16 ? size : 4, insertSpaces: o?.insertSpaces !== false };
}

function paramsFor(method, a, textDocument) {
  switch (method) {
    case 'textDocument/references': return { textDocument, position: a.position, context: { includeDeclaration: a.includeDeclaration !== false } };
    case 'textDocument/rename': return { textDocument, position: a.position, newName: a.newName };
    case 'textDocument/formatting': return { textDocument, options: formatOptions(a.options) };
    case 'textDocument/rangeFormatting': return { textDocument, range: a.range, options: formatOptions(a.options) };
    case 'textDocument/documentSymbol': return { textDocument };
    case 'textDocument/codeAction': return { textDocument, range: a.range, context: { diagnostics: a.diagnostics, triggerKind: 1, ...(a.only ? { only: a.only } : {}) } };
    case 'textDocument/selectionRange': return { textDocument, positions: [a.position] };
    case 'textDocument/foldingRange':
    case 'textDocument/codeLens':
    case 'textDocument/semanticTokens/full': return { textDocument };
    case 'workspace/symbol': return { query: a.query };
    case 'textDocument/inlayHint': return { textDocument, range: a.range };
    default: return { textDocument, position: a.position };
  }
}

// Rejects what a page could send that a server should never see.
function checkArgs(method, a) {
  if (!a || typeof a !== 'object') throw new Error('Not a valid request');
  if (AT_POSITION.has(method) && !isPosition(a.position)) throw new Error('Not a valid position');
  if ((method === 'textDocument/rangeFormatting' || method === 'textDocument/codeAction' || method === 'textDocument/inlayHint') && !isRange(a.range)) throw new Error('Not a valid range');
  if (method === 'textDocument/rename' && (typeof a.newName !== 'string' || !a.newName.trim() || a.newName.length > 200 || /[\r\n]/.test(a.newName))) throw new Error('Not a valid name');
  if (method === 'workspace/symbol' && (typeof a.query !== 'string' || a.query.length > 200)) throw new Error('Not a valid query');
  if (method === 'textDocument/codeAction') {
    a.diagnostics = Array.isArray(a.diagnostics) ? a.diagnostics.filter((d) => d && isRange(d.range) && typeof d.message === 'string').slice(0, 50) : [];
    a.only = Array.isArray(a.only) ? a.only.filter((k) => typeof k === 'string' && ONLY.test(k)).slice(0, 5) : undefined;
    if (a.only && !a.only.length) a.only = undefined;
  }
  if (method === 'workspace/executeCommand' && (typeof a.command !== 'string' || a.command.length > 200)) throw new Error('Not a valid command');
}

// The words a client says it understands for coloured names (the server answers with its own list).
const TOKEN_TYPES = ['namespace', 'type', 'class', 'enum', 'interface', 'struct', 'typeParameter', 'parameter', 'variable', 'property', 'enumMember', 'event', 'function', 'method', 'macro', 'keyword', 'modifier', 'comment', 'string', 'number', 'regexp', 'operator', 'decorator'];
const TOKEN_MODIFIERS = ['declaration', 'definition', 'readonly', 'static', 'deprecated', 'abstract', 'async', 'modification', 'documentation', 'defaultLibrary'];

/**
 * Coloured names as a server sends them (five numbers each, every position relative to the one before) as
 * [line, start, length, type, modifiers], with the type as an index into the server's list.
 * @param {number[]} data @returns {number[][]}
 */
function decodeTokens(data) {
  const out = [];
  if (!Array.isArray(data)) return out;
  let line = 0;
  let start = 0;
  for (let i = 0; i + 4 < data.length && out.length < MAX_TOKENS; i += 5) {
    const [dl, ds, length, type, mods] = [data[i], data[i + 1], data[i + 2], data[i + 3], data[i + 4]];
    if (![dl, ds, length, type, mods].every(Number.isInteger) || dl < 0 || ds < 0 || length <= 0) break;
    line += dl;
    start = dl ? ds : start + ds;
    out.push([line, start, length, type, mods]);
  }
  return out;
}

/** The ranges around a position, smallest first, from a server's nested answer. */
function chainOf(selection) {
  const out = [];
  for (let s = selection; s && out.length < 40; s = s.parent) if (isRange(s.range)) out.push(s.range);
  return out;
}

/** Several workspace edits as one: files merged by path. */
function mergeEdits(list) {
  const byPath = new Map();
  let outside = false;
  let unsupported = false;
  for (const edit of list) {
    outside ||= !!edit.outside;
    unsupported ||= !!edit.unsupported;
    for (const f of edit.files ?? []) byPath.set(f.path, [...(byPath.get(f.path) ?? []), ...f.edits]);
  }
  return { files: [...byPath].map(([path, edits]) => ({ path, edits })), outside, unsupported };
}

/** @param {{ onDiagnostics: any, log: any, servers?: any, settings?: () => any }} options */
function createLanguageServers({ onDiagnostics, log, servers, settings = () => ({}) }) {
  let root = null;
  // What is used for a file: the person's own commands first, the built-in servers, then the well-known ones.
  const table = () => {
    if (servers) return servers;
    const known = knownServers(() => root, () => settings()['languageServers.commands']);
    const own = Object.entries(known).filter(([name]) => name.startsWith('custom'));
    return { ...Object.fromEntries(own), ...SERVERS, ...Object.fromEntries(Object.entries(known).filter(([name]) => !name.startsWith('custom'))) };
  };
  const clients = new Map();
  const versions = new Map();
  const texts = new Map(); // what each open file says now, for previews
  const offered = new Set(); // commands servers put in quick fixes: the only ones the page may run

  const relative = (uri) => {
    let rel;
    try {
      rel = path.relative(root, fileURLToPath(uri));
    } catch {
      return null; // not an address of a local file
    }
    return rel.startsWith('..') || path.isAbsolute(rel) ? null : rel.split(path.sep).join('/');
  };
  const uri = (rel) => pathToFileURL(path.join(root, rel)).href;

  function clientFor(rel) {
    const entry = Object.entries(table()).find(([, s]) => s.match.test(rel));
    if (!root || !entry) return null;
    const [name, server] = entry;
    if (!clients.has(name)) {
      const spec = server.start(settings());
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
    texts.clear();
  }

  // Where places are, as matches for the search view, with a preview of each line.
  async function placesFrom(found) {
    const byFile = new Map();
    let outside = 0;
    let count = 0;
    for (const place of [found].flat().filter(Boolean)) {
      const target = place.targetUri ?? place.uri;
      const range = place.targetSelectionRange ?? place.range;
      const rel = typeof target === 'string' && target.startsWith('file:') ? relative(target) : null;
      if (!rel || !isRange(range)) {
        outside++;
        continue;
      }
      if (count >= MAX_PLACES) break;
      count++;
      byFile.set(rel, [...(byFile.get(rel) ?? []), range]);
    }
    const files = [];
    for (const [path, ranges] of [...byFile].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const text = texts.get(path) ?? (await project.read(root, path).then((f) => f.text, () => ''));
      files.push({ path, matches: matchesAt(text, ranges.sort(byPlace)) });
    }
    return { files, count, outside };
  }

  // With a depth, each symbol says how deeply it is nested, for showing them as a tree.
  function symbolsFrom(list, container = '', out = [], depth = null) {
    for (const s of list ?? []) {
      if (out.length >= MAX_SYMBOLS) break;
      if (s.location) {
        const rel = typeof s.location.uri === 'string' && s.location.uri.startsWith('file:') ? relative(s.location.uri) : null;
        if (rel) out.push({ name: s.name, kind: KINDS[s.kind] ?? '', container: s.containerName ?? '', path: rel, line: (s.location.range?.start.line ?? 0) + 1, col: s.location.range?.start.character ?? 0 });
        continue;
      }
      const at = s.selectionRange?.start ?? s.range?.start ?? { line: 0, character: 0 };
      out.push({ name: s.name, kind: KINDS[s.kind] ?? '', container, line: at.line + 1, col: at.character, ...(depth === null ? {} : { depth, endLine: (s.range?.end?.line ?? at.line) + 1 }) });
      symbolsFrom(s.children, s.name, out, depth === null ? null : depth + 1);
    }
    return out;
  }

  // Quick fixes that are plain edits inside the folder. Anything that needs the server to run a
  // command, or touches other files and folders, is left out.
  async function actionsFrom(client, list) {
    const command = (c) => {
      if (!c || typeof c.command !== 'string') return null;
      offered.add(c.command);
      return { command: c.command, arguments: Array.isArray(c.arguments) ? c.arguments.slice(0, 10) : [] };
    };
    const found = await Promise.all((list ?? []).slice(0, 20).map(async (item) => {
      if (!item || item.disabled) return null;
      // The older form of an action is a bare command.
      if (typeof item.command === 'string') return { title: item.title, kind: '', preferred: false, files: [], command: command(item) };
      const action = item.edit || item.data === undefined ? item : (await client.request('codeAction/resolve', item)) ?? item;
      if (!action.edit) return action.command ? { title: action.title, kind: action.kind ?? '', preferred: !!action.isPreferred, files: [], command: command(action.command) } : null;
      const edit = fromWorkspaceEdit(action.edit, relative);
      if (!edit.files.length || edit.outside || edit.unsupported) return null;
      return { title: action.title, kind: action.kind ?? '', preferred: !!action.isPreferred, files: edit.files, ...(action.command ? { command: command(action.command) } : {}) };
    }));
    return found.filter(Boolean);
  }

  // The lines above which a server wants a note (how many references, say), with the words and what clicking means.
  async function lensesFrom(client, list) {
    const found = await Promise.all((Array.isArray(list) ? list : []).slice(0, 150).map(async (item) => {
      if (!isRange(item?.range)) return null;
      const lens = item.command ? item : (await client.request('codeLens/resolve', item)) ?? item;
      const title = typeof lens.command?.title === 'string' ? lens.command.title.slice(0, 80) : '';
      if (!title) return null;
      const name = lens.command?.command ?? '';
      const kind = /references?\b/i.test(title) || /showReferences/i.test(name) ? 'references' : /implementations?\b/i.test(title) ? 'implementations' : 'other';
      return { range: lens.range, title, kind };
    }));
    return found.filter(Boolean);
  }

  // Who calls this, or what it calls, as places for the search view.
  async function callsFrom(client, rel, method, args) {
    const items = await client.request('textDocument/prepareCallHierarchy', { textDocument: { uri: uri(rel) }, position: args.position });
    const item = Array.isArray(items) ? items[0] : null;
    if (!item) return null;
    const incoming = method === 'callHierarchy/incoming';
    const calls = await client.request(incoming ? 'callHierarchy/incomingCalls' : 'callHierarchy/outgoingCalls', { item });
    if (!Array.isArray(calls)) return null;
    const places = calls.flatMap((c) => (incoming
      ? (c.fromRanges?.length ? c.fromRanges : [c.from?.selectionRange]).map((range) => ({ uri: c.from?.uri, range }))
      : [{ uri: c.to?.uri, range: c.to?.selectionRange }]));
    return placesFrom(places);
  }

  return {
    setRoot(next) { dispose(); root = next; },
    /** Whether a server exists for this file, and what to install when it is missing. */
    status(rel) {
      const found = Object.values(table()).find((s) => s.match.test(String(rel)));
      return found ? { available: found.available ? !!found.available() : true, install: found.install ?? '' } : null;
    },
    dispose,
    // What a server wants changed before a file is renamed (the imports that name it); null when it has nothing to say.
    async willRename(from, to) {
      const client = root ? clientFor(from) : null;
      if (!client) return null;
      await client.whenReady();
      if (!client.capabilities()?.workspace?.fileOperations?.willRename) return null;
      const result = await client.request('workspace/willRenameFiles', { files: [{ oldUri: uri(from), newUri: uri(to) }] });
      return result ? fromWorkspaceEdit(result, relative) : null;
    },
    open(rel, text) {
      const client = clientFor(rel);
      if (!client) return false;
      versions.set(rel, 1);
      texts.set(rel, text);
      client.notify('textDocument/didOpen', { textDocument: { uri: uri(rel), languageId: languageId(rel, table()), version: 1, text } });
      return true;
    },
    change(rel, text) {
      if (!versions.has(rel)) return;
      const version = versions.get(rel) + 1;
      versions.set(rel, version);
      texts.set(rel, text);
      clientFor(rel)?.notify('textDocument/didChange', { textDocument: { uri: uri(rel), version }, contentChanges: [{ text }] });
    },
    close(rel) {
      texts.delete(rel);
      if (versions.delete(rel)) clientFor(rel)?.notify('textDocument/didClose', { textDocument: { uri: uri(rel) } });
    },
    /**
     * One question to the server about an open file. What comes back is already in terms of paths
     * inside the folder, never addresses, and null when there is no answer.
     * @param {string} rel @param {string} method @param {any} args
     */
    async request(rel, method, args = {}) {
      if (!REQUESTS.has(method) || !versions.has(rel)) return null;
      checkArgs(method, args);
      const client = clientFor(rel);
      if (!client) return null;
      if (method === 'callHierarchy/incoming' || method === 'callHierarchy/outgoing') return callsFrom(client, rel, method, args);
      if (method === 'workspace/executeCommand') {
        if (!offered.has(args.command)) throw new Error('That is not a command the language server offered');
        const { edits } = await client.execute(args.command, Array.isArray(args.arguments) ? args.arguments.slice(0, 10) : []);
        return mergeEdits(edits.map((e) => fromWorkspaceEdit(e, relative)));
      }
      const result = await client.request(method, paramsFor(method, args, { uri: uri(rel) }));
      switch (method) {
        case 'textDocument/definition':
        case 'textDocument/implementation':
        case 'textDocument/typeDefinition':
        case 'textDocument/declaration': {
          const first = [result].flat()[0];
          if (!first) return null;
          const target = first.targetUri ?? first.uri;
          const range = first.targetSelectionRange ?? first.range;
          const file = typeof target === 'string' && target.startsWith('file:') ? relative(target) : null;
          return file ? { path: file, range } : { outside: true };
        }
        case 'textDocument/references': return result ? placesFrom(result) : null;
        case 'textDocument/prepareRename':
          if (!result) return null;
          return { range: result.range ?? (result.start ? result : null), placeholder: result.placeholder ?? null };
        case 'textDocument/rename': return result ? fromWorkspaceEdit(result, relative) : null;
        case 'textDocument/formatting':
        case 'textDocument/rangeFormatting': return { edits: Array.isArray(result) ? result : [] };
        case 'textDocument/signatureHelp': return signatureOf(result);
        case 'textDocument/documentSymbol': return { symbols: symbolsFrom(result, '', [], args.tree ? 0 : null) };
        case 'workspace/symbol': return { symbols: symbolsFrom(result) };
        case 'textDocument/codeAction': return { actions: await actionsFrom(client, result) };
        case 'textDocument/inlayHint': return { hints: hintsFrom(result) };
        case 'textDocument/documentHighlight': return { highlights: (Array.isArray(result) ? result : []).filter((h) => isRange(h?.range)).slice(0, 500).map((h) => ({ range: h.range, write: h.kind === 3 })) };
        case 'textDocument/selectionRange': return { ranges: chainOf(Array.isArray(result) ? result[0] : null) };
        case 'textDocument/linkedEditingRange': return { ranges: (result?.ranges ?? []).filter(isRange).slice(0, 20) };
        case 'textDocument/foldingRange': return { ranges: (Array.isArray(result) ? result : []).filter((r) => Number.isInteger(r?.startLine) && Number.isInteger(r?.endLine) && r.endLine > r.startLine).slice(0, 5000).map((r) => ({ start: r.startLine, end: r.endLine, kind: r.kind ?? '' })) };
        case 'textDocument/codeLens': return { lenses: await lensesFrom(client, result) };
        case 'textDocument/semanticTokens/full': {
          const legend = client.capabilities()?.semanticTokensProvider?.legend;
          return legend ? { tokens: decodeTokens(result?.data), types: legend.tokenTypes ?? [], modifiers: legend.tokenModifiers ?? [] } : null;
        }
        default: return result;
      }
    },
  };
}

module.exports = { createLanguageServers, frames, decodeTokens, chainOf, mergeEdits };
