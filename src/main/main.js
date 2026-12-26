'use strict';
const { app, BrowserWindow, clipboard, ipcMain, Menu, net, safeStorage, screen, session, shell } = require('electron');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const project = require('./project');
const encoding = require('./encoding');
const jsonc = require('./jsonc');
const profile = require('./profile');
const cli = require('./cli');
const shells = require('./shells');
const themes = require('./themes');
const { createHistory } = require('./history');
const snippets = require('./snippets');
const terminal = require('./terminal');
const search = require('./search');
const { createLiveTests } = require('./livetests/engine');
const { createQuality } = require('./quality/engine');
const { createReports } = require('./coverage/reports');
const { combine } = require('./coverage/combine');
const { createCiResults } = require('./livetests/ci');
const decisionsOnTests = require('./livetests/quarantine');
const { query: queryTests } = require('./livetests/query');
const { git } = require('./quality/newcode');
const { isSource } = require('./livetests/engine');
const qualityConfig = require('./quality/config');
const ai = require('./ai');
const { createKube } = require('./kube');
const { createDatabases } = require('./db');
const { createMcp } = require('./mcp');
const { createWiki } = require('./wiki');
const { createAgents } = require('./agents');
const { createParlament } = require('./parlament/engine');
const { createGitService } = require('./gitservice');
const { createPulls } = require('./pulls');
const { createStore, adopt, writeAtomic, hostAllowed, checkSettings, clean: cleanSettings, workspaceSettings } = require('./store');
const { createLanguageServers } = require('./lsp');
const edits = require('./edits');
const gitextra = require('./gitextra');
const tasks = require('./tasks');
const launch = require('./launch');
const { createDebugger } = require('./debugger');
const { createDapDebugger } = require('./dap');
const adapters = require('./adapters');

let root = null; // the only folder the renderer can read and write
let trusted = false;
let dirty = false;
let closeConfirmed = false;
let hung = false;
let store;
let config; // { values, locked, policyError }
let localHistory; // what each file contained when it was saved, kept beside the settings
let servers;
let debug;
let dap;
let lastReplace = null; // { root, done } for undoing the latest replace in files
let gitService;
let pulls;
let kube;
let databases;
let mcp; // MCP servers, used directly
let wiki; // the project's wiki pages, indexed
let wakeService, factoryJournal;
const taskSessions = new Map();
let agents; // the project's agents, listed from a roster
let parlament; // chartered members debating a motion, written up in the wiki
let liveTests;
let quality;
let reports;
let ci; // JUnit reports the project's own test runs left behind
let held; // tests the team set aside
let sharedDecisions = false;
let requireComment = false;
const logins = new Map(); // host -> { user, token }
// Linux without a keyring offers only a fixed password, which protects nothing.
const keyring = () => safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text');
async function login(host) {
  if (!logins.has(host) && keyring()) {
    const saved = (await store.secrets())[host];
    try {
      if (saved) logins.set(host, JSON.parse(safeStorage.decryptString(Buffer.from(saved, 'base64'))));
    } catch {
      store.log('warn', 'a saved login could not be read');
    }
  }
  return logins.get(host) ?? null;
}
const appPage = pathToFileURL(path.join(__dirname, '../renderer/index.html')).href;

// Chromium sometimes restores a maximized window at (-32768, â€¦) on Linux/WSL, which is off-screen.
// WSLg sometimes minimizes a window a moment after it appears (seen two seconds after it was shown, with
// nothing in the app asking for it), which leaves the app running with nothing on screen. A minimize nobody
// asked for in the first seconds is undone, at most twice; the title bar's own Minimize button is never undone.
let askedToMinimizeAt = 0;
let shownAt = 0; // when the window was last shown
function keepVisibleAtStart(win) {
  let undone = 0;
  win.on('minimize', () => {
    if (!shownAt || Date.now() - shownAt > 15000 || Date.now() - askedToMinimizeAt < 3000 || undone >= 2) return;
    undone++;
    store.log('warn', 'the window was minimized by the system right after it appeared; restoring it');
    setTimeout(() => { if (!win.isDestroyed() && win.isMinimized()) { win.restore(); win.show(); } }, 300);
  });
}

// Wayland has no event for a window restored from the taskbar. The window can be on screen again while the app still believes
// it is minimized, so it draws nothing and looks frozen. Being given the keyboard focus while marked minimized means it is back.
function followRestore(win) {
  let minimizedAt = 0;
  win.on('minimize', () => { minimizedAt = Date.now(); });
  const back = (who) => {
    if (win.isDestroyed() || !win.isMinimized() || Date.now() - minimizedAt < 1000) return;
    store.log('warn', `the ${who} was given focus while the app still thought the window was minimized; marking it restored`);
    win.restore();
    win.show();
  };
  win.on('focus', () => back('window'));
  win.webContents.on('focus', () => back('page'));
}

function showOnScreen(win) {
  win.unmaximize();
  let { x, y, width, height } = win.getBounds();
  const onScreen = () => screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return x < a.x + a.width && x + width > a.x && y < a.y + a.height && y + height > a.y;
  });
  if (x < -1000 || y < -1000 || !onScreen()) {
    const { workArea } = screen.getPrimaryDisplay();
    width = Math.min(1400, workArea.width);
    height = Math.min(900, workArea.height);
    win.setBounds({
      x: workArea.x + Math.round((workArea.width - width) / 2),
      y: workArea.y + Math.round((workArea.height - height) / 2),
      width,
      height,
    });
  }
  shownAt = Date.now();
  win.show();
}

const layoutFile = () =>
  path.join(app.getPath('userData'), 'layouts', crypto.createHash('sha1').update(root).digest('hex') + '.json');

async function open(folder) {
  const next = await fs.realpath(folder);
  await liveTests.stop();
  await quality.stop();
  await debug?.stop();
  await dap?.stop();
  reports.forget();
  ci.forget();
  await mcp?.forgetProject(); // what the old folder listed does not carry over
  terminal.killAll();
  root = next;
  trusted = !config.values['security.requireTrust'] || (await store.isTrusted(root));
  servers.setRoot(trusted && config.values['languageServers.enabled'] ? root : null);
  store.log('info', `opened a folder (${trusted ? 'trusted' : 'restricted'})`);
  store.addRecent(root).catch(() => {});
  let layout = null;
  try {
    layout = JSON.parse(await fs.readFile(layoutFile(), 'utf8'));
  } catch {}
  await mergeWorkspace();
  return { root, trusted, files: await project.list(root, trusted), layout, backups: await store.backups(root), settings: config };
}

// What quality analysis is told: administrator policy, then the repository's own file, then the
// person's settings. Without a folder, or without trust, only the settings count.
async function qualityResolved() {
  const repo = root && trusted ? await qualityConfig.readRepo(root) : { settings: {}, found: false, problems: [] };
  return { ...qualityConfig.resolve(config.values, config.locked, repo), repo };
}
const qualityOptions = async () => {
  const options = qualityConfig.toOptions((await qualityResolved()).values);
  // Tests set aside are kept where the team keeps its quality decisions.
  sharedDecisions = !!options.sharedDecisions;
  requireComment = !!options.requireComment;
  return options;
};
const who = () => os.userInfo().username;

const needTrust = () => {
  if (!trusted) throw new Error('Trust this folder to use this');
};

// "user:snippets/js.json" names a file of the person's own, kept beside their settings (not in the folder).
const USER_FILE = /^user:(snippets\/[\w.-]+\.(?:json|code-snippets)|settings\.json|keybindings\.json|logs\/main\.log)$/;
const USER_STARTS = {
  'settings.json': '{\n\t// Settings of Atelier. What is not here has its default; the Settings window shows every name.\n}\n',
  'keybindings.json': '[\n\t// Shortcuts that add to or change the defaults, as in VS Code:\n\t// { "key": "ctrl+shift+k", "command": "editor.deleteLine", "when": "editor" },\n\t// { "key": "ctrl+b", "command": "-view.sidebar" }\n]\n',
};
const userFile = (rel) => USER_FILE.exec(String(rel))?.[1] ?? null;

