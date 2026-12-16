import { edges, columns } from './graph.mjs';
import { createExplorer } from './explorer.mjs';
import { createOpenList } from './openlist.mjs';
import { createEditor, breadcrumbs } from './editor.mjs';
import { createSessions, createTerminalPanel } from './terminal.mjs';
import { codicon, fileIcon } from './icons.mjs';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);
const viewport = $('viewport');
const world = $('world');
const svg = $('links');

let root = null;
let view = { x: 40, y: 40, z: 1 };
const cards = new Map(); // id -> card; a file card's id is its path
let saveTimer;
let linkFrame;

const status = (text) => { $('status').textContent = text; };

// ---- view ----
function applyView() {
  world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.z})`;
  viewport.style.backgroundPosition = `${view.x}px ${view.y}px`;
  viewport.style.backgroundSize = `${24 * view.z}px ${24 * view.z}px`;
  $('zoom').textContent = `${Math.round(view.z * 100)}%`;
  changed();
}

function zoomAt(cx, cy, factor) {
  const z = Math.min(2, Math.max(0.2, view.z * factor));
  view = { x: cx - ((cx - view.x) * z) / view.z, y: cy - ((cy - view.y) * z) / view.z, z };
  applyView();
}

viewport.addEventListener('wheel', (e) => {
  const inCard = e.target.closest('.card');
  if (e.ctrlKey) {
    e.preventDefault();
    e.stopPropagation(); // zooming must not also scroll the card under the pointer
    const box = viewport.getBoundingClientRect();
    zoomAt(e.clientX - box.left, e.clientY - box.top, Math.exp(-e.deltaY * 0.0015));
  } else if (!inCard) {
    view.x -= e.deltaX;
    view.y -= e.deltaY;
    applyView();
  }
}, { passive: false, capture: true });

function drag(e, move) {
  e.preventDefault();
  let { clientX: x, clientY: y } = e;
  const target = e.currentTarget;
  target.setPointerCapture(e.pointerId);
  document.body.classList.add('dragging');
  const onMove = (m) => {
    move(m.clientX - x, m.clientY - y);
    ({ clientX: x, clientY: y } = m);
  };
  const onUp = () => {
    target.removeEventListener('pointermove', onMove);
    document.body.classList.remove('dragging');
    viewport.classList.remove('panning');
    changed();
  };
  target.addEventListener('pointermove', onMove);
  target.addEventListener('lostpointercapture', onUp, { once: true });
}

viewport.addEventListener('pointerdown', (e) => {
  if (e.target.closest('.card') || e.button > 1) return;
  viewport.classList.add('panning');
  drag(e, (dx, dy) => { view.x += dx; view.y += dy; applyView(); });
});

function fit() {
  if (!cards.size) return;
  const all = [...cards.values()].map((c) => c.el);
  const left = Math.min(...all.map((c) => c.offsetLeft));
  const top = Math.min(...all.map((c) => c.offsetTop));
  const width = Math.max(...all.map((c) => c.offsetLeft + c.offsetWidth)) - left;
  const height = Math.max(...all.map((c) => c.offsetTop + c.offsetHeight)) - top;
  const z = Math.min(1, Math.max(0.2, Math.min((viewport.clientWidth - 80) / width, (viewport.clientHeight - 80) / height)));
  view = { x: 40 - left * z, y: 40 - top * z, z };
  applyView();
}

// ---- cards ----
function makeCard(id, rect, headerNodes) {
  const node = el('div', { className: 'card' });
  const header = el('header');
  const body = el('div', { className: 'body' });
  const close = el('button', { title: 'Close' });
  close.append(codicon('close'));
  header.append(...headerNodes, close);
  node.append(header, body);
  Object.assign(node.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.w}px`, height: `${rect.h}px` });
  world.append(node);
  const card = { id, el: node, body };
  cards.set(id, card);
  header.addEventListener('pointerdown', (e) => {
    if (e.target.closest('input, button')) return;
    drag(e, (dx, dy) => {
      node.style.left = `${node.offsetLeft + dx / view.z}px`;
      node.style.top = `${node.offsetTop + dy / view.z}px`;
      drawLinks();
    });
  });
  node.addEventListener('pointerdown', () => {
    openList.setActive(card);
    raise(node);
    if (card.editor) explorer.reveal(card.id);
  }, true);
  card.focus = () => (card.editor ?? card.term)?.focus();
  close.addEventListener('click', () => closeCard(card));
  new ResizeObserver(changed).observe(node);
  $('hint').hidden = true;
  return card;
}

