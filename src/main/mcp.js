'use strict';
// MCP servers, used directly. The servers a person saved, and the ones the open project lists in .mcp.json, can be connected to; their tools,
// resources and prompts are listed, and a tool is called with arguments the person typed. No model decides anything. Servers are other
// people's programs, so what they send is only ever shown as text (or as a picture of a few safe kinds), nothing is run because a server
// said so, and every connection and call goes in the audit log, without the arguments or the answers.
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Session, McpError } = require('./mcp-client');
const { writeAtomic, hostAllowed } = require('./store');
const project = require('./project');

const MAX_SERVERS = 50;
const MAX_CONNECTED = 8;
const MAX_TEXT = 200_000;
const MAX_IMAGE = 3 * 1024 * 1024; // of base64 text
const MAX_ARGUMENTS = 1024 * 1024;
const MAX_LOG = 200;
const IMAGES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const FILE = '.mcp.json';
const NAME = /^[\w .@-]{1,60}$/;
const OWN = new Set(['content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version', 'host', 'content-length']);

const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const words = (list) => (Array.isArray(list) ? list.filter((x) => typeof x === 'string').slice(0, 100).map((x) => x.slice(0, 2000)) : []);
const table = (object, key, valid, max = 50) => Object.fromEntries(Object.entries(object && typeof object === 'object' && !Array.isArray(object) ? object : {})
  .filter(([k, v]) => key.test(k) && typeof v === 'string' && valid(k)).slice(0, max).map(([k, v]) => [k, v.slice(0, 4000)]));

// What a person (or a project file) typed, made into something safe to start. Throws a sentence for the form to show.
function check(input) {
  const name = text(input?.name, 100).trim();
  if (!NAME.test(name)) throw new Error('Give the server a name of up to 60 letters, digits, spaces, dots, dashes or @');
  if (input.url) {
    let url;
    try { url = new URL(text(input.url, 2000)); } catch { throw new Error('The address is not a web address'); }
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('The address must start with http:// or https://');
    if (url.username || url.password) throw new Error('Put a sign-in in a header, not in the address');
    return { name, type: 'http', url: url.href, headers: table(input.headers, /^[\w-]{1,100}$/, (k) => !OWN.has(k.toLowerCase()), 30) };
  }
  const command = text(input?.command, 500).trim();
  if (!command || command.includes('\0')) throw new Error('Give the program to run');
  return { name, type: 'stdio', command, args: words(input.args), env: table(input.env, /^[A-Za-z_][A-Za-z0-9_]{0,99}$/, () => true), cwd: text(input.cwd, 500).trim() };
}

// ${NAME} and ${NAME:-fallback} in a value become what is in the environment the app was started from, so a token need not be saved.
function expand(value, where) {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_m, name, fallback) => {
    const v = process.env[name];
    if (v) return v;
    if (fallback !== undefined) return fallback;
    throw new Error(`${where} uses ${name}, which is not set in the environment Atelier was started from`);
  });
}

// The exact command line, for the person to approve; and a short one for a list, where the folder a program is in only crowds it.
const summaryOf = (s) => (s.type === 'http' ? s.url : [s.command, ...s.args].join(' ').slice(0, 300));
const shortOf = (s) => (s.type === 'http' ? new URL(s.url).host + new URL(s.url).pathname.replace(/\/$/, '') : [s.command, ...s.args].map((w) => (path.isAbsolute(w) ? path.basename(w) : w)).join(' ').slice(0, 120));
const hashOf = (s) => crypto.createHash('sha1').update(JSON.stringify([s.type, s.command, s.args, s.env, s.cwd, s.url, s.headers])).digest('hex').slice(0, 12);