// The open folder's own settings (.vscode/settings.json), on top of the person's, except where policy has fixed one.
let workspace = {};
async function mergeWorkspace() {
  const base = await store.settings();
  workspace = root ? await workspaceSettings(root).catch(() => ({})) : {};
  for (const key of Object.keys(workspace)) if (base.locked.includes(key)) delete workspace[key];
  config = { ...base, values: { ...base.values, ...workspace }, workspace: Object.keys(workspace) };
}
// Settings were written (by the form or by hand): read them again and tell what depends on them.
async function applyConfig() {
  await mergeWorkspace();
  servers.setRoot(trusted && config.values['languageServers.enabled'] ? root : null);
  if (!config.values['tests.enabled']) await liveTests.stop();
  if (!config.values['quality.enabled']) await quality.stop();
  else quality.configure(await qualityOptions());
  if (!config.values['mcp.enabled']) await mcp?.dispose();
  return config;
}
const toPage = (channel, ...args) => { const page = BrowserWindow.getAllWindows()[0]?.webContents; if (page && !page.isDestroyed()) page.send(channel, ...args); };

// The person's own shortcut file, as a list ([] when there is none or it cannot be read).
async function readKeys() {
  const file = path.join(app.getPath('userData'), 'keybindings.json');
  try {
    const list = jsonc.parse(await fs.readFile(file, 'utf8'), []);
    return Array.isArray(list) ? { entries: list, error: null } : { entries: [], error: 'keybindings.json should hold a list' };
  } catch (err) {
    return err.code === 'ENOENT' ? { entries: [], error: null } : { entries: [], error: `keybindings.json: ${err.message.split('\n')[0]}` };
  }
}