// z-index instead of re-appending: moving a <webview> in the DOM reloads it.
let topZ = 1;
const raise = (node) => { node.style.zIndex = ++topZ; };

function closeCard(card) {
  if (card.dirty && !confirm(`${card.id} has unsaved changes. Close anyway?`)) return;
  card.editor?.destroy();
  card.term?.kill();
  card.el.remove();
  cards.delete(card.id);
  reportDirty();
  explorer.draw();
  openList.draw();
  changed();
}

function showGit(card) {
  const git = explorer.gitOf(card.id);
  const tab = card.el.querySelector('.editor-tab');
  tab.dataset.git = git ?? '';
  tab.querySelector('.git').textContent = git && git !== 'I' ? git : '';
}

// Fill the viewport at 100%, and put the card and view back on the second press.
function toggleMaximize(card) {
  const button = card.el.querySelector('.maximize');
  if (card.restore) {
    const { x, y, w, h, view: before } = card.restore;
    Object.assign(card.el.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
    view = before;
    card.restore = null;
  } else {
    const n = card.el;
    card.restore = { x: n.offsetLeft, y: n.offsetTop, w: n.offsetWidth, h: n.offsetHeight, view: { ...view } };
    n.style.width = `${viewport.clientWidth - 24}px`;
    n.style.height = `${viewport.clientHeight - 24}px`;
    view = { x: 12 - n.offsetLeft, y: 12 - n.offsetTop, z: 1 };
    raise(n);
  }
  card.el.classList.toggle('maximized', !!card.restore);
  button.querySelector('.codicon').className = `codicon codicon-screen-${card.restore ? 'normal' : 'full'}`;
  button.title = card.restore ? 'Restore' : 'Maximize (double-click the tab bar)';
  applyView();
  card.focus();
}

const restoreAll = () => { for (const card of cards.values()) if (card.restore) toggleMaximize(card); };

// First free spot to the right of the existing cards.
function freeSpot(w, h) {
  const right = Math.max(0, ...[...cards.values()].map((c) => c.el.offsetLeft + c.el.offsetWidth + 60));
  return { x: right, y: 0, w, h };
}

function reportDirty() {
  window.api.setDirty([...cards.values()].some((c) => c.dirty));
}

function setDirty(card, value) {
  if (!!card.dirty === value) return;
  card.dirty = value;
  card.el.classList.toggle('dirty', value);
  openList.draw();
  reportDirty();
}

const opening = new Set();

async function openFile(path, rect) {
  if (cards.has(path)) return reveal(cards.get(path));
  if (opening.has(path)) return;
  opening.add(path);
  const forRoot = root;
  try {
    const { text, mtime } = await window.api.read(path);
    if (root !== forRoot) return;
    const tab = el('div', { className: 'editor-tab' });
    const max = el('button', { title: 'Maximize (double-click the tab bar)', className: 'maximize' });
    max.append(codicon('screen-full'));
    const card = makeCard(path, rect ?? freeSpot(640, 460), [tab, el('span', { className: 'spacer' }), max]);
    card.el.classList.add('code');
    const header = card.el.querySelector('header');
    const close = header.lastElementChild; // VS Code keeps close inside the tab
    close.classList.add('tab-close');
    close.append(codicon('circle-filled'));
    tab.append(fileIcon(path), el('span', { className: 'title' }), el('span', { className: 'git' }), close);
    max.addEventListener('click', () => toggleMaximize(card));
    header.addEventListener('dblclick', (e) => { if (!e.target.closest('button')) toggleMaximize(card); });
    card.mtime = mtime;
    const crumbs = el('div', { className: 'crumbs' });
    card.body.before(crumbs);
    const editor = createEditor({
      path,
      text,
      parent: card.body,
      onSave: () => save(card),
      onChange: () => { if (!card.reloading) { setDirty(card, true); changed(); } },
    });
    card.editor = editor.view;
    card.text = editor.text;
    card.setPath = () => {
      const title = tab.querySelector('.title');
      title.textContent = card.id.slice(card.id.lastIndexOf('/') + 1);
      title.title = card.id;
      tab.querySelector('.icon').replaceWith(fileIcon(card.id));
      crumbs.replaceChildren(...breadcrumbs(card.id, (p) => explorer.reveal(p)));
      editor.setPath(card.id);
    };
    card.setPath();
    card.el.append(editor.status);
    showGit(card);
    raise(card.el);
    if (!rect) reveal(card);
    explorer.draw();
    changed();
  } catch (err) {
    status(`${path}: ${err.message.replace(/^.*Error: /, '')}`);
  } finally {
    opening.delete(path);
  }
}

function reveal(card) {
  openList.setActive(card);
  raise(card.el);
  const { offsetLeft: x, offsetTop: y, offsetWidth: w, offsetHeight: h } = card.el;
  view.x = (viewport.clientWidth - w * view.z) / 2 - x * view.z;
  view.y = (viewport.clientHeight - h * view.z) / 2 - y * view.z;
  applyView();
  card.focus();
}

async function save(card) {
  let result;
  try {
    result = await window.api.write(card.id, card.text(), card.mtime);
  } catch (err) {
    status(`Could not save ${card.id}: ${err.message}`);
    return;
  }
  if (result.conflict) {
    if (!confirm(`${card.id} changed on disk. Overwrite it with your version?`)) return;
    result = await window.api.write(card.id, card.text(), null);
  }
  card.mtime = result.mtime;
  setDirty(card, false);
  status(`Saved ${card.id}`);
  // Reload previews that have no hot reload of their own.
  for (const c of cards.values()) if (c.web && c.autoReload) c.web.reload();
}

// Pick up edits made outside the app (git, a formatter, an AI agent).
async function refreshFromDisk() {
  for (const card of cards.values()) {
    if (!card.editor) continue;
    const mtime = await window.api.mtime(card.id);
    if (mtime === null || mtime === card.mtime) continue;
    if (card.dirty) { status(`${card.id} changed on disk; you also have unsaved edits`); continue; }
    const { text, mtime: fresh } = await window.api.read(card.id);
    if (card.dirty || !cards.has(card.id)) continue;
    card.reloading = true;
    card.editor.dispatch({ changes: { from: 0, to: card.editor.state.doc.length, insert: text } });
    card.reloading = false;
    card.mtime = fresh;
    changed();
  }
}
setInterval(() => root && refreshFromDisk().catch((err) => status(err.message)), 2000);

// ---- browser cards ----
function normalizeUrl(value) {
  const v = value.trim();
  if (/^https?:\/\//i.test(v) || v === 'about:blank') return v;
  if (/^(localhost|127\.0\.0\.1)(:|\/|$)/.test(v)) return `http://${v}`;
  return v ? `https://${v}` : 'about:blank';
}

function openBrowser(url = 'about:blank', rect, autoReload = false) {
  const back = el('button', { title: 'Back' });
  back.append(codicon('arrow-left'));
  const reload = el('button', { title: 'Reload' });
  reload.append(codicon('refresh'));
  const address = el('input', { value: url === 'about:blank' ? '' : url, placeholder: 'localhost:5173', spellcheck: false });
  const auto = el('input', { type: 'checkbox', checked: autoReload });
  const label = el('label', { title: 'Reload this page when a file is saved' });
  label.append(auto, ' on save');
  let n = 1;
  while (cards.has(`browser:${n}`)) n++;
  const card = makeCard(`browser:${n}`, rect ?? freeSpot(720, 520), [back, reload, address, label]);
  auto.style.flex = 'none';
  card.url = url;
  card.autoReload = autoReload;
  card.web = el('webview', { src: url, partition: 'persist:preview' });
  card.body.append(card.web);
  const sync = () => {
    card.url = card.web.getURL();
    if (document.activeElement !== address) address.value = card.url === 'about:blank' ? '' : card.url;
    changed();
  };
  card.web.addEventListener('did-navigate', sync);
  card.web.addEventListener('did-navigate-in-page', sync);
  card.web.addEventListener('did-fail-load', (e) => {
    if (e.isMainFrame && e.errorCode !== -3) status(`Could not load ${e.validatedURL}: ${e.errorDescription}`);
  });
  address.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    card.url = normalizeUrl(address.value);
    address.blur();
    card.web.loadURL(card.url).catch(() => {});
  });
  back.addEventListener('click', () => card.web.canGoBack() && card.web.goBack());
  reload.addEventListener('click', () => card.web.reload());
  auto.addEventListener('change', () => { card.autoReload = auto.checked; changed(); });
  raise(card.el);
  if (!rect) reveal(card);
  changed();
}

