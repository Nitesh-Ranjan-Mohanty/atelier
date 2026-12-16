'use strict';
const { app, BrowserWindow, clipboard, ipcMain, Menu, net, safeStorage, session, shell } = require('electron');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const project = require('./project');
const terminal = require('./terminal');
const search = require('./search');
const { createLiveTests } = require('./livetests/engine');
const ai = require('./ai');
const { createKube } = require('./kube');
const { createDatabases } = require('./db');
const { createGitService } = require('./gitservice');
const { createPulls } = require('./pulls');
const { createStore, adopt, writeAtomic, hostAllowed } = require('./store');
const { createLanguageServers } = require('./lsp');

let root = null; // the only folder the renderer can read and write
let trusted = false;
let dirty = false;
let closeConfirmed = false;
let hung = false;
let store;
let config; // { values, locked, policyError }
let servers;
let gitService;
let pulls;
let kube;
let databases;
let liveTests;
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

const layoutFile = () =>
  path.join(app.getPath('userData'), 'layouts', crypto.createHash('sha1').update(root).digest('hex') + '.json');

async function open(folder) {
  const next = await fs.realpath(folder);
  await liveTests.stop();
  terminal.killAll();
  root = next;
  trusted = !config.values['security.requireTrust'] || (await store.isTrusted(root));
  servers.setRoot(trusted && config.values['languageServers.enabled'] ? root : null);
  store.log('info', `opened a folder (${trusted ? 'trusted' : 'restricted'})`);
  let layout = null;
  try {
    layout = JSON.parse(await fs.readFile(layoutFile(), 'utf8'));
  } catch {}
  return { root, trusted, files: await project.list(root, trusted), layout, backups: await store.backups(root) };
}

const needTrust = () => {
  if (!trusted) throw new Error('Trust this folder to use this');
};