// ---- what a server sent back, made safe to show ----
function shown(block) {
  const clip = (t) => (t.length > MAX_TEXT ? { text: `${t.slice(0, MAX_TEXT)}`, note: `Cut after ${MAX_TEXT.toLocaleString('en')} characters` } : { text: t });
  switch (block?.type) {
    case 'text': return { type: 'text', ...clip(String(block.text ?? '')) };
    case 'image':
      if (IMAGES.has(block.mimeType) && typeof block.data === 'string' && block.data.length <= MAX_IMAGE && /^[A-Za-z0-9+/=\s]+$/.test(block.data)) return { type: 'image', mimeType: block.mimeType, data: block.data.replace(/\s/g, '') };
      return { type: 'other', note: `An image of a kind this app does not show (${text(block.mimeType, 60) || 'unknown'})` };
    case 'audio': return { type: 'other', note: `Audio (${text(block.mimeType, 60) || 'unknown'}), which this app does not play` };
    case 'resource_link': return { type: 'link', uri: text(block.uri, 2000), name: text(block.name, 200), description: text(block.description, 500) };
    case 'resource': return { type: 'resource', uri: text(block.resource?.uri, 2000), mimeType: text(block.resource?.mimeType, 100), ...(typeof block.resource?.text === 'string' ? clip(block.resource.text) : { note: 'Binary content, which is not shown' }) };
    default: return { type: 'other', note: `A "${text(block?.type, 40)}" result, which this app does not show` };
  }
}

function result(raw, ms) {
  const structured = raw?.structuredContent && typeof raw.structuredContent === 'object' ? raw.structuredContent : null;
  const json = structured ? JSON.stringify(structured) : '';
  return {
    isError: !!raw?.isError, ms, content: (Array.isArray(raw?.content) ? raw.content : []).slice(0, 50).map(shown),
    structured: json && json.length <= MAX_TEXT ? structured : null, structuredNote: json.length > MAX_TEXT ? 'The structured answer is too large to show' : '',
  };
}

/**
 * @param {{ file: string, root: () => string | null, trusted: () => boolean, audit: (entry: object) => void, settings: () => { values: Record<string, any>, locked: string[] },
 *   version?: string, onChange?: () => void, log?: Function }} deps
 */