// ---- terminal cards ----
// Shows an existing session, or starts a new shell when there is none.
async function openTerminal(session, rect) {
  const dock = el('button', { title: 'Move to panel', className: 'dock' });
  dock.append(codicon('layout-panel'));
  const max = el('button', { title: 'Maximize (double-click the title bar)', className: 'maximize' });
  max.append(codicon('screen-full'));
  const title = el('span', { className: 'title', textContent: session?.title ?? 'terminal' });
  let n = 1;
  while (cards.has(`term:${n}`)) n++;
  const card = makeCard(`term:${n}`, rect ?? freeSpot(680, 420), [codicon('terminal'), title, dock, max]);
  card.el.classList.add('shell');
  max.addEventListener('click', () => toggleMaximize(card));
  card.el.querySelector('header').addEventListener('dblclick', (e) => { if (!e.target.closest('button')) toggleMaximize(card); });
  if (session) {
    session.host.hidden = false;
    card.body.append(session.host);
  } else {
    session = await startSession(card.body);
    // The card may have been closed while the shell was starting.
    if (!session || !card.el.isConnected) {
      session?.kill();
      if (card.el.isConnected) closeCard(card);
      return;
    }
  }
  card.term = session;
  title.textContent = session.title;
  session.onExit = () => { card.term = null; closeCard(card); };
  dock.addEventListener('click', () => {
    if (card.restore) toggleMaximize(card);
    card.term = null;
    terminals.adopt(session);
    closeCard(card);
  });
  new ResizeObserver(session.fit).observe(card.body);
  raise(card.el);
  if (!rect) {
    view.z = 1; // a new terminal should be readable
    reveal(card);
  }
  changed();
}