const handlers = {
  'project:initial': () => {
    // Flags may precede the app path, so drop them before counting positions.
    const arg = process.argv.slice(1).filter((a) => !a.startsWith('-'))[app.isPackaged ? 0 : 1];
    return arg ? open(path.resolve(arg)) : null;
  },
  'project:open': (_e, folder) => open(path.resolve(folder)),
  'folders:home': () => app.getPath('home'),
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
  'settings:save': async (_e, changes) => {
    await store.saveSettings(changes);
    config = await store.settings();
    servers.setRoot(trusted && config.values['languageServers.enabled'] ? root : null);
    if (!config.values['tests.enabled']) await liveTests.stop();
    return config;
  },
  'diagnostics:export': async () => {
    const report = await store.diagnostics({ app: app.getVersion(), ...process.versions, platform: process.platform });
    const file = path.join(app.getPath('home'), `atelier-diagnostics-${Date.now()}.json`);
    await fs.writeFile(file, JSON.stringify(report, null, 2), { mode: 0o600 });
    return file;
  },
  'file:list': () => project.list(root, trusted),
  'file:search': (_e, query, options) => (root ? search.search(root, query, { ...options, useGit: trusted }) : search.search(null, '')),
  'dir:entries': (_e, rel) => project.entries(root, rel),
  'file:status': () => (trusted ? project.status(root) : {}),
  'git:branch': () => (trusted ? project.branch(root) : ''),
  // Every git operation, by name, on the opened folder.
  'git:run': (_e, op, ...args) => (needTrust(), gitService(root, op, ...args)),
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
    if (op !== 'approve' && op !== 'create') return work(root, ...args);
    const entry = { time: new Date().toISOString(), user: os.userInfo().username, repository: root, operation: `pull-request:${op}`, details: op === 'approve' ? [String(args[0])] : [args[0]?.from, args[0]?.to] };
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
    if (!at) throw new Error('No Bitbucket or GitHub remote here');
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
  'lsp:request': (_e, rel, method, position) => servers.request(rel, method, position),
  'file:create': (_e, rel, isDir) => project.create(root, rel, isDir),
  'file:rename': (_e, from, to) => project.rename(root, from, to),
  // Running tests runs the project's code, so it needs trust and a person starting it.
  'tests:start': async () => {
    needTrust();
    if (!config.values['tests.enabled']) throw new Error('Live tests are turned off');
    store.audit({ time: new Date().toISOString(), user: os.userInfo().username, repository: root, operation: 'tests:start', details: [], result: 'ok' });
    await liveTests.start(root, { timeout: Math.min(600, Math.max(5, config.values['tests.timeoutSeconds'])) * 1000, exclude: config.values['tests.exclude'] });
  },
  'tests:stop': () => liveTests.stop(),
  'tests:run-all': () => liveTests.runAll(),
  'tests:pause': (_e, paused) => liveTests.pause(paused),
  'tests:update': (_e, forRoot, rel, text) => forRoot === root && liveTests.update(rel, text),
  'tests:state': () => liveTests.state(),
  // Trash only: if the system cannot trash it, the file stays.
  'file:trash': async (_e, rel) => shell.trashItem(await project.target(root, rel)),
  'path:copy': (_e, rel, absolute) => clipboard.writeText(absolute ? path.join(root, rel) : rel),
  'file:read': (_e, rel) => project.read(root, rel),
  'file:write': (_e, rel, text, mtime) => project.write(root, rel, text, mtime),
  'file:mtime': (_e, rel) => project.mtime(root, rel),
  'backup:save': (_e, forRoot, rel, text, mtime) => forRoot === root && store.backup(root, rel, text, mtime),
  'backup:clear': (_e, forRoot, rel) => forRoot === root && store.clearBackup(root, rel),
  'layout:save': async (_e, forRoot, layout) => {
    if (forRoot !== root) return;
    await fs.mkdir(path.dirname(layoutFile()), { recursive: true });
    await writeAtomic(layoutFile(), JSON.stringify(layout));
  },
  'term:create': (e, cols, rows) => {
    if (!config.values['terminal.enabled']) throw new Error('The terminal is turned off');
    if (root) needTrust();
    const send = (channel, ...args) => !e.sender.isDestroyed() && e.sender.send(channel, ...args);
    return terminal.create(root, cols, rows, (id, data) => send('term:data', id, data), (id) => send('term:exit', id));
  },
  'term:write': (_e, id, data) => terminal.write(id, data),
  'term:resize': (_e, id, cols, rows) => terminal.resize(id, cols, rows),
  'term:kill': (_e, id) => terminal.kill(id),
  'term:busy': (_e, id) => (id === undefined ? terminal.busyCount() : terminal.busy(id)),
  'window:minimize': (e) => BrowserWindow.fromWebContents(e.sender).minimize(),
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
  if (adopted) store.log('info', 'copied saved data from the earlier name');
  config = await store.settings();
  if (config.policyError) store.log('error', config.policyError);
  gitService = createGitService({ audit: (entry) => store.audit(entry), rules: () => config.values['git.protectedBranches'] });
  // net.fetch follows the system's proxy settings. The other address is for tests only.
  pulls = createPulls({ fetch: /** @type {any} */ (net.fetch), credentials: login, apiBase: app.isPackaged ? undefined : process.env.ATELIER_API });
  const toPage = (channel, ...args) => { const page = BrowserWindow.getAllWindows()[0]?.webContents; if (page && !page.isDestroyed()) page.send(channel, ...args); };
  kube = createKube({
    send: toPage,
    audit: (entry) => store.audit(entry),
    settings: () => config,
    shell: (file, args, title, cols, rows) => terminal.create(null, cols, rows, (id, data) => toPage('term:data', id, data), (id) => toPage('term:exit', id), { file, args, title }),
  });
  liveTests = createLiveTests({
    // Ignored files are not copied, so build output and secrets named in .gitignore stay out.
    list: (folder) => project.list(folder, true),
    dataDir: path.join(app.getPath('userData'), 'live-tests'),
    send: (state) => toPage('tests:changed', state),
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
  });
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
    width: 1400,
    height: 900,
    backgroundColor: '#1f1f1f',
    title: 'Atelier',
    frame: false, // the app draws its own title bar; WSL's frame is light grey
    webPreferences: { preload: path.join(__dirname, 'preload.js'), webviewTag: true, sandbox: true },
  });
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
  const tellMaximized = () => win.webContents.send('window:maximized', win.isMaximized());
  win.on('maximize', tellMaximized);
  win.on('unmaximize', tellMaximized);
  win.loadURL(appPage);
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  terminal.killAll();
  search.cancel();
  liveTests?.dispose();
  ai.cancel();
  kube?.dispose();
  servers?.dispose();
});