function createMcp({ file, root, trusted, audit, settings, version = '0', onChange = () => {}, log = () => {} }) {
  /** @type {Map<string, any>} */
  const connections = new Map();
  const failed = new Map(); // id -> what went wrong, until the next try
  const values = () => settings().values;

  const record = (name, operation, details, error) => audit({
    time: new Date().toISOString(), user: os.userInfo().username, repository: `mcp:${name}`, operation, details, result: error ? 'failed' : 'ok', ...(error ? { error: error.message.slice(0, 200) } : {}),
  });

  async function saved() {
    try {
      const list = JSON.parse(await fs.readFile(file, 'utf8'));
      return (Array.isArray(list) ? list : []).flatMap((s) => { try { return [{ id: text(s.id, 40), ...check(s) }]; } catch { return []; } }).filter((s) => s.id);
    } catch {
      return [];
    }
  }
  const store = async (list) => {
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await writeAtomic(file, JSON.stringify(list, null, 2), 0o600); // it may name tokens in headers or settings
  };

  // The servers the open project lists. They are the project's, so they are read only, and need an approval to start.
  async function fromProject() {
    const out = { servers: [], problems: [] };
    if (!root() || !trusted()) return out;
    let data;
    try {
      data = JSON.parse(await fs.readFile(await project.resolve(root(), FILE), 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') out.problems.push(`${FILE} could not be read${err instanceof SyntaxError ? ': it is not valid JSON' : ''}`);
      return out;
    }
    for (const [name, def] of Object.entries(data?.mcpServers && typeof data.mcpServers === 'object' ? data.mcpServers : {}).slice(0, MAX_SERVERS)) {
      try {
        if (def?.type === 'sse') throw new Error('it uses the older SSE transport, which is not supported');
        const spec = check({ ...def, name });
        out.servers.push({ id: `project:${name}`, ...spec });
      } catch (err) {
        out.problems.push(`${FILE}: "${name}" was left out: ${err.message.replace(/^Give the server a name.*/, 'its name is not allowed')}`);
      }
    }
    return out;
  }

  const all = async () => {
    const mine = (await saved()).map((s) => ({ ...s, source: 'yours' }));
    const theirs = await fromProject();
    return { servers: [...mine, ...theirs.servers.map((s) => ({ ...s, source: 'project' }))], problems: theirs.problems };
  };
  const find = async (id) => {
    const found = (await all()).servers.find((s) => s.id === id);
    if (!found) throw new Error('No such server');
    return found;
  };

  const publish = () => { try { onChange(); } catch { /* the window may be gone */ } };

  // ---- policy ----
  function allowed(spec) {
    if (!values()['mcp.enabled']) throw new Error('MCP is turned off');
    // A server that runs a command is a program started on this computer, like a terminal: where those are off, so are these.
    if (spec.type === 'stdio' && !values()['terminal.enabled']) throw new Error('Servers that run a program are not allowed here, because terminals are turned off');
    if (spec.type === 'http' && !hostAllowed(spec.url, values()['mcp.allowedHosts'])) throw new Error(`${new URL(spec.url).host} is not on the list of allowed MCP hosts`);
  }

  // ---- one connection ----
  async function refresh(entry, what = ['tools', 'resources', 'prompts']) {
    const caps = entry.info.capabilities;
    const lists = { tools: ['tools/list', 'tools'], resources: ['resources/list', 'resources'], prompts: ['prompts/list', 'prompts'] };
    for (const kind of what) {
      if (!caps[kind]) { entry[kind] = []; continue; }
      try {
        entry[kind] = (await entry.session.list(...lists[kind])).map((item) => ({ ...item, name: text(item.name, 200), description: text(item.description, 2000) }));
      } catch (err) {
        entry[kind] = [];
        entry.warnings.push(`The ${kind} could not be listed: ${err.message}`);
      }
    }
  }

  async function connect(id, approval) {
    const spec = await find(id);
    allowed(spec);
    if (spec.source === 'project') {
      if (!trusted()) throw new Error('Trust this folder to start its servers');
      // The window showed this exact definition and was told yes; if the file changed since, it must ask again.
      if (approval !== hashOf(spec)) throw new Error(`${spec.name} needs your approval: it is started by ${FILE}`);
    }
    if (connections.has(id)) return detail(id);
    if (connections.size >= MAX_CONNECTED) throw new Error(`At most ${MAX_CONNECTED} servers can be connected at once`);
    failed.delete(id);
    const runtime = spec.type === 'http'
      ? { url: spec.url, headers: Object.fromEntries(Object.entries(spec.headers).map(([k, v]) => [k, expand(v, `Header ${k}`)])) }
      : { command: spec.command, args: spec.args.map((a) => expand(a, 'An argument')), env: Object.fromEntries(Object.entries(spec.env).map(([k, v]) => [k, expand(v, `${k}`)])), cwd: spec.cwd || (root() && trusted() ? root() : os.homedir()) };
    const entry = { id, spec, session: null, state: 'connecting', info: null, tools: [], resources: [], prompts: [], logs: [], warnings: [] };
    entry.session = new Session(runtime, {
      clientInfo: { name: 'Atelier', version }, timeoutMs: Math.min(600, Math.max(5, values()['mcp.timeoutSeconds'] ?? 60)) * 1000,
      onLog: (line) => { entry.logs.push(line); if (entry.logs.length > MAX_LOG) entry.logs.shift(); },
      onNotification: (method, params) => {
        if (method === 'notifications/message') { entry.logs.push(`${text(params.level, 20) || 'info'}: ${typeof params.data === 'string' ? params.data.slice(0, 500) : JSON.stringify(params.data ?? '').slice(0, 500)}`); if (entry.logs.length > MAX_LOG) entry.logs.shift(); }
        const kind = { 'notifications/tools/list_changed': 'tools', 'notifications/resources/list_changed': 'resources', 'notifications/prompts/list_changed': 'prompts' }[method];
        if (kind && entry.state === 'ready') refresh(entry, [kind]).then(publish, () => {});
      },
      onClosed: (error) => {
        if (!error || connections.get(id) !== entry) return;
        connections.delete(id);
        failed.set(id, error.message);
        record(spec.name, 'mcp:closed', [], error);
        publish();
      },
    });
    connections.set(id, entry);
    publish();
    try {
      entry.info = await entry.session.start();
      await refresh(entry);
      entry.state = 'ready';
      record(spec.name, 'mcp:connect', [spec.type === 'http' ? new URL(spec.url).host : spec.command]);
      publish();
      return detail(id);
    } catch (err) {
      connections.delete(id);
      failed.set(id, err.message);
      await entry.session.close();
      record(spec.name, 'mcp:connect', [], err);
      publish();
      throw err;
    }
  }

  async function disconnect(id) {
    const entry = connections.get(id);
    if (!entry) return false;
    connections.delete(id);
    failed.delete(id);
    await entry.session.close();
    record(entry.spec.name, 'mcp:disconnect', []);
    publish();
    return true;
  }

  const ready = (id) => {
    const entry = connections.get(id);
    if (!entry || entry.state !== 'ready') throw new Error('That server is not connected');
    allowed(entry.spec);
    return entry;
  };

  function detail(id) {
    const entry = connections.get(id);
    if (!entry) return null;
    const { server, capabilities, instructions, protocolVersion } = entry.info ?? {};
    return {
      id, state: entry.state, server: { name: text(server?.name, 200), title: text(server?.title, 200), version: text(server?.version, 100) }, protocolVersion, instructions: text(instructions, 4000), capabilities: Object.keys(capabilities ?? {}),
      tools: entry.tools.map((t) => ({ name: t.name, title: text(t.title, 200), description: t.description, inputSchema: t.inputSchema ?? { type: 'object' }, annotations: t.annotations && typeof t.annotations === 'object' ? { readOnlyHint: t.annotations.readOnlyHint === true, destructiveHint: t.annotations.destructiveHint, idempotentHint: t.annotations.idempotentHint === true, openWorldHint: t.annotations.openWorldHint } : {} })),
      resources: entry.resources.map((r) => ({ uri: text(r.uri, 2000), name: r.name, description: r.description, mimeType: text(r.mimeType, 100) })),
      prompts: entry.prompts.map((p) => ({ name: p.name, description: p.description, arguments: (Array.isArray(p.arguments) ? p.arguments : []).slice(0, 30).map((a) => ({ name: text(a.name, 100), description: text(a.description, 500), required: a.required === true })) })),
      logs: entry.logs.slice(-MAX_LOG), warnings: entry.warnings,
    };
  }

  // What each kind of request does, run for a server that is connected. The answer is for the window; the log gets only the names.
  async function ask(id, label, details, work) {
    const entry = ready(id);
    const began = Date.now();
    try {
      const answer = await work(entry);
      record(entry.spec.name, `mcp:${label}`, details);
      return { ...answer, ms: Date.now() - began };
    } catch (err) {
      record(entry.spec.name, `mcp:${label}`, details, err);
      throw err;
    }
  }

  const operations = {
    async status() {
      const { servers, problems } = await all();
      return {
        enabled: !!values()['mcp.enabled'], projectFile: FILE, problems, stdioAllowed: !!values()['terminal.enabled'],
        servers: servers.map((s) => ({
          id: s.id, name: s.name, type: s.type, source: s.source, summary: shortOf(s), line: summaryOf(s), approval: s.source === 'project' ? hashOf(s) : undefined,
          state: connections.get(s.id)?.state ?? 'idle', error: failed.get(s.id) ?? '',
          // The full definition goes to the window only for the ones that can be edited there.
          ...(s.source === 'yours' ? { spec: { name: s.name, type: s.type, command: s.command ?? '', args: s.args ?? [], env: s.env ?? {}, cwd: s.cwd ?? '', url: s.url ?? '', headers: s.headers ?? {} } } : { spec: { command: s.command ?? '', args: s.args ?? [], env: s.env ?? {}, url: s.url ?? '', headers: Object.keys(s.headers ?? {}) } }),
        })),
      };
    },
    async save(input) {
      allowedToEdit();
      const spec = check(input);
      const list = await saved();
      const id = typeof input.id === 'string' && list.some((s) => s.id === input.id) ? input.id : crypto.randomBytes(4).toString('hex');
      if (list.some((s) => s.id !== id && s.name === spec.name)) throw new Error('A server with that name already exists');
      if (!list.some((s) => s.id === id) && list.length >= MAX_SERVERS) throw new Error(`At most ${MAX_SERVERS} servers can be saved`);
      if (connections.has(id)) await disconnect(id);
      await store([...list.filter((s) => s.id !== id), { id, ...spec }]);
      publish();
      return id;
    },
    async remove(id) {
      allowedToEdit();
      if (String(id).startsWith('project:')) throw new Error(`This server comes from ${FILE}; remove it from that file`);
      await disconnect(id);
      await store((await saved()).filter((s) => s.id !== id));
      failed.delete(id);
      publish();
      return true;
    },
    connect,
    disconnect,
    async detail(id) {
      const d = detail(id);
      if (!d) throw new Error('That server is not connected');
      return d;
    },
    async refresh(id) {
      const entry = ready(id);
      entry.warnings = [];
      await refresh(entry);
      publish();
      return detail(id);
    },
    call: (id, tool, args = {}) => {
      if (typeof tool !== 'string' || !args || typeof args !== 'object' || Array.isArray(args) || JSON.stringify(args).length > MAX_ARGUMENTS) throw new Error('The tool call is not valid');
      return ask(id, 'tools/call', [tool, `arguments: ${Object.keys(args).join(', ') || 'none'}`], async (entry) => {
        if (!entry.tools.some((t) => t.name === tool)) throw new Error(`The server has no tool named ${tool}`);
        return result(await entry.session.request('tools/call', { name: tool, arguments: args }), 0);
      });
    },
    read: (id, uri) => {
      if (typeof uri !== 'string' || !uri || uri.length > 2000) throw new Error('The address of the resource is not valid');
      return ask(id, 'resources/read', [uri.slice(0, 200)], async (entry) => {
        const r = await entry.session.request('resources/read', { uri });
        return {
          content: (Array.isArray(r?.contents) ? r.contents : []).slice(0, 50).map((c) => {
            if (typeof c.text === 'string') return { ...shown({ type: 'text', text: c.text }), uri: text(c.uri, 2000), mimeType: text(c.mimeType, 100) };
            if (IMAGES.has(c.mimeType)) return shown({ type: 'image', data: c.blob, mimeType: c.mimeType });
            return { type: 'other', note: `Binary content (${text(c.mimeType, 60) || 'unknown type'}), which is not shown` };
          }),
        };
      });
    },
    prompt: (id, name, args = {}) => {
      if (typeof name !== 'string' || !args || typeof args !== 'object' || Array.isArray(args)) throw new Error('The prompt request is not valid');
      return ask(id, 'prompts/get', [name, `arguments: ${Object.keys(args).join(', ') || 'none'}`], async (entry) => {
        const r = await entry.session.request('prompts/get', { name, arguments: Object.fromEntries(Object.entries(args).map(([k, v]) => [k, String(v)])) });
        return { description: text(r?.description, 1000), messages: (Array.isArray(r?.messages) ? r.messages : []).slice(0, 50).map((m) => ({ role: text(m.role, 20), ...shown(m.content) })) };
      });
    },
    async logs(id) {
      const entry = connections.get(id);
      return entry ? entry.logs.slice() : [];
    },
  };
  function allowedToEdit() {
    if (!values()['mcp.enabled']) throw new Error('MCP is turned off');
  }

  return {
    async run(op, ...args) {
      if (!Object.hasOwn(operations, op)) throw new Error('Unknown MCP operation');
      return operations[op](...args);
    },
    /** The folder changed: what the old project listed no longer applies. */
    async forgetProject() {
      for (const id of [...connections.keys()]) if (id.startsWith('project:')) await disconnect(id);
      for (const id of [...failed.keys()]) if (id.startsWith('project:')) failed.delete(id);
    },
    async dispose() { await Promise.all([...connections.keys()].map((id) => disconnect(id).catch(() => {}))); },
    /** For quitting, when nothing can be awaited: a server that ignores its closed input is still stopped. */
    disposeNow() { for (const entry of connections.values()) entry.session.killNow(); connections.clear(); },
    connected: () => connections.size,
  };
}

module.exports = { createMcp, check, expand, hashOf, shown, result, McpError };