// ---- links and layout ----
function currentEdges() {
  const contents = new Map();
  for (const c of cards.values()) if (c.editor) contents.set(c.id, c.editor.state.doc.toString());
  return edges(contents);
}

let links = [];
function drawLinks() {
  svg.replaceChildren(...links.flatMap(([from, to]) => {
    const a = cards.get(from)?.el;
    const b = cards.get(to)?.el;
    if (!a || !b) return [];
    const x1 = a.offsetLeft + a.offsetWidth, y1 = a.offsetTop + 16;
    const x2 = b.offsetLeft, y2 = b.offsetTop + 16;
    const bend = Math.max(60, Math.abs(x2 - x1) / 2);
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', `M${x1} ${y1} C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`);
    path.dataset.link = `${from} > ${to}`;
    const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    dot.setAttribute('cx', x2);
    dot.setAttribute('cy', y2);
    dot.setAttribute('r', 4);
    return [path, dot];
  }));
}

function tidy() {
  restoreAll();
  const fileIds = [...cards.values()].filter((c) => c.editor).map((c) => c.id);
  const col = columns(fileIds, currentEdges());
  let x = 0;
  const place = (group) => {
    if (!group.length) return;
    let y = 0;
    for (const c of group) {
      Object.assign(c.el.style, { left: `${x}px`, top: `${y}px` });
      y += c.el.offsetHeight + 40;
    }
    x += Math.max(...group.map((c) => c.el.offsetWidth)) + 120;
  };
  for (let i = 0; i < fileIds.length; i++) place(fileIds.filter((id) => col.get(id) === i).map((id) => cards.get(id)));
  place([...cards.values()].filter((c) => !c.editor)); // previews and terminals
  fit();
}

