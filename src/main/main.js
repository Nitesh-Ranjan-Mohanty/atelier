'use strict';
const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, shell } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const project = require('./project');
const terminal = require('./terminal');

let root = null; // the only folder the renderer can read and write
let dirty = false;
const appPage = pathToFileURL(path.join(__dirname, '../renderer/index.html')).href;

const layoutFile = () =>
  path.join(app.getPath('userData'), 'layouts', crypto.createHash('sha1').update(root).digest('hex') + '.json');

async function open(folder) {
  root = await fs.realpath(folder);
  let layout = null;
  try {
    layout = JSON.parse(await fs.readFile(layoutFile(), 'utf8'));
  } catch {}
  return { root, files: await project.list(root), layout };
}

const handlers = {
  'project:initial': () => {
    // Flags may precede the app path, so drop them before counting positions.
    const arg = process.argv.slice(1).filter((a) => !a.startsWith('-'))[app.isPackaged ? 0 : 1];
    return arg ? open(path.resolve(arg)) : null;
  },
  'project:pick': async (e) => {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), { properties: ['openDirectory'] });
    return r.canceled ? null : open(r.filePaths[0]);
  },
  'file:list': () => project.list(root),
  'dir:entries': (_e, rel) => project.entries(root, rel),
  'file:status': () => project.status(root),
  'git:branch': () => project.branch(root),
  'file:create': (_e, rel, isDir) => project.create(root, rel, isDir),
  'file:rename': (_e, from, to) => project.rename(root, from, to),
  // Trash only: if the system cannot trash it, the file stays.
  'file:trash': async (_e, rel) => shell.trashItem(await project.target(root, rel)),
  'path:copy': (_e, rel, absolute) => clipboard.writeText(absolute ? path.join(root, rel) : rel),
  'file:read': (_e, rel) => project.read(root, rel),
  'file:write': (_e, rel, text, mtime) => project.write(root, rel, text, mtime),
  'file:mtime': (_e, rel) => project.mtime(root, rel),
  'layout:save': async (_e, forRoot, layout) => {
    if (forRoot !== root) return;
    await fs.mkdir(path.dirname(layoutFile()), { recursive: true });
    await fs.writeFile(layoutFile(), JSON.stringify(layout));
  },
  'term:create': (e, cols, rows) => {
    const send = (channel, ...args) => !e.sender.isDestroyed() && e.sender.send(channel, ...args);
    return terminal.create(root, cols, rows, (id, data) => send('term:data', id, data), (id) => send('term:exit', id));
  },
  'term:write': (_e, id, data) => terminal.write(id, data),
  'term:resize': (_e, id, cols, rows) => terminal.resize(id, cols, rows),
  'term:kill': (_e, id) => terminal.kill(id),
  'clipboard:write': (_e, text) => clipboard.writeText(text),
  'clipboard:read': () => clipboard.readText(),
  'app:dirty': (_e, value) => {
    dirty = value;
  },
};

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

app.whenReady().then(() => {
  // These handlers touch files and run shells, so only the app's own page may call them.
  for (const [channel, fn] of Object.entries(handlers)) {
    ipcMain.handle(channel, (e, ...args) => {
      if (e.senderFrame?.url !== appPage) throw new Error('Refused');
      return fn(e, ...args);
    });
  }
  Menu.setApplicationMenu(null);
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    backgroundColor: '#1b1917',
    title: 'Canvas Editor',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), webviewTag: true },
  });
  win.on('close', (event) => {
    if (!dirty) return;
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      message: 'There are unsaved changes.',
      buttons: ['Keep editing', 'Discard and close'],
      defaultId: 0,
      cancelId: 0,
    });
    if (choice === 0) event.preventDefault();
  });
  win.loadURL(appPage);
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => terminal.killAll());