const handlers = {
  // What the command line asks for: a folder, or a file (`file:12:5`, or --goto) whose folder is opened and which is shown, or --diff.
  'project:initial': async () => {
    const args = process.argv.slice(1);
    // In development the first argument that is not a flag is the app itself.
    if (!app.isPackaged) { const i = args.findIndex((a) => !a.startsWith('-')); if (i >= 0) args.splice(i, 1); }
    const want = cli.parse(args);
    const given = want.target ?? want.goto?.file ?? want.diff?.[0];
    if (!given) return null;
    const asGiven = path.resolve(given);
    let file = null;
    let place = want.goto;
    const stat = await fs.stat(asGiven).catch(() => null);
    if (stat) {
      if (stat.isDirectory()) place = null;
      else file = asGiven;
    } else if (want.target && place && (await fs.stat(path.resolve(place.file)).then((st) => st.isFile(), () => false))) {
      // "notes.txt:3" is a place unless a file really has that name.
      file = path.resolve(place.file);
    }
    const folder = file ? path.dirname(file) : asGiven;
    const opened = await open(folder);
    const rel = (p) => { const full = path.resolve(p); return full === root || full.startsWith(root + path.sep) ? path.relative(root, full) : null; };
    const diff = want.diff?.map(rel);
    return {
      ...opened,
      goto: file && rel(file) ? { path: rel(file), line: place?.line ?? 1, col: place?.col ?? 1 } : null,
      diff: diff && diff.every(Boolean) ? diff : null,
    };
  },
  // Things dropped on the window: whether each is a folder, and where it is in the open one.
  'drop:resolve': async (_e, paths) => {
    const out = [];
    for (const p of (Array.isArray(paths) ? paths : []).slice(0, 50)) {
      const full = path.resolve(String(p));
      const stat = await fs.stat(full).catch(() => null);
      if (!stat) continue;
      const inside = root && (full === root || full.startsWith(root + path.sep));
      out.push({ path: full, dir: stat.isDirectory(), rel: inside && full !== root ? path.relative(root, full) : null });
    }
    return out;
  },
  'project:open': (_e, folder) => open(path.resolve(folder)),
  'folders:home': () => app.getPath('home'),
  // Folders opened before that are still there.
  'folders:recent': async () => {
    const kept = [];
    for (const folder of await store.recent()) if ((await fs.stat(folder).catch(() => null))?.isDirectory()) kept.push(folder);
    return kept;
  },
  // Folder names only, for the picker.
  'folders:list': async (_e, typed) => {
    const dir = path.resolve(typed || app.getPath('home'));
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return { exists: false, parent: path.dirname(dir), dirs: [] };
    }
    const dirs = entries.filter((e) => e.isDirectory()).map((e) => ({ name: e.name, path: path.join(dir, e.name) }))
      .sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true }));
    return { exists: true, parent: dir === path.dirname(dir) ? null : path.dirname(dir), dirs };
  },
  'trust:grant': async () => {
    await store.trust(root);
    trusted = true;
    if (config.values['languageServers.enabled']) servers.setRoot(root);
  },
  'settings:get': () => config,
  'settings:save': async (_e, changes, resets) => {
    await store.saveSettings(changes, resets);
    return applyConfig();
  },
  'diagnostics:export': async () => {
    const report = await store.diagnostics({ app: app.getVersion(), ...process.versions, platform: process.platform });
    const file = path.join(app.getPath('home'), `atelier-diagnostics-${Date.now()}.json`);
    await fs.writeFile(file, JSON.stringify(report, null, 2), { mode: 0o600 });
    return file;
  },
  'file:list': () => project.list(root, trusted),
  // Replace in files. Only what the page chose is touched, and only if it still reads as it did.
  'file:replace': async (_e, query, options, replacement, targets, skip) => {
    if (!root) throw new Error('No folder is open');
    if (typeof query !== 'string' || typeof replacement !== 'string' || (targets !== null && !Array.isArray(targets)) || !Array.isArray(skip)) throw new Error('Not a valid replace');
    const entry = { time: new Date().toISOString(), user: who(), repository: root, operation: 'files:replace' };
    try {
      const result = await search.replace(root, query, { ...options, useGit: trusted }, replacement, targets, skip);
      lastReplace = { root, done: result.undo };
      const { undo, ...shown } = result;
      store.audit({ ...entry, details: [`${shown.count} matches in ${shown.files} files`], result: 'ok' });
      return shown;
    } catch (err) {
      store.audit({ ...entry, details: [], result: 'failed', error: err.message.slice(0, 200) });
      throw err;
    }
  },
  'file:undo-replace': async () => {
    if (!root || lastReplace?.root !== root) throw new Error('There is nothing to undo');
    const result = await edits.undo(root, lastReplace.done);
    lastReplace = null;
    store.audit({ time: new Date().toISOString(), user: who(), repository: root, operation: 'files:undo-replace', details: [`${result.restored.length} files`], result: 'ok' });
    return result;
  },
  'file:search': (_e, query, options) => (root ? search.search(root, query, { ...options, useGit: trusted }) : search.search(null, '')),
  'dir:entries': (_e, rel) => project.entries(root, rel),
  'file:status': () => (trusted ? project.status(root) : {}),
  'git:branch': () => (trusted ? project.branch(root) : ''),
  // Every git operation, by name, on the opened folder.
  'git:run': (_e, op, ...args) => (needTrust(), gitService(root, op, ...args)),
  // A clone needs no repository yet, only a folder to put it in; it never waits for a password.
  'git:clone': async (_e, url, parent, name) => {
    const entry = { time: new Date().toISOString(), user: who(), repository: String(parent), operation: 'clone', details: [String(url).replace(/\/\/[^@/\s]*@/, '//').slice(0, 200)] };
    try {
      const dest = await gitextra.clone(url, parent, name);
      store.audit({ ...entry, repository: dest, result: 'ok' });
      return dest;
    } catch (err) {
      store.audit({ ...entry, result: 'failed', error: err.message.split('\n')[0].slice(0, 200) });
      throw err;
    }
  },
  'git:audit': async () => (needTrust(), { file: store.auditFile(), entries: await store.auditEntries(root) }),
  // Into the home folder, so a patch never lands in the repository it came from.
  'git:save-patch': async (_e, id) => {
    needTrust();
    const patch = await gitService(root, 'patchOf', id);
    if (!patch.trim()) throw new Error('There are no changes to save');
    const file = path.join(app.getPath('home'), `${path.basename(root)}-${id ? id.slice(0, 7) : 'changes'}-${Date.now()}.patch`);
    await fs.writeFile(file, patch, { mode: 0o600 });
    return file;
  },
  'ai:available': () => ai.available(),
  'ai:ask': async (_e, task, ...args) => {
    needTrust();
    const provider = config.values['ai.provider'];
    store.audit({ time: new Date().toISOString(), user: os.userInfo().username, repository: root, operation: `ai:${task}`, details: [provider || 'off'], result: 'sent' });
    return ai.ask(root, provider, task, ...args);
  },
  'pulls:run': async (_e, op, ...args) => {
    needTrust();
    if (!config.values['integrations.enabled']) throw new Error('Pull request tools are turned off');
    if (!Object.hasOwn(pulls, op)) throw new Error('Unknown pull request action');
    const work = /** @type {Record<string, Function>} */ (/** @type {unknown} */ (pulls))[op];
    if (!['approve', 'create', 'comment'].includes(op)) return work(root, ...args);
    const entry = { time: new Date().toISOString(), user: os.userInfo().username, repository: root, operation: `pull-request:${op}`, details: op === 'approve' ? [String(args[0])] : op === 'comment' ? [String(args[0]), String(args[1]?.path ?? 'general')] : [args[0]?.from, args[0]?.to] };
    try {
      const result = await work(root, ...args);
      store.audit({ ...entry, result: 'ok' });
      return result;
    } catch (err) {
      store.audit({ ...entry, result: 'failed', error: err.message.slice(0, 200) });
      throw err;
    }
  },
  // Kept encrypted by the system's keyring; without one, only until the app closes.
  'pulls:connect': async (_e, user, token) => {
    needTrust();
    const at = await pulls.remote(root);
    if (!at) throw new Error('No GitHub, GitLab or Bitbucket remote here');
    const before = logins.get(at.host);
    logins.set(at.host, { user: String(user).trim(), token: String(token).trim() });
    try {
      await pulls.check(root);
    } catch (err) {
      if (before) logins.set(at.host, before);
      else logins.delete(at.host);
      throw err;
    }
    const kept = keyring();
    if (kept) await store.saveSecret(at.host, safeStorage.encryptString(JSON.stringify(logins.get(at.host))).toString('base64'));
    return { kept };
  },
  'pulls:disconnect': async () => {
    const at = await pulls.remote(root);
    if (!at) return;
    logins.delete(at.host);
    await store.saveSecret(at.host, null);
  },
  // Clusters do not depend on the opened folder, so neither does this.
  'kube:run': (_e, op, ...args) => kube.run(op, ...args),
  'db:run': (_e, op, ...args) => databases.run(op, ...args),
  'mcp:run': (_e, op, ...args) => mcp.run(op, ...args),
  'wiki:run': (_e, op, ...args) => wiki.run(op, ...args),
  'agents:run': async (_e, op, ...args) => {
    if(['preview','attachment','exportAttachment'].includes(op)){
      const {nativeImage,dialog}=require('electron');
      const base=root;
      const asset=await agents.run('attachment',args[0]);
      if(!trusted||root!==base)throw Error('Project changed');
      const bytes=Buffer.from(asset.data);
      if(op==='exportAttachment'){
        const dest=await dialog.showSaveDialog(BrowserWindow.fromWebContents(_e.sender),{defaultPath:asset.name});
        if(!dest.canceled && dest.filePath)await fs.writeFile(dest.filePath,bytes);
        return !dest.canceled;
      }
      if(!asset.mime.startsWith('image/'))throw Error('Save a copy to open this document');
      if(op==='preview'){
        const image=nativeImage.createFromBuffer(bytes);
        if(!image.isEmpty()){
          const {width,height}=image.getSize();
          if(width>480||height>340)return image.resize(width/height>480/340?{width:480}:{height:340}).toDataURL();
        }
      }
      return 'data:'+asset.mime+';base64,'+bytes.toString('base64');
    }
    if (op==='taskSessions'||op==='runTask'||op==='openPersona') {
      const base=root;
      const allowed=()=>base && base===root && trusted && config.values['agents.enabled']!==false;
      if(!allowed()) throw Error('Open a trusted project with Agents enabled');
      const active=()=>{
        for(const [key,s] of taskSessions) if(!terminal.has(s.terminal)) taskSessions.delete(key);
        return [...taskSessions.values()].filter(s=>s.base===base).map(({id,agent,terminal,kind})=>({id,agent,terminal,kind}));
      };
      if(op==='taskSessions')return active();
      const [id,version,agent,cols,rows,message]=args;
      const canLaunch=()=>allowed() && config.values['terminal.enabled'] && !config.policyError && !config.locked.includes('ai.provider');
      if(!canLaunch())throw Error('Agent terminal access is disabled');
      const roster=await agents.readRoster();
      if(!canLaunch())throw Error('Project changed');
      const general=op==='openPersona';
      const request=message!==undefined;
      if(request&&(!general||!Number.isSafeInteger(message)||message<1))throw Error('Invalid message');
      const person=roster.agents.find(a=>a.id===agent);
      if(general){
        if(id!==null||!person?.persona||person.command||person.kind!==version||!['codex','claude','cursor'].includes(person.kind))throw Error('Refresh the agent roster');
        const cli=await require('./agents').findCli(person.kind==='cursor'?'cursor-agent':person.kind);
        if(!cli||!path.isAbsolute(cli))throw Error('CLI unavailable');
      }else{
        const board=await agents.run('factory',{action:'board'});
        require('./taskbrief').brief(board,person,id,version);
      }
      if(!canLaunch())throw Error('Project changed');
      const key=JSON.stringify([base,request?'message:'+message:general?agent:id]);
      const current=active();
      if(request?taskSessions.has(key):current.some(s=>general?s.agent===agent:s.id===id))throw Error('This item already has an open agent terminal');
      const node=require('./agents').find('node');
      if(!node||!path.isAbsolute(node))throw Error('Node.js is unavailable on PATH');

      const send=(channel,...values)=>!_e.sender.isDestroyed()&&_e.sender.send(channel,...values);
      const started=terminal.create(base,cols,rows,(n,d)=>send('term:data',n,d),n=>{
        if(taskSessions.get(key)?.terminal===n)taskSessions.delete(key);
        send('term:exit',n);
      },{file:node,args:[path.resolve(__dirname,'../../bin/atelier-persona.js'),agent,...(request?['--message',String(message)]:general?[]:[String(id),String(version)])],title:request?person.name+' · Chat #'+message:general?person.name+' · '+person.kind:'ACF-'+id+' · '+person.name});
      taskSessions.set(key,{id,agent,base,kind:person.kind,terminal:started.id});
      return started;
    }
    if (op==='journal') {
      if (!trusted || !root || config.values['wiki.enabled']===false || config.values['agents.enabled']===false) throw Error('Open a trusted project with Wiki and Agents enabled');
      const info=require('./agentmail').mail(root,[],'journal',{enabled:args[0]});
      if (info.enabled && args[0]!==undefined) return {...info,path:await factoryJournal.run(true)};
      return info;
    }
    return agents.run(op,...args);
  },
  'parlament:run': (_e, op, ...args) => parlament.run(op, ...args),
  // A coding agent, started in a terminal of its own in the project, to carry out a decision that a person has accepted.
  'parlament:terminal': async (e, id, agent, cols, rows) => {
    if (!config.values['terminal.enabled']) throw new Error('The terminal is turned off');
    const given = await parlament.run('handoff', id, agent);
    const send = (channel, ...args) => !e.sender.isDestroyed() && e.sender.send(channel, ...args);
    const started = terminal.create(root, cols, rows, (n, data) => send('term:data', n, data), (n) => send('term:exit', n), { title: given.title });
    terminal.write(started.id, `${given.command}\r`);
    return { ...started, file: given.file };
  },
  'db:audit': async (_e, name) => ({ file: store.auditFile(), entries: await store.auditEntries(`database:${name}`) }),
  'kube:audit': async (_e, context) => ({ file: store.auditFile(), entries: await store.auditEntries(`cluster:${context}`) }),
  'kube:diagnose': async (_e, context, namespace, name) => {
    const provider = config.values['ai.provider'];
    if (!provider) throw new Error('AI is turned off');
    const evidence = await kube.run('evidence', context, namespace, name);
    store.audit({ time: new Date().toISOString(), user: os.userInfo().username, repository: `cluster:${context}`, operation: 'ai:diagnose', details: [provider, namespace, name], result: 'sent' });
    return ai.diagnose(provider, evidence);
  },
  // Discarding a new file moves it to the trash, so it can be recovered.
  'git:discard': async (_e, rel, untracked) => {
    needTrust();
    if (untracked) await shell.trashItem(await project.target(root, rel));
    else await gitService(root, 'restore', rel);
  },
  'lsp:open': (_e, rel, text) => trusted && servers.open(rel, text),
  'lsp:change': (_e, rel, text) => servers.change(rel, text),
  'lsp:close': (_e, rel) => servers.close(rel),
  'lsp:request': (_e, rel, method, args) => servers.request(rel, method, args),
  // Whether a server exists for a file, and what to install when it is missing.
  'lsp:status': (_e, rel) => servers.status(String(rel)),
  // Edits a language server asked for, in files that are not open in an editor. All or nothing.
  'edits:apply': async (_e, files) => {
    needTrust();
    const entry = { time: new Date().toISOString(), user: who(), repository: root, operation: 'edits:apply' };
    try {
      const done = await edits.editFiles(root, files);
      store.audit({ ...entry, details: [`${done.length} file${done.length === 1 ? '' : 's'}`], result: 'ok' });
      return done.length;
    } catch (err) {
      store.audit({ ...entry, details: [], result: 'failed', error: err.message.slice(0, 200) });
      throw err;
    }
  },
  'file:create': (_e, rel, isDir, text) => project.create(root, rel, isDir, text),
  // A drawing exported from a diagram, saved beside it.
  'file:export': (_e, rel, data, base64) => project.exportFile(root, rel, data, base64 === true),
  'file:rename': (_e, from, to) => project.rename(root, from, to),
  // What the language server wants changed before a file is renamed, such as the imports of it.
  'lsp:rename-files': async (_e, from, to) => (needTrust(), servers.willRename(String(from), String(to))),
  'file:copy': (_e, from, to) => project.copy(root, from, to),
  'file:move': (_e, from, to) => project.move(root, from, to),
  // Shows a file in the system's file manager.
  'file:reveal': async (_e, rel) => shell.showItemInFolder(await project.target(root, rel).catch(() => path.join(root, rel))),
  // Running tests runs the project's code, so it needs trust and a person starting it.
  'tests:start': async () => {
    needTrust();
    if (!config.values['tests.enabled']) throw new Error('Live tests are turned off');
    store.audit({ time: new Date().toISOString(), user: os.userInfo().username, repository: root, operation: 'tests:start', details: [], result: 'ok' });
    await qualityOptions();
    await held.ensure();
    await liveTests.start(root, { retries: Math.min(3, Math.max(0, config.values['tests.retries'])), sharedDecisions, timeout: Math.min(600, Math.max(5, config.values['tests.timeoutSeconds'])) * 1000, exclude: config.values['tests.exclude'], goTags: config.values['tests.goTags'],
      integrationTimeout: Math.min(3600, Math.max(30, config.values['tests.integrationTimeoutSeconds'])) * 1000,
      integrationTags: config.values['tests.integrationTags'].length ? config.values['tests.integrationTags'] : undefined,
      integrationPatterns: config.values['tests.integrationPatterns'].length ? config.values['tests.integrationPatterns'] : undefined });
  },
  // Integration tests may start databases or reach services, so they only run when someone asks.
  'tests:run-integration': (_e, ids) => {
    needTrust();
    const count = liveTests.runIntegration(Array.isArray(ids) ? ids.map(String) : undefined);
    store.audit({ time: new Date().toISOString(), user: os.userInfo().username, repository: root, operation: 'tests:run-integration', details: [`${count} test group${count === 1 ? '' : 's'}`], result: 'ok' });
    return count;
  },
  // The tests the window lists, a page at a time, from live results or from reports other tools wrote.
  'tests:query': async (_e, params) => {
    await held.ensure();
    if (params?.source !== 'ci') return liveTests.query(params ?? {});
    if (trusted) await ci.refresh();
    return { ...queryTests(ci.rows(held.current()), params, ci.unitInfo()), notRun: [] };
  },
  'tests:inspect': async (_e, key, source) => {
    await held.ensure();
    if (source !== 'ci') return liveTests.inspect(key);
    const entry = ci.entry(key);
    const row = entry && ci.rows(held.current()).find((r) => r.key === key);
    if (!row) return null;
    const unit = ci.unit(entry.unit);
    return { ...row, message: entry.message, at: null, output: entry.output || unit?.output || '', note: null, attempts: 1, firstFailure: '', history: [], signals: {}, command: '', covers: [], unitMs: unit?.ms ?? 0, noCoverage: true, ran: new Date(unit?.written ?? Date.now()).toISOString() };
  },
  'tests:ci': async (_e, force) => {
    needTrust();
    await held.ensure();
    await ci.refresh(!!force);
    return { sources: ci.current().sources, summary: ci.summary(held.current()), enabled: config.values['tests.readReports'] };
  },
  // Running chosen files, or the ones that failed. Asking for integration tests by name is the request they wait for.
  'tests:run': (_e, request) => {
    needTrust();
    const ids = Array.isArray(request?.ids) ? request.ids.slice(0, 500).map(String) : undefined;
    const count = liveTests.run({ ids, failed: !!request?.failed });
    store.audit({ time: new Date().toISOString(), user: who(), repository: root, operation: 'tests:run', details: [request?.failed ? 'failed' : `${count} test file${count === 1 ? '' : 's'}`], result: 'ok' });
    return count;
  },
  'tests:cancel': (_e, ids) => liveTests.cancel(Array.isArray(ids) ? ids.map(String) : undefined),
  // Setting a test aside keeps it running and reported; it is recorded with a reason, who, and an end date.
  'tests:quarantine': async (_e, items) => {
    needTrust();
    if (!Array.isArray(items) || !items.length || items.length > 200) throw new Error('Choose between 1 and 200 tests');
    await qualityOptions();
    const n = await held.add(items.map((i) => ({ key: i?.key, name: i?.name, unit: i?.unit, file: i?.file, reason: i?.reason, comment: i?.comment, days: i?.days })), who());
    store.audit({ time: new Date().toISOString(), user: who(), repository: root, operation: 'tests:quarantine', details: [`${n} test${n === 1 ? '' : 's'}`, String(items[0]?.reason), String(items[0]?.comment ?? '').slice(0, 200)], result: 'ok' });
    liveTests.touch();
    quality.refreshed();
    return n;
  },
  'tests:release': async (_e, keys) => {
    needTrust();
    if (!Array.isArray(keys) || keys.length > 2000) throw new Error('Choose the tests to count again');
    await qualityOptions();
    const n = await held.remove(keys.map(String));
    store.audit({ time: new Date().toISOString(), user: who(), repository: root, operation: 'tests:release', details: [`${n} test${n === 1 ? '' : 's'}`], result: 'ok' });
    liveTests.touch();
    quality.refreshed();
    return n;
  },
  // Into the home folder, like a quality report, so a file never lands in the repository it describes.
  'tests:junit': async () => {
    needTrust();
    const xml = liveTests.junit(path.basename(root));
    if (xml === null) throw new Error('Start live tests first');
    const file = path.join(app.getPath('home'), `${path.basename(root)}-tests-${Date.now()}.xml`);
    await fs.writeFile(file, xml, { mode: 0o600 });
    store.audit({ time: new Date().toISOString(), user: who(), repository: root, operation: 'tests:junit', details: [path.basename(file)], result: 'ok' });
    return file;
  },
  'quality:reports': async () => (needTrust(), reports.refresh(true), reports.current().sources),
  'tests:stop': () => liveTests.stop(),
  'tests:run-all': () => liveTests.runAll(),
  'tests:pause': (_e, paused) => liveTests.pause(paused),
  'tests:update': (_e, forRoot, rel, text) => forRoot === root && liveTests.update(rel, text),
  'tests:state': () => liveTests.state(),
  // Quality reads files and git only, but still waits for a trusted folder.
  'quality:start': async () => {
    needTrust();
    if (!config.values['quality.enabled']) throw new Error('Quality analysis is turned off');
    await quality.start(root, await qualityOptions());
  },
  'quality:stop': () => quality.stop(),
  'quality:rescan': () => quality.rescan(),
  'quality:update': (_e, forRoot, rel, text) => forRoot === root && quality.update(rel, text),
  'quality:rules': () => quality.rules(),
  // A decision closes issues with a reason and a comment; the audit log keeps who and why.
  'quality:decide': (_e, fps, decision) => (needTrust(), quality.decide(fps, decision, os.userInfo().username)),
  'quality:reopen': (_e, fps) => (needTrust(), quality.reopen(fps, os.userInfo().username)),
  // Where each setting comes from, and what the repository's own file said.
  'quality:config': async () => {
    const r = await qualityResolved();
    return { values: r.values, source: r.source, repo: { found: r.repo.found, problems: r.repo.problems, file: qualityConfig.FILE } };
  },
  // Share the current settings with the team, as a file in the repository to commit.
  'quality:save-config': async (_e, changes) => {
    needTrust();
    const wanted = Object.fromEntries(qualityConfig.SPEC.map(([, key]) => [key, changes?.[key] ?? config.values[key]]));
    const merged = qualityConfig.resolve({ ...config.values, ...wanted }, config.locked, { settings: {} });
    await qualityConfig.writeRepo(root, merged.values);
    store.audit({ time: new Date().toISOString(), user: os.userInfo().username, repository: root, operation: 'quality:save-config', details: [qualityConfig.FILE], result: 'ok' });
    quality.configure(await qualityOptions());
    return qualityConfig.FILE;
  },
  // Into the home folder, like a patch, so a report never lands in the repository it describes.
  'quality:report': async (_e, format) => {
    needTrust();
    if (!['sarif', 'csv', 'html'].includes(format)) throw new Error('Unknown report format');
    const body = quality.report(format);
    if (body === null) throw new Error('Analyze the folder first, and wait for it to finish');
    const file = path.join(app.getPath('home'), `${path.basename(root)}-quality-${Date.now()}.${format}`);
    await fs.writeFile(file, body, { mode: 0o600 });
    store.audit({ time: new Date().toISOString(), user: os.userInfo().username, repository: root, operation: 'quality:report', details: [path.basename(file)], result: 'ok' });
    return file;
  },
  // Trash only: if the system cannot trash it, the file stays.
  'file:trash': async (_e, rel) => shell.trashItem(await project.target(root, rel)),
  'path:copy': (_e, rel, absolute) => clipboard.writeText(absolute ? path.join(root, rel) : rel),
  // "user:snippets/js.json" is a file of the person's own, outside the folder; nothing else outside it is reachable.
  'file:read': async (_e, rel, enc) => {
    const own = userFile(rel);
    if (own && USER_STARTS[own]) await fs.writeFile(path.join(app.getPath('userData'), own), USER_STARTS[own], { flag: 'wx', mode: 0o600 }).catch((err) => { if (err.code !== 'EEXIST') throw err; });
    return project.read(own ? app.getPath('userData') : root, own ?? rel, { detect: true, encoding: typeof enc === 'string' ? enc : undefined, fallback: config.values['files.encoding'], limit: project.EDITOR_BYTES });
  },
  'file:write': async (_e, rel, text, mtime, enc) => {
    const own = userFile(rel);
    if (!own) {
      // What the file held before this save is kept too, the first time, so there is something to go back to.
      const keep = config.values['workbench.localHistory'] !== false;
      const before = keep ? await project.read(root, rel).then((f) => f.text, () => null) : null;
      const result = await project.write(root, rel, text, mtime, typeof enc === 'string' ? enc : undefined);
      if (keep && !result.conflict) {
        if (before !== null) await localHistory.record(root, rel, before, Date.now() - 1).catch(() => {});
        await localHistory.record(root, rel, text).catch(() => {});
      }
      // A change to the folder's own settings takes effect at once.
      if (rel === '.vscode/settings.json' || rel === '.atelier/settings.json') { await applyConfig(); toPage('settings:changed', config); }
      return result;
    }
    if (own.startsWith('logs/')) throw new Error('The log is read-only');
    // The person's own settings and shortcuts must be readable before they are kept, and take effect at once.
    let note;
    if (own === 'settings.json') {
      const found = checkSettings(text);
      if (found.error) throw new Error(`settings.json is not valid: ${found.error}`);
      const bits = [found.ignored.length && `not settings: ${found.ignored.join(', ')}`, found.invalid.length && `wrong kind of value: ${found.invalid.join(', ')}`].filter(Boolean);
      note = bits.length ? `Saved, but some entries are ignored (${bits.join('; ')})` : undefined;
    } else if (own === 'keybindings.json') {
      if (config.locked.includes('keybindings')) throw new Error('Keyboard shortcuts are set by your organisation');
      let list;
      try { list = jsonc.parse(text, []); } catch (err) { throw new Error(`keybindings.json is not valid: ${err.message}`); }
      if (!Array.isArray(list)) throw new Error('keybindings.json should hold a list, [ ... ]');
    }
    const result = await project.write(app.getPath('userData'), own, text, mtime);
    if (own === 'settings.json') {
      await applyConfig();
      toPage('settings:changed', config);
    } else if (own === 'keybindings.json') toPage('keys:changed');
    return note ? { ...result, note } : result;
  },
  // The person's own shortcut file, as a list ([] when there is none or it cannot be read).
  // Settings, shortcuts and snippets as one file in the home folder, and back (what Settings Sync does, by file).
  'profile:export': async () => {
    const dir = app.getPath('userData');
    const user = cleanSettings(jsonc.parse(await fs.readFile(path.join(dir, 'settings.json'), 'utf8').catch(() => '{}'), {}));
    /** @type {Record<string, string>} */
    const snips = {};
    for (const name of await fs.readdir(path.join(dir, 'snippets')).catch(() => [])) {
      if (!profile.SNIPPET_NAME.test(name)) continue;
      const text = await fs.readFile(path.join(dir, 'snippets', name), 'utf8').catch(() => null);
      if (text !== null && text.length <= 512 * 1024) snips[name] = text;
    }
    const out = path.join(app.getPath('home'), `atelier-profile-${new Date().toISOString().slice(0, 10)}.json`);
    await fs.writeFile(out, profile.bundle({ settings: user, keybindings: (await readKeys()).entries, snippets: snips, app: app.getVersion() }), { mode: 0o600 });
    return out;
  },
  'profile:import': async (_e, file) => {
    const target = path.resolve(String(file));
    if (!target.startsWith(`${app.getPath('home')}${path.sep}`) || !target.endsWith('.json')) throw new Error('Choose a .json file in your home folder');
    const found = profile.read(await fs.readFile(target, 'utf8'), cleanSettings);
    const dir = app.getPath('userData');
    if (Object.keys(found.settings).length) await store.saveSettings(found.settings);
    if (found.keybindings.length && !config.locked.includes('keybindings')) await writeAtomic(path.join(dir, 'keybindings.json'), `${JSON.stringify(found.keybindings, null, 2)}\n`, 0o600);
    if (Object.keys(found.snippets).length) {
      await fs.mkdir(path.join(dir, 'snippets'), { recursive: true });
      for (const [name, text] of Object.entries(found.snippets)) await writeAtomic(path.join(dir, 'snippets', name), text, 0o600);
    }
    await applyConfig();
    toPage('settings:changed', config);
    toPage('keys:changed');
    return { settings: Object.keys(found.settings).length, keybindings: found.keybindings.length, snippets: Object.keys(found.snippets).length, problems: found.problems };
  },
  'keys:get': async () => readKeys(),
  // Earlier saves of a file, newest first, and the text of one of them.
  'history:list': (_e, rel) => localHistory.list(root, String(rel)),
  'history:read': (_e, rel, id) => localHistory.read(root, String(rel), String(id)),
  // A file the editor cannot show, opened by the system's own program for it.
  'file:open-external': async (_e, rel) => { const err = await shell.openPath(await project.resolve(root, rel)); if (err) throw new Error(err); },
  // Colour themes the person added, in VS Code's format, kept beside the settings.
  'themes:load': () => themes.load(path.join(app.getPath('userData'), 'themes')),
  'themes:add': async (_e, file) => {
    const source = path.resolve(String(file));
    if (!source.startsWith(`${app.getPath('home')}${path.sep}`)) throw new Error('Choose a theme file in your home folder');
    return themes.add(path.join(app.getPath('userData'), 'themes'), source);
  },
  'themes:dir': () => path.join(app.getPath('userData'), 'themes'),
  // The window itself: full screen, the developer tools, and what the app is made of.
  'window:fullscreen': (_e, on) => { const win = BrowserWindow.getAllWindows()[0]; if (!win) return false; win.setFullScreen(typeof on === 'boolean' ? on : !win.isFullScreen()); return win.isFullScreen(); },
  'devtools:toggle': () => { const page = BrowserWindow.getAllWindows()[0]?.webContents; if (page) page.toggleDevTools(); },
  'app:about': () => ({ app: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node, v8: process.versions.v8, platform: `${process.platform} ${process.arch}`, data: app.getPath('userData') }),
  'keys:set': async (_e, entries) => {
    if (config.locked.includes('keybindings')) throw new Error('Keyboard shortcuts are set by your organisation');
    if (!Array.isArray(entries) || !entries.every((x) => x && typeof x.key === 'string' && typeof x.command === 'string' && (x.when === undefined || typeof x.when === 'string'))) throw new Error('Not a list of shortcuts');
    const clean = entries.map(({ key, command, when }) => ({ key, command, ...(when ? { when } : {}) }));
    await writeAtomic(path.join(app.getPath('userData'), 'keybindings.json'), `${JSON.stringify(clean, null, 2)}\n`, 0o600);
    return clean;
  },
  'snippets:load': () => snippets.load({ userDir: path.join(app.getPath('userData'), 'snippets'), root }),
  // Makes the person's snippets file for a language when it is new, and says what to open.
  'snippets:open': async (_e, language) => {
    const name = snippets.fileName(language);
    const dir = path.join(app.getPath('userData'), 'snippets');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, name), snippets.template(name.endsWith('.json') ? name.slice(0, -5) : ''), { flag: 'wx', mode: 0o600 }).catch((err) => { if (err.code !== 'EEXIST') throw err; });
    return `user:snippets/${name}`;
  },
  'file:encodings': () => encoding.list(),
  'file:mtime': (_e, rel) => { const own = userFile(rel); return project.mtime(own ? app.getPath('userData') : root, own ?? rel); },
  'file:image': (_e, rel) => project.image(root, rel),
  'backup:save': (_e, forRoot, rel, text, mtime) => forRoot === root && store.backup(root, rel, text, mtime),
  'backup:clear': (_e, forRoot, rel) => forRoot === root && store.clearBackup(root, rel),
  'layout:save': async (_e, forRoot, layout) => {
    if (forRoot !== root) return;
    await fs.mkdir(path.dirname(layoutFile()), { recursive: true });
    await writeAtomic(layoutFile(), JSON.stringify(layout));
  },
  // options: { profile } names a shell (one the system lists, or a terminal.profiles entry), { cwd } a folder inside the open one.
  'term:create': async (e, cols, rows, options) => {
    if (!config.values['terminal.enabled']) throw new Error('The terminal is turned off');
    if (root) needTrust();
    const send = (channel, ...args) => !e.sender.isDestroyed() && e.sender.send(channel, ...args);
    const want = String(options?.profile || config.values['terminal.defaultProfile'] || '');
    const shell = shells.pick(want, config.values['terminal.profiles'], shells.detect());
    if (want && !shell) throw new Error(`There is no terminal profile called "${want}"`);
    let cwd = root;
    if (options?.cwd && root) {
      cwd = await project.resolve(root, String(options.cwd));
      if (!(await fs.stat(cwd)).isDirectory()) cwd = path.dirname(cwd);
    }
    return terminal.create(cwd, cols, rows, (id, data) => send('term:data', id, data), (id) => send('term:exit', id), shell ? { file: shell.file, args: shell.args, title: shell.name } : undefined, shells.parseEnv(config.values['terminal.env']));
  },
  // The shells to choose from: the system's, and the person's own.
  'terminal:profiles': () => ({
    shells: shells.detect(),
    own: (config.values['terminal.profiles'] ?? []).map(shells.parseProfile).filter(Boolean),
    default: config.values['terminal.defaultProfile'],
  }),
  // Debugging a Node program: the page asks for steps and values, and gets events as it moves.
  'debug:run': async (_e, op, ...args) => {
    if (!config.values['debugger.enabled']) throw new Error('Debugging is turned off');
    needTrust();
    if (!['start', 'stop', 'resume', 'pause', 'stepOver', 'stepInto', 'stepOut', 'breakpoints', 'scopes', 'properties', 'evaluate', 'setValue', 'exceptions', 'configurations', 'createLaunch'].includes(op)) throw new Error('Unknown debugger step');
    // The Node debugger and the adapter one share the page's Debug window; whichever is running takes the steps.
    const adapterList = adapters.adaptersFrom(config.values['debugger.adapters']);
    const active = dap.running ? dap : debug;
    if (op === 'configurations') {
      const { configurations, problems } = await launch.read(root, new Set(adapterList.keys()));
      return { configurations: configurations.map(({ name, request }) => ({ name, request })), problems };
    }
    if (op === 'createLaunch') return launch.ensure(root);
    if (op === 'start') {
      // The page names a configuration; what it runs comes from launch.json here, never from the page.
      const { configuration, port, file, args: programArgs, breakpoints, exceptions, stopOnEntry } = args[0] ?? {};
      if (debug.running || dap.running) throw new Error('A program is already being debugged; stop it first');
      const common = { breakpoints, exceptions };
      const audit = (what) => store.audit({ time: new Date().toISOString(), user: who(), repository: root, operation: 'debug:start', details: [what.slice(0, 200)], result: 'ok' });
      if (typeof configuration === 'string') {
        const found = (await launch.read(root, new Set(adapterList.keys()))).configurations.find((c) => c.name === configuration);
        if (!found) throw new Error('That configuration is no longer in launch.json');
        audit(`${found.request} ${found.name} (${found.type})`);
        if (found.type !== 'node') {
          // Another language: the adapter is the one the settings name for its type, never one a project picks.
          const adapter = adapterList.get(found.type);
          if (!adapter) throw new Error(`There is no debug adapter for ${found.type}; add one to the debugger.adapters setting`);
          const c = launch.resolve(found, { root, file: typeof file === 'string' ? file : '' });
          return dap.start(root, { ...common, type: found.type, adapter, request: found.request, program: c.program, args: c.args, cwd: c.cwd || '.', env: c.env, extra: { ...(adapter.defaults ?? {}), ...(c.extra ?? {}) }, stopOnEntry: c.stopOnEntry, label: found.request === 'attach' ? `${found.type} (attached)` : c.program });
        }
        if (found.request === 'attach') return debug.attach(root, { ...common, port: found.port });
        const c = launch.resolve(found, { root, file: typeof file === 'string' ? file : '' });
        return debug.start(root, { ...common, file: c.program, args: c.args, cwd: c.cwd || '.', env: c.env, runtimeExecutable: c.runtimeExecutable, runtimeArgs: c.runtimeArgs, stopOnEntry: c.stopOnEntry, skipFiles: c.skipFiles });
      }
      if (port !== undefined) {
        audit(`attach port ${port}`);
        return debug.attach(root, { ...common, port: Number(port) });
      }
      const kind = adapters.typeOfFile(file);
      if (kind && adapterList.has(kind)) {
        audit(`${String(file)} (${kind})`);
        const adapter = adapterList.get(kind);
        return dap.start(root, { ...common, type: kind, adapter, program: file, args: programArgs, cwd: '.', extra: { ...(adapter.defaults ?? {}) }, stopOnEntry, label: file });
      }
      audit(String(file));
      return debug.start(root, { ...common, file, args: programArgs, stopOnEntry });
    }
    // What the page evaluates for itself (hovering, watches) is not logged each time; what a person types is.
    if ((op === 'evaluate' && !args[3]) || op === 'setValue') store.audit({ time: new Date().toISOString(), user: who(), repository: root, operation: `debug:${op}`, details: [`${String(op === 'evaluate' ? args[1] : args[0]?.expression).length} characters`], result: 'ok' });
    return active[op](...args);
  },
  // Tasks are named by the page and looked up here, so the page can never send a command to run.
  'tasks:list': async () => {
    needTrust();
    if (!config.values['tasks.enabled']) return { tasks: [], problems: ['Tasks are turned off by settings or policy'] };
    const found = await tasks.discover(root);
    return { tasks: found.tasks.map(tasks.publicOf), problems: found.problems };
  },
  // The tasks file VS Code writes; made with a starting set of tasks when there is none.
  'tasks:file': () => {
    needTrust();
    return tasks.ensure(root);
  },
  'task:run': async (e, id, cols, rows, context) => {
    if (!config.values['tasks.enabled']) throw new Error('Tasks are turned off');
    if (!config.values['terminal.enabled']) throw new Error('The terminal is turned off');
    needTrust();
    const listing = await tasks.discover(root);
    const found = listing.tasks.find((t) => t.id === id);
    if (!found) throw new Error('That task is no longer listed');
    // The page says which file is in front (for ${file} and the like); it is used as a name, inside the folder, and nothing else.
    const file = typeof context?.file === 'string' && context.file ? path.relative(root, await project.resolve(root, context.file)).split(path.sep).join('/') : '';
    const planned = found.source === 'vscode' || found.dependsOn?.length
      ? await tasks.plan(listing.tasks, found, { root, file })
      : { cwd: found.cwd ? await project.resolve(root, found.cwd) : root, command: found.command, matchers: [], steps: [found.label] };
    store.audit({ time: new Date().toISOString(), user: who(), repository: root, operation: 'tasks:run', details: [found.source, found.label, ...planned.steps.slice(0, -1).map((s) => `after ${s}`)], result: 'ok' });
    const send = (channel, ...args) => !e.sender.isDestroyed() && e.sender.send(channel, ...args);
    const started = terminal.create(planned.cwd, cols, rows, (n, data) => send('term:data', n, data), (n) => send('term:exit', n), { title: found.label });
    terminal.write(started.id, `${planned.command}\r`);
    return { ...started, matchers: planned.matchers, command: planned.command };
  },
  'term:write': (_e, id, data) => terminal.write(id, data),
  'term:ack': (_e, id, length) => terminal.ack(id, Number(length) || 0),
  'term:resize': (_e, id, cols, rows) => terminal.resize(id, cols, rows),
  'term:kill': (_e, id) => terminal.kill(id),
  'term:busy': (_e, id) => (id === undefined ? terminal.busyCount() : terminal.busy(id)),
  'window:minimize': (e, how) => {
    // A window that appeared a moment ago is not one anybody means to hide. Minimized, it looks like a frozen app, and under
    // WSLg it can be hard to bring back. So the first seconds are ignored, and the log says how the request came.
    const age = Date.now() - shownAt;
    store.log('info', `the page asked to minimize the window ${Math.round(age / 1000)} s after it appeared (${JSON.stringify(how ?? {})})${age < 10000 ? ': ignored' : ''}`);
    if (age < 10000) return;
    askedToMinimizeAt = Date.now();
    BrowserWindow.fromWebContents(e.sender).minimize();
  },
  'window:maximize': (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  },
  'window:close': (e) => BrowserWindow.fromWebContents(e.sender).close(),
  'window:close-confirmed': (e) => {
    closeConfirmed = true;
    BrowserWindow.fromWebContents(e.sender).close();
  },
  'clipboard:write': (_e, text) => clipboard.writeText(text),
  'clipboard:read': () => clipboard.readText(),
  'app:dirty': (_e, value) => {
    dirty = value;
  },
};