// ---- persistence ----
function layout() {
  const maximized = [...cards.values()].find((c) => c.restore);
  return {
    view: maximized?.restore.view ?? view,
    expanded: explorer.expanded(),
    cards: [...cards.values()].map((c) => ({
      ...(c.restore
        ? { x: c.restore.x, y: c.restore.y, w: c.restore.w, h: c.restore.h }
        : { x: c.el.offsetLeft, y: c.el.offsetTop, w: c.el.offsetWidth, h: c.el.offsetHeight }),
      ...(c.web ? { url: c.url, autoReload: c.autoReload } : c.editor ? { path: c.id } : { terminal: true }),
    })),
  };
}

let restoring = false;
function changed() {
  cancelAnimationFrame(linkFrame);
  linkFrame = requestAnimationFrame(() => { links = currentEdges(); drawLinks(); openList.draw(); });
  if (!root || restoring) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => window.api.saveLayout(root, layout()), 400);
}

// ---- open editors ----
// Fly to a card, zooming in first if it would be too small to read.
function jump(card) {
  restoreAll();
  if (view.z < 0.8) view.z = 1;
  reveal(card);
}

const openList = createOpenList({
  list: $('open-list'),
  count: $('open-count'),
  cards,
  gitOf: (path) => explorer.gitOf(path),
  onJump: jump,
  onClose: closeCard,
});

// The two explorer sections fold like an accordion, and stay as you left them.
for (const [button, name] of [[$('toggle-open'), 'open'], [$('toggle-tree'), 'tree']]) {
  const set = (folded) => {
    document.querySelector('aside').classList.toggle(`folded-${name}`, folded);
    button.setAttribute('aria-expanded', !folded);
    button.querySelector('.codicon').className = `codicon codicon-chevron-${folded ? 'right' : 'down'}`;
    localStorage.setItem(`folded-${name}`, folded ? '1' : '');
  };
  set(!!localStorage.getItem(`folded-${name}`));
  button.addEventListener('click', () => set(button.getAttribute('aria-expanded') === 'true'));
}

// ---- files and folder ----
const under = (path) => [...cards.values()].filter((c) => c.editor && (c.id === path || c.id.startsWith(`${path}/`)));

const explorer = createExplorer({
  list: $('files'),
  filter: $('filter'),
  menu: $('menu'),
  api: window.api,
  onOpen: (path) => openFile(path),
  onRenamed: (from, to) => {
    for (const card of under(from)) {
      cards.delete(card.id);
      card.id = to + card.id.slice(from.length);
      cards.set(card.id, card);
      card.setPath();
    }
    changed();
  },
  // With dryRun, only counts the open files that have unsaved edits.
  onRemoved: (path, dryRun) => {
    if (dryRun) return under(path).filter((c) => c.dirty).length;
    for (const card of under(path)) { setDirty(card, false); closeCard(card); }
    return 0;
  },
  onChange: () => changed(),
  onStatus: () => { for (const card of cards.values()) if (card.editor) showGit(card); openList.draw(); },
  isOpen: (path) => cards.has(path),
  report: status,
});

