'use strict';
const { mail } = require('./agentmail');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const project = require('./project');
const { writeAtomic } = require('./store');

const { BUILTIN: personas } = require('./parlament/members');
const ROSTER = '.atelier/agents.json';
const KINDS = new Set(['claude', 'codex', 'cursor', 'circus', 'other']);
const TOOLS = [
  { id: 'claude', command: 'claude' },
  { id: 'codex', command: 'codex' },
  { id: 'cursor', command: 'cursor-agent' },
  ...['copilot','gemini','opencode','aider','amp','goose','kiro-cli','qwen','droid','cline','vibe','kimi','crush','pi','agent'].map(id=>({id,command:id})),
];
for (const tool of TOOLS) KINDS.add(tool.id);
const text = (value, max = 200) => String(value ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, max);

function cleanId(value) {
  const id = text(value, 40).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return /^[a-z0-9][a-z0-9_-]{0,39}$/.test(id) ? id : '';
}

/** An http(s) address, origin plus path. localOnly keeps Circus on this computer. */
function cleanUrl(value, { localOnly = false } = {}) {
  try {
    const u = new URL(String(value ?? '').trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (localOnly && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return '';
    const pathName = u.pathname === '/' ? '' : u.pathname.replace(/\/$/, '');
    return `${u.origin}${pathName}${u.search}`;
  } catch {
    return '';
  }
}

const SESSION_HOSTS = new Set(['claude.ai', 'www.claude.ai', 'chatgpt.com', 'chat.openai.com', 'cursor.com', 'www.cursor.com']);

/** A session or board address the page may open: this computer, or a known agent host. */
function allowedAgentUrl(value) {
  const url = cleanUrl(value);
  if (!url) return '';
  try {
    const host = new URL(url).hostname;
    if (host === 'localhost' || host === '127.0.0.1') return url;
    if (SESSION_HOSTS.has(host) && url.startsWith('https://')) return url;
    return '';
  } catch {
    return '';
  }
}

function namesFor(command) {
  return process.platform === 'win32' ? [`${command}.cmd`, `${command}.exe`, `${command}.bat`, command] : [command];
}

function inDir(dir, command) {
  if (!dir) return null;
  for (const name of namesFor(command)) {
    const file = path.join(dir, name);
    if (fsSync.existsSync(file)) return file;
  }
  return null;
}

function newestIn(dir, command) {
  try {
    const versions = fsSync.readdirSync(dir).filter((name) => fsSync.statSync(path.join(dir, name)).isDirectory()).sort().reverse();
    for (const version of versions) {
      const found = inDir(path.join(dir, version), command);
      if (found) return found;
    }
  } catch { /* that folder is not there */ }
  return null;
}

function windowsCursorRoot() {
  return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'cursor-agent');
}

/** Prefer the version folder: its cursor-agent.cmd sits beside node.exe, which the root shim does not. */
function withCursorRuntime(file, command) {
  if (!file || process.platform !== 'win32' || command !== 'cursor-agent') return file;
  if (fsSync.existsSync(path.join(path.dirname(file), 'node.exe'))) return file;
  return newestIn(path.join(windowsCursorRoot(), 'versions'), command) || file;
}

function find(command) {
  const extra = [
    path.join(os.homedir(), '.local', 'bin'),
    path.join(os.homedir(), 'AppData', 'Roaming', 'npm'),
    path.join(os.homedir(), 'AppData', 'Local', 'Programs'),
    path.join(os.homedir(), 'AppData', 'Local', 'Microsoft', 'WindowsApps'),
  ];
  if (process.platform === 'win32') extra.unshift(windowsCursorRoot());
  const dirs = [...(process.env.PATH ?? '').split(path.delimiter), ...extra];
  for (const dir of dirs) {
    const found = inDir(dir, command);
    if (found) return withCursorRuntime(found, command);
  }
  if (command === 'cursor-agent') {
    return withCursorRuntime(
      newestIn(path.join(windowsCursorRoot(), 'versions'), command)
        || newestIn(path.join(os.homedir(), 'AppData', 'Roaming', 'Cursor', 'User', 'globalStorage', 'anysphere.cursor-agent-worker', 'agent-cli', '.local', 'share', 'cursor-agent', 'versions'), command)
        || newestIn(path.join(os.homedir(), '.local', 'share', 'cursor-agent', 'versions'), command),
      command,
    );
  }
  if (command === 'codex') {
    const packages = path.join(os.homedir(), 'AppData', 'Local', 'Packages');
    try {
      for (const name of fsSync.readdirSync(packages)) {
        if (!/^OpenAI\.Codex_/i.test(name)) continue;
        const found = inDir(path.join(packages, name, 'LocalCache', 'Local', 'Codex'), command)
          || inDir(path.join(packages, name, 'LocalCache', 'Roaming', 'Codex'), command);
        if (found) return found;
        // The Store app is installed even when it ships no CLI named codex.
        return `explorer.exe shell:AppsFolder\\${name}!App`;
      }
    } catch { /* Codex is not installed as a Store app */ }
  }
  return null;
}

// Desktop launches may lack the PATH entry injected by the Codex terminal.
// A Store shortcut can open the UI but cannot accept a responder prompt.
let storeLookup, lookupUntil = 0;
async function findCli(command) {
  const file = find(command);
  if (command !== 'codex' || process.platform !== 'win32' || (file && path.isAbsolute(file))) return file;
  if (Date.now() >= lookupUntil) {
    lookupUntil = Date.now() + 60000;
    storeLookup = new Promise(resolve => {
      const powershell = path.join(process.env.SystemRoot || 'C:\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const script = "(Get-AppxPackage -Name OpenAI.Codex | Where-Object PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' | Select-Object -First 1).InstallLocation";
      require('node:child_process').execFile(powershell, ['-NoProfile','-NonInteractive','-Command',script],
        {windowsHide:true, timeout:10000}, (err,output) => {
          const dir = output?.trim();
          const exe = dir && path.join(dir,'app','resources','codex.exe');
          resolve(!err && exe && path.isAbsolute(exe) && fsSync.existsSync(exe) ? exe : null);
        });
    });
  }
  return storeLookup;
}

function quote(file) {
  return /[\s"]/.test(file) ? `"${file.replace(/"/g, '')}"` : file;
}

function discover() {
  return TOOLS.map((tool) => {
    const file = find(tool.command);
    return { id: tool.id, command: tool.command, found: !!file, file };
  });
}

function cleanAgent(raw, index) {
  if (!raw || typeof raw !== 'object') return null;
  const name = text(raw.name, 80);
  const id = cleanId(raw.id) || cleanId(name.replace(/\s+/g, '-')) || `agent-${index + 1}`;
  const kind = KINDS.has(String(raw.kind)) ? String(raw.kind) : 'other';
  const url = allowedAgentUrl(raw.url);
  const session = text(raw.session, 80);
  return {
    id,
    name: name || id,
    role: text(raw.role, 120),
    persona: personas.find(p => p.id === raw.persona)?.id || '',
    kind,
    session,
    url,
    circusName: text(raw.circusName, 80) || name || id,
    command: text(raw.command, 80),
  };
}

function cleanCircus(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const projectSlug = text(raw.project, 80).toLowerCase().replace(/[^a-z0-9-]/g, '');
  if (!projectSlug) return null;
  return {
    url: cleanUrl(raw.url, { localOnly: true }) || 'http://localhost:3001',
    web: cleanUrl(raw.web, { localOnly: true }) || 'http://localhost:5174',
    project: projectSlug,
    email: text(raw.email, 120),
  };
}

/** Reads a roster, dropping anything that looks like a secret. */
function parseRoster(source) {
  let data;
  try {
    data = JSON.parse(source);
  } catch {
    return { title: '', circus: null, agents: [], problem: 'The roster is not valid JSON' };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { title: '', circus: null, agents: [], problem: 'The roster should hold one object' };
  }
  const agents = (Array.isArray(data.agents) ? data.agents : []).map(cleanAgent).filter(Boolean).slice(0, 40);
  const seen = new Set();
  const unique = [];
  for (const agent of agents) {
    if (seen.has(agent.id)) continue;
    seen.add(agent.id);
    unique.push(agent);
  }
  const removed = [];
  for (const [index,raw] of (Array.isArray(data.removed)?data.removed:[]).entries()) {
    const agent=cleanAgent(raw,index);
    if (!agent||seen.has(agent.id)) continue;
    seen.add(agent.id);
    removed.push({...agent,position:Number.isInteger(raw.position)?Math.max(0,raw.position):40});
  }
  return { removed, title: text(data.title, 80), circus: cleanCircus(data.circus), agents: unique, problem: null };
}

function serializeRoster(roster) {
  const body = {
    title: roster.title || '',
    removed: roster.removed?.length ? roster.removed : undefined,
    circus: roster.circus ? { url: roster.circus.url, web: roster.circus.web, project: roster.circus.project, email: roster.circus.email || undefined } : undefined,
    agents: (roster.agents ?? []).map((a) => ({
      id: a.id, name: a.name, role: a.role || undefined, persona: a.persona || undefined, kind: a.kind, session: a.session || undefined,
      url: a.url || undefined, circusName: a.circusName && a.circusName !== a.name ? a.circusName : undefined,
      command: a.command || undefined,
    })),
  };
  return `${JSON.stringify(body, null, 2)}\n`;
}

function startCommand(agent, tools) {
  if (agent.command) return agent.command;
  const tool = tools.find((t) => t.id === agent.kind);
  const bin = tool?.file ? quote(tool.file) : tool?.found ? tool.command : null;
  if (['codex','claude','cursor'].includes(agent.kind) && agent.persona && bin && /^[a-z0-9_-]+$/.test(agent.id)) {
    const launcher = path.resolve(__dirname,'../../bin/atelier-persona.js');
    return 'node "' + launcher + '" ' + agent.id;
  }
  if (agent.kind === 'claude') {
    const claude = bin || (agent.session ? 'claude' : null);
    if (agent.session && claude) return `${claude} -p --cloud ${agent.session}`;
    return claude;
  }
  if (tool) return bin;
  return null;
}

function createAgents({ root, trusted, enabled, canRun = () => false, mailHome = undefined }) {
  let pendingRoster = Promise.resolve();
  async function rosterFile() {
    const base = root();
    if (!base) throw new Error('Open a folder first');
    return path.join(base, ...ROSTER.split('/'));
  }

  async function readRoster() {
    const base = root();
    if (!base) return { title: '', circus: null, agents: [], problem: 'Open a folder first' };
    try {
      const file = await project.resolve(base, ROSTER);
      return parseRoster(await fs.readFile(file, 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT' || /outside/.test(err.message)) return { title: '', circus: null, agents: [], problem: null, missing: true };
      throw err;
    }
  }

  async function save(next) {
    if (!trusted()) throw new Error('Trust this folder to change the roster');
    const parsed = parseRoster(JSON.stringify(next));
    if (parsed.problem) throw new Error(parsed.problem);
    const base = root();
    if (!base) throw new Error('Open a folder first');
    await fs.mkdir(path.join(base, '.atelier'), { recursive: true });
    const file = await rosterFile();
    await writeAtomic(file, serializeRoster(parsed));
    return parsed;
  }

  async function list() {
    const roster = await readRoster();
    const tools = discover();
    const agents = roster.agents.map(agent => ({
      ...agent, installed: !!tools.find(t => t.id === agent.kind)?.found || !!agent.command,
      start: startCommand(agent, tools),
    }));
    return { ...roster, agents, personas, factoryCli:path.resolve(__dirname,'../../bin/atelier-factory.js'), tools: tools.map(({ file, ...tool }) => tool), trusted: trusted() };
  }

  return {
    /** The ops the page may ask for: list, save, start, send, read. */
    async run(op, ...args) {
      if (!enabled()) throw new Error('Agents is turned off');
      if (op === 'reviews' || op === 'recheck' || op === 'review') {
        const base = root();
        if (!base || !trusted()) throw Error('Trust this folder to inspect checks');
        const review = require('./agentreview');
        if (op === 'review') return review.summary(base,args[0]);
        const entries = review.reports(base);
        if (op === 'reviews') return Promise.all(entries.map(async ({id,page,result,at,cwd}) => {
          let current = false;
          try { current = await review.revision(cwd) === id; } catch {}
          return {id,page,result,at,cwd,current};
        }));
        if (!canRun()) throw Error('Project tasks are disabled');
        const target = entries.find(r=>r.id===args[0]);
        if (!target) throw Error('Unregistered revision');
        const report = await review.run(base,target.cwd,target.page,target.id);
        return report.result;
      }
      if (op === 'list') return list();
      if (op === 'factory') {
        const base = root();
        const roster = await readRoster();
        if (!base || base !== root() || !trusted()) throw Error('Trust the folder to use the board');
        if (roster.problem) throw Error(roster.problem);
        return mail(base,roster.agents,'factory',{agent:'@you',input:args[0]},mailHome);
      }
      if (['provider','remove','restore','addPersona'].includes(op)) {
        const [id,kind]=args;
        const base=root();
        const update=pendingRoster.then(async()=>{
          if (!base||base!==root()||!trusted()) throw Error('Open a trusted project first');
          const roster=await readRoster();
          if (base!==root()||roster.problem) throw Error('Refresh the project roster');
          const removed=roster.removed ??= [];
          const position=roster.agents.findIndex(a=>a.id===id);
          if (op==='remove') {
            if (position<0) throw Error('Agent is no longer on this team');
            removed.push({...roster.agents.splice(position,1)[0],position});
            return save(roster);
          }
          if (op==='restore'||op==='addPersona') {
            if (roster.agents.length>=40) throw Error('The team already has 40 agents');
            if (position>=0) throw Error('This agent is already active');
            if (op==='restore') {
              const index=removed.findIndex(a=>a.id===id);
              if(index<0)throw Error('No removed agent with that ID');
              const [saved]=removed.splice(index,1);
              roster.agents.splice(saved.position,0,saved);
            } else {
              const persona=personas.find(p=>p.id===id);
              if(!persona||removed.some(a=>a.id===id)||[...roster.agents,...removed].some(a=>a.persona===id))throw Error('Choose an available persona');
              const tools=discover().filter(t=>t.found); const cli=tools.find(t=>t.id==='codex')||tools.find(t=>['claude','cursor'].includes(t.id));
              roster.agents.push({id,persona:id,name:persona.name,role:persona.role,kind:cli?.id||'codex'});
            }
            return save(roster);
          }
          const agent=roster.agents.find(a=>a.id===id);
          if (!agent||agent.command||base!==root()) throw Error('Refresh the roster');
          if (agent.persona&&!['codex','claude','cursor'].includes(kind)) throw Error('CLI has no persona launcher');
          if (!discover().some(t=>t.id===kind&&t.found)) throw Error('CLI unavailable');
          agent.kind=kind;
          return save(roster);
        });
        pendingRoster=update.then(()=>{},()=>{});
        return update;
      }
      if (op === 'save') {
        const base=root();
        const update=pendingRoster.then(async()=>{
          const current=await readRoster();
          if(base!==root()||current.problem) throw Error('Refresh the project roster');
          const next=args[0];
          const ids=(next.agents||[]).map((a,i)=>cleanAgent(a,i)?.id);
          if(ids.some(id=>current.removed?.some(a=>a.id===id)))throw Error('Restore the removed agent before using its ID');
          return save({...next,removed:current.removed});
        });
        pendingRoster=update.then(()=>{},()=>{});
        return update;
      }
      if (['send','read','wake','retry','queue','share','attachment'].includes(op)) {
        const base = root();
        const roster = await readRoster();
        if (!base || base !== root() || !trusted()) throw new Error('Trust this folder to use project messages');
        if (roster.problem || roster.missing) throw new Error('Open a valid roster first');
        if(op==='share')return mail(base,roster.agents,'share',{agent:'@you',item:args[0],files:args[1]},mailHome);
        if(op==='attachment')return mail(base,roster.agents,'attachment',{id:args[0]},mailHome);
        if (op === 'queue') return mail(base,roster.agents,'queue',{operation:args[0],keys:args[1]},mailHome);
        if (op === 'wake') return mail(base,roster.agents,'configure',{enabled:args[0] === true},mailHome);
        if (op === 'retry') return mail(base,roster.agents,'retry',{},mailHome);
        const input = op === 'send' ? { from: '@you', to: args[0], body: args[1],files:args[2] } : { after: args[0] };
        const result = mail(base, roster.agents, op, input, mailHome);
        if (op === 'read') return {...result,wake:mail(base,roster.agents,'status',{activeOnly:true},mailHome)};
        return result;
      }
      if (op === 'start') {
        if (!trusted()) throw new Error('Trust this folder to start an agent');
        const id = cleanId(args[0]);
        const shown = await list();
        const agent = shown.agents.find((a) => a.id === id);
        if (!agent) throw new Error('That agent is not on the roster');
        if (!agent.start) throw new Error(`Install ${agent.kind} to start ${agent.name} from here`);
        return { title: agent.name, command: agent.start };
      }
      throw new Error('Unknown agents action');
    },
    list,
    readRoster,
  };
}

module.exports = { createAgents, parseRoster, serializeRoster, discover, find, findCli, cleanUrl, allowedAgentUrl, startCommand, ROSTER };