// Previews get no camera, microphone or other permissions, no downloads, and only allowed sites.
function guardPreviews() {
  const preview = session.fromPartition('persist:preview');
  preview.setPermissionRequestHandler((_wc, _permission, done) => done(false));
  preview.setPermissionCheckHandler(() => false);
  preview.on('will-download', (event) => event.preventDefault());
  preview.webRequest.onBeforeRequest((details, done) => {
    const page = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame';
    const cancel = page && !hostAllowed(details.url, config.values['browser.allowedHosts']);
    if (cancel) store.log('info', 'blocked a page outside browser.allowedHosts');
    done({ cancel });
  });
}

// Pages in browser cards are untrusted: no preload, no Node, web addresses only.
const isWeb = (url) => /^(https?:|about:blank$)/.test(url);

// Thin scrollbars in previews too. As a user style sheet, a page's own scrollbar styling wins.
const PREVIEW_CSS = `::-webkit-scrollbar { width: 10px; height: 10px; }
::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; }
::-webkit-scrollbar-thumb { background: #79797988; }`;

app.on('web-contents-created', (_e, contents) => {
  contents.on('will-attach-webview', (event, prefs, params) => {
    delete prefs.preload;
    prefs.nodeIntegration = false;
    prefs.contextIsolation = true;
    prefs.sandbox = true;
    if (!isWeb(params.src)) event.preventDefault();
  });
  const guest = contents.getType() === 'webview';
  if (guest) contents.on('dom-ready', () => contents.insertCSS(PREVIEW_CSS, { cssOrigin: 'user' }));
  contents.on('will-navigate', (event, url) => {
    if (!guest || !isWeb(url)) event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (guest && isWeb(url)) contents.loadURL(url);
    return { action: 'deny' };
  });
});