async function loadProject(project) {
  if (!project) return;
  restoring = true;
  clearTimeout(saveTimer);
  for (const card of [...cards.values()]) { card.dirty = false; closeCard(card); }
  ({ root } = project);
  $('folder').textContent = root.split('/').pop();
  showBranch();
  $('folder').title = root;
  document.title = `${root.split('/').pop()} - Canvas Editor`;
  await explorer.open(project.layout?.expanded);
  view = project.layout?.view ?? { x: 40, y: 40, z: 1 };
  for (const c of project.layout?.cards ?? []) {
    const rect = { x: c.x, y: c.y, w: c.w, h: c.h };
    if (c.path) await openFile(c.path, rect);
    else if (c.terminal) await openTerminal(null, rect); // a new shell in the old place
    else openBrowser(c.url, rect, c.autoReload);
  }
  explorer.draw();
  applyView();
  restoring = false;
  changed();
}

$('open').addEventListener('click', async () => {
  if ([...cards.values()].some((c) => c.dirty) && !confirm('Discard unsaved changes and open another folder?')) return;
  await loadProject(await window.api.pick());
});
$('add-browser').addEventListener('click', () => openBrowser());
$('tidy').addEventListener('click', tidy);
$('fit').addEventListener('click', () => { restoreAll(); fit(); });
async function showBranch() {
  const name = await window.api.branch();
  $('branch').hidden = !name;
  $('branch').lastElementChild.textContent = name;
}

const showSidebar = (show) => {
  document.body.classList.toggle('collapsed', !show);
  $('show-explorer').classList.toggle('active', show);
};
$('show-explorer').addEventListener('click', () => showSidebar(document.body.classList.contains('collapsed')));
$('show-find').addEventListener('click', () => { showSidebar(true); $('filter').select(); });
const startSession = createSessions({
  api: window.api,
  onLink: (url) => openBrowser(url), // a dev server's address opens as a preview card
  report: status,
});
const terminals = createTerminalPanel({
  panel: $('panel'),
  tabs: $('term-tabs'),
  body: $('term-body'),
  start: startSession,
  onFloat: (session) => openTerminal(session),
  onShow: (visible) => $('show-terminal').classList.toggle('active', visible),
});
$('add-terminal').addEventListener('click', () => openTerminal());
$('show-terminal').addEventListener('click', terminals.toggle);
$('term-new').addEventListener('click', terminals.add);
$('term-hide').addEventListener('click', () => terminals.show(false));
$('panel-splitter').addEventListener('pointerdown', (e) => {
  drag(e, (_dx, dy) => {
    const panel = $('panel');
    panel.style.height = `${Math.min(window.innerHeight - 200, Math.max(100, panel.offsetHeight - dy))}px`;
    localStorage.setItem('panel', panel.style.height);
  });
});
$('panel').style.height = localStorage.getItem('panel') ?? '';
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.code === 'Backquote') { e.preventDefault(); terminals.toggle(); }
});
$('new-file').addEventListener('click', () => root && explorer.add('file'));
$('new-dir').addEventListener('click', () => root && explorer.add('dir'));
$('refresh').addEventListener('click', () => root && explorer.refresh().catch((err) => status(err.message)));
$('collapse').addEventListener('click', () => explorer.collapseAll());
$('splitter').addEventListener('pointerdown', (e) => {
  const aside = document.querySelector('aside');
  drag(e, (dx) => {
    aside.style.width = `${Math.min(600, Math.max(180, aside.offsetWidth + dx))}px`;
    localStorage.setItem('sidebar', aside.style.width);
  });
});
document.querySelector('aside').style.width = localStorage.getItem('sidebar') ?? '';
window.addEventListener('keydown', (e) => {
  // In the terminal, Ctrl+P belongs to the shell.
  if (e.ctrlKey && e.key === 'p' && !e.target.closest?.('.term')) { e.preventDefault(); showSidebar(true); $('filter').select(); }
});
// Keep the tree and git badges current with changes made outside the app.
setInterval(() => root && document.hasFocus() && (showBranch(), explorer.refresh().catch(() => {})), 3000);
window.addEventListener('focus', () => root && explorer.refresh().catch(() => {}));

applyView();
window.api.initial().then(loadProject).catch((err) => status(err.message));