app.whenReady().then(async () => {
  // The environment variable is for tests; an installed app reads only the system policy file.
  const policyFile = (!app.isPackaged && process.env.ATELIER_POLICY)
    || (process.platform === 'win32' ? path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'Atelier', 'policy.json') : '/etc/atelier/policy.json');
  // Before the window opens, so its saved sizes are in place too.
  const oldData = ['canvas-editor', 'Canvas Editor'].map((n) => path.join(app.getPath('appData'), n));
  // Not for a data folder chosen on the command line, as the tests do.
  const usual = path.dirname(app.getPath('userData')) === app.getPath('appData');
  const adopted = usual && (await adopt(oldData, app.getPath('userData')).catch(() => false));
  store = createStore(app.getPath('userData'), policyFile);
  localHistory = createHistory(path.join(app.getPath('userData'), 'history'));
  if (adopted) store.log('info', 'copied saved data from the earlier name');
  config = await store.settings();
  if (config.policyError) store.log('error', config.policyError);
  gitService = createGitService({ audit: (entry) => store.audit(entry), rules: () => config.values['git.protectedBranches'] });
  // net.fetch follows the system's proxy settings. The other address is for tests only.
  pulls = createPulls({ fetch: /** @type {any} */ (net.fetch), credentials: login, hosts: () => config.values['integrations.hosts'], apiBase: app.isPackaged ? undefined : process.env.ATELIER_API });
  const toPage = (channel, ...args) => { const page = BrowserWindow.getAllWindows()[0]?.webContents; if (page && !page.isDestroyed()) page.send(channel, ...args); };
  kube = createKube({
    send: toPage,
    audit: (entry) => store.audit(entry),
    settings: () => config,
    shell: (file, args, title, cols, rows) => terminal.create(null, cols, rows, (id, data) => toPage('term:data', id, data), (id) => toPage('term:exit', id), { file, args, title }),
  });
  quality = createQuality({
    list: (folder) => project.list(folder, true),
    dataDir: app.getPath('userData'),
    send: (state) => toPage('quality:changed', state),
    audit: (entry) => store.audit(entry),
    // New-code coverage comes from live tests, when they are running.
    // Live tests plus the coverage files the project's own test run left behind.
    coverage: () => {
      if (trusted) reports.refresh().catch(() => {});
      return combine(liveTests.state(), liveTests.detail(), reports.current(), isSource);
    },
    // What the tests did: live results when they have run, else reports the project's own runs wrote.
    tests: () => liveTests.summary() ?? (trusted ? ci.summary(held.current()) : null),
    log: store.log,
  });
  held = decisionsOnTests.createStore({ dir: path.join(app.getPath('userData'), 'quality'), root: () => (trusted ? root : null), shared: () => sharedDecisions, requireComment: () => requireComment });
  ci = createCiResults({
    root: () => (trusted ? root : null),
    list: () => project.list(root, true),
    options: () => ({ enabled: config.values['tests.readReports'], patterns: config.values['tests.reports'], tags: config.values['tests.integrationTags'] }),
    log: store.log,
    onChange: () => quality.refreshed(),
  });
  reports = createReports({
    root: () => (trusted ? root : null),
    list: () => project.list(root, true),
    options: () => ({ enabled: config.values['quality.readCoverageReports'], patterns: config.values['quality.coverageReports'], tags: config.values['tests.integrationTags'], useSonar: true }),
    log: store.log,
    onChange: () => quality.refreshed(),
  });
  liveTests = createLiveTests({
    // Ignored files are not copied, so build output and secrets named in .gitignore stay out.
    list: (folder) => project.list(folder, true),
    dataDir: path.join(app.getPath('userData'), 'live-tests'),
    storeDir: path.join(app.getPath('userData'), 'quality'),
    send: (state) => { toPage('tests:changed', state); quality.refreshed(); },
    revision: async (folder) => {
      const [rev, branch] = await Promise.all([git(folder, ['rev-parse', 'HEAD']).catch(() => ''), git(folder, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '')]);
      return { rev, branch };
    },
    quarantine: () => held.current(),
    log: store.log,
  });
  wiki = createWiki({
    root: () => root,
    files: () => project.list(root, trusted),
    folder: () => config.values['wiki.folder'],
    enabled: () => config.values['wiki.enabled'] !== false,
  });
  agents = createAgents({
    root: () => root,
    trusted: () => trusted,
    enabled: () => config.values['agents.enabled'] !== false,
    canRun: () => !!config.values['tasks.enabled'] && !!config.values['tests.enabled'],
  });
  factoryJournal = require('./factorywiki').startJournal({
    root:()=>root,agents,folder:()=>wiki.folder(),
    enabled:()=>trusted && config.values['wiki.enabled']!==false && config.values['agents.enabled']!==false && !config.policyError,
  });
  wakeService = require('./agentwake').startWake({
    root: () => root, agents, find: require('./agents').findCli,
    allowed: () => trusted && config.values['agents.enabled'] !== false && !config.policyError &&
      !config.locked.includes('ai.provider'),
  });
  parlament = createParlament({
    root: () => root,
    trusted: () => trusted,
    settings: () => config.values,
    wikiFolder: () => wiki.folder(),
    wiki,
    complete: ai.complete,
    available: ai.available,
    redact: ai.redact,
    withheld: ai.withheld,
    git: (cwd, args) => git(cwd, args),
    audit: (entry) => store.audit(entry),
    onChange: (id) => toPage('parlament:changed', id),
    cancel: ai.cancel,
    user: who,
    locked: () => config.locked,
    research: ai.research,
    researchers: ai.researchers,
  });
  mcp = createMcp({
    file: path.join(app.getPath('userData'), 'mcp-servers.json'),
    root: () => root,
    trusted: () => trusted,
    audit: (entry) => store.audit(entry),
    settings: () => config,
    version: app.getVersion(),
    onChange: () => toPage('mcp:changed'),
    log: store.log,
  });
  databases = createDatabases({
    file: path.join(app.getPath('userData'), 'databases.json'),
    audit: (entry) => store.audit(entry),
    settings: () => config,
    // Passwords are stored only when the system has a real keyring.
    secrets: {
      get: async (id) => {
        const saved = keyring() && (await store.secrets())[`database:${id}`];
        try { return saved ? safeStorage.decryptString(Buffer.from(saved, 'base64')) : null; } catch { return null; }
      },
      set: async (id, value) => {
        const kept = keyring();
        if (kept || !value) await store.saveSecret(`database:${id}`, value ? safeStorage.encryptString(value).toString('base64') : null);
        return !!kept;
      },
    },
  });
  servers = createLanguageServers({
    onDiagnostics: (rel, diagnostics) => BrowserWindow.getAllWindows()[0]?.webContents.send('lsp:diagnostics', rel, diagnostics),
    log: store.log,
    settings: () => config.values,
  });
  const debugToPage = (type, payload) => BrowserWindow.getAllWindows()[0]?.webContents.send('debug:event', type, payload);
  debug = createDebugger({ onEvent: debugToPage, log: store.log });
  dap = createDapDebugger({ onEvent: debugToPage, log: store.log });
  process.on('uncaughtException', (err) => store.log('error', err.stack ?? err.message));
  guardPreviews();

  // These handlers touch files and run shells, so only the app's own page may call them.
  for (const [channel, fn] of Object.entries(handlers)) {
    ipcMain.handle(channel, async (e, ...args) => {
      if (e.senderFrame?.url !== appPage) throw new Error('Refused');
      try {
        return await fn(e, ...args);
      } catch (err) {
        store.log('warn', `${channel}: ${err.message.split('\n')[0]}`);
        throw err;
      }
    });
  }
  Menu.setApplicationMenu(null);
  const win = new BrowserWindow({
    show: false,
    width: 1400,
    height: 900,
    backgroundColor: '#1f1f1f',
    title: 'Atelier',
    frame: false, // the app draws its own title bar; WSL's frame is light grey
    webPreferences: { preload: path.join(__dirname, 'preload.js'), webviewTag: true, sandbox: true },
  });
  // "ready-to-show" does not always arrive for a hidden window on Wayland (WSL), which left the app
  // running with nothing on screen. A loaded page is enough; whichever comes first shows it, once.
  let shown = false;
  const reveal = () => {
    if (shown || win.isDestroyed()) return;
    shown = true;
    showOnScreen(win);
  };
  win.once('ready-to-show', reveal);
  win.webContents.once('did-finish-load', reveal);
  // Unsaved edits are backed up and come back; running programs do not. The page asks, in the
  // app's own dialog; a page that has crashed or hung cannot hold the window open.
  win.on('close', (event) => {
    const running = terminal.busyCount();
    if (closeConfirmed || (!dirty && !running) || win.webContents.isCrashed() || hung) return;
    event.preventDefault();
    win.webContents.send('window:confirm-close',
      [dirty && 'There are unsaved changes. They will be restored next time.', running && `${running} terminal(s) are still running a program.`].filter(Boolean).join(' '));
  });
  win.on('unresponsive', () => { hung = true; });
  win.on('responsive', () => { hung = false; });
  keepVisibleAtStart(win);
  followRestore(win);
  // What the window did, in the log, so a report of it freezing or vanishing can be matched to something.
  for (const event of ['minimize', 'restore', 'hide', 'show', 'unresponsive', 'responsive']) /** @type {any} */ (win).on(event, () => store.log('info', `window ${event}`));
  win.webContents.on('render-process-gone', (_e, details) => store.log('error', `window renderer gone: ${details.reason}`));
  const tellMaximized = () => win.webContents.send('window:maximized', win.isMaximized());
  win.on('maximize', tellMaximized);
  win.on('unmaximize', tellMaximized);
  win.loadURL(appPage);
});

app.on('window-all-closed', () => app.quit());
// A crashed graphics or network process freezes or blanks the window while the app itself carries on.
app.on('child-process-gone', (_e, details) => store?.log('error', `${details.type} process gone: ${details.reason}`));
app.on('will-quit', () => {
  factoryJournal?.stop();
  wakeService?.stop();
  terminal.killAll();
  mcp?.disposeNow();
  debug?.stop();
  dap?.stop();
  search.cancel();
  liveTests?.dispose();
  quality?.dispose();
  ai.cancel();
  kube?.dispose();
  servers?.dispose();
});
