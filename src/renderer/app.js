import { edges, columns } from './graph.mjs';
import { createExplorer } from './explorer.mjs';
import { createOpenList } from './openlist.mjs';
import { createSearch } from './search.mjs';
import { createCommands } from './commands.mjs';
import { createSettings } from './settings.mjs';
import { createLsp } from './lsp.mjs';
import { createScm, createDiff } from './scm.mjs';
import { annotateExtension, blameExtension } from './blame.mjs';
import { graphTool } from './graphview.mjs';
import { composeTool, linesTool, rebaseTool } from './rewrite.mjs';
import { auditTool, commitTool, compareTool, historyTool, insightsTool, newPullTool, pullsTool, recoveryTool } from './inspect.mjs';
import { clean, nameOf } from './gitui.mjs';
import { dbTool } from './db.mjs';
import { kubeLogsTool, kubeTextTool, kubeTool, kubeYamlTool } from './kube.mjs';
import { ask, confirmBox, pickFolder, popup } from './ask.mjs';
import { createFollow } from './follow.mjs';
import { createLiveTests } from './livetests.mjs';
import { EditorView } from '@codemirror/view';
import { createEditor, breadcrumbs } from './editor.mjs';
import { createSessions, createTerminalPanel } from './terminal.mjs';
import { codicon, fileIcon } from './icons.mjs';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);
const viewport = $('viewport');
const world = $('world');
const svg = $('links');

let root = null;
let trusted = false;
let locked = []; // settings fixed by company policy
let lastFile = null; // the editor last clicked
let settings = { 'editor.fontSize': 13, 'editor.minimap': true, 'editor.wordWrap': false, 'git.inlineBlame': true, 'git.autolinks': [], 'ai.provider': '', 'terminal.scrollback': 5000, keybindings: {} };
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
  if (readable() !== wasReadable) {
    wasReadable = readable();
    for (const card of cards.values()) detail(card);
  }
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

// Focusing something on a card out of view makes the browser scroll here. Pan there instead, so the
// canvas and its cards stay lined up.
viewport.addEventListener('scroll', () => {
  const { scrollLeft, scrollTop } = viewport;
  if (!scrollLeft && !scrollTop) return;
  viewport.scrollTo(0, 0);
  view.x -= scrollLeft;
  view.y -= scrollTop;
  applyView();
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
const onScreen = new Set(); // card elements inside the viewport
const readable = () => view.z >= 0.5;
const detail = (card) => card.setDetailed?.(onScreen.has(card.el) && readable());
const screenWatch = new IntersectionObserver((entries) => {
  for (const e of entries) e.isIntersecting ? onScreen.add(e.target) : onScreen.delete(e.target);
  for (const card of cards.values()) detail(card);
}, { root: viewport });
let wasReadable = true;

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
  screenWatch.observe(node);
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
    if (card.editor) scm.showFile((lastFile = card.id));
    raise(node);
    if (card.editor) explorer.reveal(card.id);
  }, true);
  card.focus = () => (card.editor ?? card.term)?.focus();
  close.addEventListener('click', async () => {
    if (!card.term || (await card.term.confirmKill())) closeCard(card);
  });
  new ResizeObserver(changed).observe(node);
  $('hint').hidden = true;
  return card;
}

// z-index instead of re-appending: moving a <webview> in the DOM reloads it.
let topZ = 1;
const raise = (node) => { node.style.zIndex = ++topZ; };

// Only a card with unsaved edits waits for an answer; any other closes at once.
async function closeCard(card) {
  if (card.dirty) {
    if (!(await confirmBox(`${card.id} has unsaved changes. Discard them?`, { ok: 'Discard', danger: true }))) return;
    if (cards.get(card.id) !== card) return;
    forgetBackup(card);
  }
  card.language?.close();
  card.diffView?.destroy();
  card.view?.dispose?.();
  card.editor?.destroy();
  screenWatch.unobserve(card.el);
  onScreen.delete(card.el);
  card.term?.kill();
  if (card.scm) {
    if (card.restore) toggleMaximize(card);
    $('scm-view').hidden = true;
    document.querySelector('aside').append($('scm-view'));
  }
  card.el.remove();
  cards.delete(card.id);
  reportDirty();
  explorer.draw();
  openList.draw();
  changed();
}

function showGit(card) {
  const git = explorer.gitOf(card.id);
  const name = card.el.querySelector('.card-name');
  name.dataset.git = git ?? '';
  name.querySelector('.git').textContent = git && git !== 'I' ? git : '';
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
    fill(n);
    raise(n);
  }
  card.el.classList.toggle('maximized', !!card.restore);
  button.querySelector('.codicon').className = `codicon codicon-screen-${card.restore ? 'normal' : 'full'}`;
  button.title = card.restore ? 'Restore' : 'Maximize (double-click the title bar)';
  applyView();
  card.focus();
}

function fill(node) {
  node.style.width = `${viewport.clientWidth}px`;
  node.style.height = `${viewport.clientHeight}px`;
  view = { x: -node.offsetLeft, y: -node.offsetTop, z: 1 };
}
// A maximized card keeps filling the canvas when the window, sidebar or terminal panel resizes.
new ResizeObserver(() => {
  const card = [...cards.values()].find((c) => c.restore);
  if (!card) return;
  fill(card.el);
  applyView();
}).observe(viewport);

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

// Unsaved edits are copied to disk as you type, so a crash does not lose them.
function scheduleBackup(card) {
  clearTimeout(card.backup);
  card.backup = setTimeout(() => saveBackup(card), 400);
}
function saveBackup(card) {
  clearTimeout(card.backup);
  if (card.dirty) return window.api.backup(root, card.id, card.text(), card.mtime).catch(() => status('Could not back up unsaved changes'));
}
function forgetBackup(card) {
  clearTimeout(card.backup);
  window.api.clearBackup(root, card.id).catch(() => {});
}

async function restoreBackups(backups) {
  for (const { path, text, mtime } of backups) {
    await openFile(path, undefined);
    const card = cards.get(path);
    if (!card) { status(`Unsaved changes to ${path} are kept, but the file cannot be opened`); continue; }
    if (card.text() === text) { forgetBackup(card); continue; }
    card.editor.dispatch({ changes: { from: 0, to: card.editor.state.doc.length, insert: text } });
    card.mtime = mtime; // so saving warns if the file has changed since
    status(`Restored unsaved changes to ${path}`);
  }
}

function attachBlame(card) {
  card.setBlame?.(!trusted || !settings['git.inlineBlame'] ? [] : blameExtension({
    load: () => window.api.git('blame', card.id, card.text()),
    onOpen: (hash) => openDiff({ path: card.id, kind: hash }),
  }));
}

function toggleNotes(card, on = !card.notes) {
  if (on && !trusted) return status('Trust this folder to use this');
  card.notes = on;
  card.el.querySelector('.notes').setAttribute('aria-pressed', on);
  card.setNotes(!on ? [] : annotateExtension({
    load: () => window.api.git('blame', card.id, card.text()),
    onOpen: (hash) => openDiff({ path: card.id, kind: hash }),
  }));
}

async function attachLanguage(card) {
  if (!trusted || card.language) return;
  const language = await lsp.attach(card.editor, card.server, () => card.id);
  if (!cards.has(card.id)) language?.close();
  else card.language = language;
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
    const name = el('div', { className: 'card-name' });
    const max = el('button', { title: 'Maximize (double-click the title bar)', className: 'maximize' });
    max.append(codicon('screen-full'));
    const notes = el('button', { title: 'Blame every line', className: 'notes' });
    notes.append(codicon('git-commit'));
    notes.setAttribute('aria-pressed', 'false');
    const card = makeCard(path, rect ?? freeSpot(640, 460), [name, el('span', { className: 'spacer' }), notes, max]);
    notes.addEventListener('click', () => toggleNotes(card));
    card.el.classList.add('code');
    const header = card.el.querySelector('header');
    const close = header.lastElementChild; // beside maximize; shows a dot while unsaved
    close.classList.add('file-close');
    close.append(codicon('circle-filled'));
    name.append(fileIcon(path), el('span', { className: 'title' }), el('span', { className: 'git' }));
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
      settings,
      onChange: () => { if (!card.reloading) { setDirty(card, true); scheduleBackup(card); changed(); } },
    });
    card.server = editor.server;
    card.applySettings = editor.applySettings;
    card.setDetailed = editor.setDetailed;
    card.setBlame = editor.setBlame;
    card.setReview = editor.setReview;
    card.setNotes = editor.setNotes;
    attachBlame(card);
    detail(card);
    card.editor = editor.view;
    card.text = editor.text;
    liveTests.attach(card);
    card.setPath = () => {
      const title = name.querySelector('.title');
      title.textContent = card.id.slice(card.id.lastIndexOf('/') + 1);
      title.title = card.id;
      name.querySelector('.icon').replaceWith(fileIcon(card.id));
      crumbs.replaceChildren(...breadcrumbs(card.id, (p) => explorer.reveal(p)));
      editor.setPath(card.id);
    };
    card.setPath();
    card.el.append(editor.status);
    showGit(card);
    attachLanguage(card).catch(() => {});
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
    if (!(await confirmBox(`${card.id} changed on disk. Overwrite it with your version?`, { ok: 'Overwrite', danger: true }))) return;
    result = await window.api.write(card.id, card.text(), null);
  }
  card.mtime = result.mtime;
  setDirty(card, false);
  forgetBackup(card);
  follow.saved(card.id, card.editor.state.doc.toString());
  status(`Saved ${card.id}`);
  // Reload previews that have no hot reload of their own.
  for (const c of cards.values()) if (c.web && c.autoReload) c.web.reload();
}

// Pick up edits made outside the app (git, a formatter, an AI agent).
let reading = null;
function refreshFromDisk() {
  reading ??= readChanged().finally(() => { reading = null; });
  return reading;
}
async function readChanged() {
  for (const card of cards.values()) {
    if (!card.editor) continue;
    const mtime = await window.api.mtime(card.id);
    if (mtime === null || mtime === card.mtime) continue;
    if (card.dirty) { status(`${card.id} changed on disk; you also have unsaved edits`); continue; }
    const { text, mtime: fresh } = await window.api.read(card.id);
    if (card.dirty || !cards.has(card.id)) continue;
    // Replace only the part that differs, so the cursor and scroll position stay put.
    const old = card.editor.state.doc.toString();
    const next = text.replaceAll('\r\n', '\n');
    let start = 0;
    while (start < old.length && old[start] === next[start]) start++;
    let end = 0;
    while (end < old.length - start && end < next.length - start && old[old.length - 1 - end] === next[next.length - 1 - end]) end++;
    card.reloading = true;
    card.editor.dispatch({ changes: { from: start, to: old.length - end, insert: next.slice(start, next.length - end) } });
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
  const max = el('button', { title: 'Maximize (double-click the title bar)', className: 'maximize' });
  max.append(codicon('screen-full'));
  const card = makeCard(`browser:${n}`, rect ?? freeSpot(720, 520), [back, reload, address, label, max]);
  max.addEventListener('click', () => toggleMaximize(card));
  card.el.querySelector('header').addEventListener('dblclick', (e) => { if (!e.target.closest('button, input, label')) toggleMaximize(card); });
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
    card.web.loadURL(card.url).catch((err) => {
      if (!/ERR_ABORTED/.test(err.message)) status(`Could not load ${card.url}: ${err.message.match(/ERR_\w+/)?.[0] ?? 'failed'}`);
    });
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
async function openTerminal(session, rect, program) {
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
    session = await startSession(card.body, program);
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

// ---- follow mode ----
const follow = createFollow({
  api: window.api,
  cards,
  openFile: (path) => openFile(path),
  jump: (card) => jump(card),
  save,
  reload: refreshFromDisk,
  discardFile: async (path) => {
    await window.api.discard(path, true);
    const card = cards.get(path);
    if (card) closeCard(card);
  },
  bar: $('follow-bar'),
  button: $('follow'),
  report: status,
});
$('follow').addEventListener('click', follow.toggle);

// ---- source control card ----
const scmCard = () => cards.get('scm');
function showScm() {
  if (scmCard()) return jump(scmCard());
  showSidebar('scm');
  scm.refresh();
}

// The one panel moves between the sidebar and a card, keeping what you typed and unfolded.
function floatScm(rect) {
  if (scmCard()) return jump(scmCard());
  const dock = el('button', { title: 'Move to sidebar', className: 'dock' });
  dock.append(codicon('layout-sidebar-left'));
  const max = el('button', { title: 'Maximize (double-click the title bar)', className: 'maximize' });
  max.append(codicon('screen-full'));
  const card = makeCard('scm', rect ?? freeSpot(420, 640), [codicon('source-control'), el('span', { className: 'title', textContent: 'Source control' }), dock, max]);
  card.el.classList.add('scm');
  card.scm = true;
  if (!$('scm-view').hidden) showSidebar(sidebarHidden() ? null : 'explorer');
  $('scm-view').hidden = false;
  card.body.append($('scm-view'));
  dock.addEventListener('click', () => { closeCard(card); showSidebar('scm'); });
  max.addEventListener('click', () => toggleMaximize(card));
  card.el.querySelector('header').addEventListener('dblclick', (e) => { if (!e.target.closest('button')) toggleMaximize(card); });
  raise(card.el);
  if (!rect) {
    if (view.z < 0.8) view.z = 1;
    reveal(card);
  }
  scm.refresh();
  changed();
}
$('scm-float').addEventListener('click', () => floatScm());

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
    cards: [...cards.values()].filter((c) => !c.diff && !c.term?.fleeting && (!c.tool || c.tool.keep)).map((c) => ({
      ...(c.restore
        ? { x: c.restore.x, y: c.restore.y, w: c.restore.w, h: c.restore.h }
        : { x: c.el.offsetLeft, y: c.el.offsetTop, w: c.el.offsetWidth, h: c.el.offsetHeight }),
      ...(c.web ? { url: c.url, autoReload: c.autoReload } : c.editor ? { path: c.id } : c.scm ? { scm: true } : c.tool ? { tool: c.tool.name } : { terminal: true }),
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
      const unsaved = card.dirty;
      if (unsaved) forgetBackup(card);
      card.language?.close();
      card.language = null;
      cards.delete(card.id);
      card.id = to + card.id.slice(from.length);
      cards.set(card.id, card);
      card.setPath();
      if (unsaved) saveBackup(card);
      attachLanguage(card).catch(() => {});
    }
    changed();
  },
  // With dryRun, only counts the open files that have unsaved edits.
  onRemoved: (path, dryRun) => {
    if (dryRun) return under(path).filter((c) => c.dirty).length;
    for (const card of under(path)) { setDirty(card, false); forgetBackup(card); closeCard(card); }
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
  reportDirty();
  ({ root, trusted } = project);
  $('trust').hidden = trusted;
  scm.reset();
  $('folder').textContent = root.split('/').pop();
  showBranch();
  $('folder').title = root;
  document.title = `${root.split('/').pop()} - Atelier`;
  $('window-title').textContent = document.title;
  search.reset();
  follow.stop();
  liveTests.reset();
  await explorer.open(project.layout?.expanded);
  view = project.layout?.view ?? { x: 40, y: 40, z: 1 };
  for (const c of project.layout?.cards ?? []) {
    const rect = { x: c.x, y: c.y, w: c.w, h: c.h };
    if (c.path) await openFile(c.path, rect);
    else if (c.scm) floatScm(rect);
    else if (c.tool) { if (TOOLS[c.tool]?.keep && (trusted || TOOLS[c.tool].free) && !(c.tool === 'kube' && !settings['kubernetes.enabled'])) openTool(c.tool, {}, rect); }
    else if (c.terminal) await openTerminal(null, rect); // a new shell in the old place
    else openBrowser(c.url, rect, c.autoReload);
  }
  explorer.draw();
  applyView();
  restoring = false;
  await restoreBackups(project.backups);
  changed();
  scm.refresh();
}

$('open').addEventListener('click', async () => {
  const folder = await pickFolder(window.api, root ?? (await window.api.home()));
  if (folder) await switchFolder(folder);
});
async function switchFolder(folder) {
  if ((await window.api.termBusy()) && !(await confirmBox('Terminals are still running programs. Open another folder anyway?', { ok: 'Open folder' }))) return;
  // Unsaved edits stay backed up and return when this folder is opened again.
  await Promise.all([...cards.values()].filter((c) => c.editor).map(saveBackup));
  try {
    await loadProject(await window.api.openFolder(folder));
  } catch (err) {
    status(`Could not open ${folder}: ${err.message.replace(/^.*?Error: /, '')}`);
  }
}
$('add-browser').addEventListener('click', () => openBrowser());
$('tidy').addEventListener('click', tidy);
$('fit').addEventListener('click', () => { restoreAll(); fit(); });
async function showBranch() {
  const name = await window.api.branch();
  $('branch').hidden = !name;
  $('branch').lastElementChild.textContent = name;
}

const sidebarHidden = () => document.body.classList.contains('collapsed');
// Show the sidebar with one of its views, or hide it.
function showSidebar(name) {
  document.body.classList.toggle('collapsed', !name);
  for (const view of ['explorer', 'search', 'scm', 'tests']) {
    // A floating source control view lives in its card, not in the sidebar.
    if (name && !(view === 'scm' && scmCard())) $(`${view}-view`).hidden = view !== name;
    $(`show-${view}`).classList.toggle('active', name === view);
  }
}
// As in VS Code, clicking the icon of the view already shown hides the sidebar.
for (const name of ['explorer', 'search', 'scm', 'tests']) {
  $(`show-${name}`).addEventListener('click', () => {
    if (name === 'scm' && scmCard()) return jump(scmCard());
    const current = !sidebarHidden() && !$(`${name}-view`).hidden;
    showSidebar(current ? null : name);
    if (name === 'search' && !current) search.focus();
    if (name === 'scm' && !current) scm.refresh();
  });
}

const search = createSearch({
  input: $('query'),
  include: $('include'),
  toggles: { matchCase: $('match-case'), wholeWord: $('whole-word'), regex: $('use-regex') },
  summary: $('summary'),
  list: $('results'),
  api: window.api,
  onPick: openMatch,
});

// Open the file, fly to its card and select the match.
async function openMatch(path, { line, col, length }) {
  await openFile(path);
  const card = cards.get(path);
  if (!card?.editor) return;
  jump(card);
  const { doc } = card.editor.state;
  const found = doc.line(Math.min(line, doc.lines));
  const from = Math.min(found.from + col, found.to);
  card.editor.dispatch({
    selection: { anchor: from, head: Math.min(from + length, found.to) },
    effects: EditorView.scrollIntoView(from, { y: 'center' }),
  });
  card.editor.focus();
}

const liveTests = createLiveTests({
  api: window.api,
  cards,
  root: () => root,
  trusted: () => trusted,
  settings: () => settings,
  onPick: (path, line) => openMatch(path, { line, col: 0, length: 0 }),
  onCoverage: (files) => explorer.setCoverage(files),
  report: status,
});

const commands = createCommands();
const lsp = createLsp({ api: window.api, onLocation: openMatch, report: status });
window.api.onDiagnostics((path, diagnostics) => cards.get(path)?.language?.show(diagnostics));

const scm = createScm({
  view: $('scm-view'),
  menu: $('menu'),
  api: window.api,
  onDiff: openDiff,
  onOpen: (path) => openFile(path),
  // A switch, pull or reset changes files under us.
  onTool: (name, args) => openTool(name, args),
  onFolder: (folder) => switchFolder(folder),
  onAi: (task) => askAi(task),
  onMoved: (moved) => { for (const card of cards.values()) card.view?.refresh?.(moved); },
  onChanged: () => {
    refreshFromDisk().catch(() => {});
    explorer.refresh().catch(() => {});
    showBranch();
    for (const card of cards.values()) if (card.editor) { attachBlame(card); if (card.notes) toggleNotes(card, true); }
  },
  currentFile: () => (openList.active()?.editor ? openList.active().id : cards.has(lastFile) ? lastFile : [...cards.values()].findLast((c) => c.editor)?.id),
  report: status,
});

// kind: 'staged', 'unstaged', or a commit id.
// between: [commit, commit or '' for the files on disk] compares any two states.
async function openDiff({ path, from, kind, between, label }) {
  const id = `diff:${between ? between.join('..') : kind}:${path}`;
  let versions;
  try {
    versions = between ? await window.api.git('between', ...between, path) : await window.api.git('versions', path, kind, from);
  } catch (err) {
    status(`${path}: ${err.message.replace(/^.*?Error: /, '')}`);
    return;
  }
  const old = cards.get(id);
  const rect = old && { x: old.el.offsetLeft, y: old.el.offsetTop, w: old.el.offsetWidth, h: old.el.offsetHeight };
  if (old) closeCard(old);
  const what = label ? label : kind === 'staged' ? 'staged changes' : kind === 'unstaged' ? 'changes' : `commit ${kind.slice(0, 7)}`;
  const title = el('span', { className: 'title', textContent: `${path}: ${what}`, title: `${path}: ${what}` });
  const max = el('button', { title: 'Maximize', className: 'maximize' });
  max.append(codicon('screen-full'));
  const card = makeCard(id, rect ?? freeSpot(900, 520), [codicon('diff'), title, max]);
  max.addEventListener('click', () => toggleMaximize(card));
  card.el.classList.add('diff');
  card.diff = path;
  card.label = what;
  card.diffView = createDiff(path, versions, card.body);
  if (view.z < 0.8) view.z = 1;
  reveal(card);
  changed();
}

// ---- git windows ----
const TOOLS = {
  graph: { title: 'Commit graph', icon: 'type-hierarchy-sub', size: [1180, 680], create: graphTool, keep: true },
  compose: { title: 'Commit composer', icon: 'layers', size: [980, 640], create: composeTool },
  compare: { title: 'Compare', icon: 'compare-changes', size: [760, 560], create: compareTool, many: true },
  insights: { title: 'Insights', icon: 'graph-line', size: [860, 680], create: insightsTool, keep: true },
  pulls: { title: 'Pull requests', icon: 'git-pull-request', size: [640, 620], create: pullsTool, keep: true },
  newpull: { title: 'New pull request', icon: 'git-pull-request-create', size: [560, 480], create: newPullTool },
  recovery: { title: 'Recovery', icon: 'history', size: [680, 480], create: recoveryTool },
  audit: { title: 'Audit log', icon: 'law', size: [820, 480], create: auditTool },
  rebase: { title: 'Interactive rebase', icon: 'list-ordered', size: [720, 560], create: rebaseTool },
  lines: { title: 'Stage lines', icon: 'list-selection', size: [720, 520], create: linesTool, name: (a) => `${a.staged ? 'Unstage' : 'Stage'} lines: ${nameOf(a.path)}` },
  history: { title: 'Visual history', icon: 'history', size: [820, 440], create: historyTool, many: true, name: (a) => `Visual history: ${nameOf(a.path)}` },
  kube: { title: 'Kubernetes', icon: 'symbol-constructor', size: [1200, 720], create: kubeTool, keep: true, free: true },
  kubelogs: { title: 'Logs', icon: 'output', size: [860, 480], create: kubeLogsTool, many: true, free: true, name: (a) => `Logs: ${a.title}` },
  kubeyaml: { title: 'YAML', icon: 'code', size: [760, 620], create: kubeYamlTool, many: true, free: true, name: (a) => `${a.resource.kind}: ${a.name}` },
  kubetext: { title: 'Text', icon: 'file-code', size: [700, 560], create: kubeTextTool, many: true, free: true, name: (a) => a.title },
  db: { title: 'Database', icon: 'database', size: [1200, 720], create: dbTool, keep: true, free: true },
  dbaudit: { title: 'Database audit log', icon: 'law', size: [820, 480], create: auditTool, free: true },
  clusteraudit: { title: 'Cluster audit log', icon: 'law', size: [820, 480], create: auditTool, free: true },
  commit: { title: 'Commit', icon: 'git-commit', size: [520, 520], create: commitTool, many: true, name: (a) => `Commit ${a.commit.hash.slice(0, 7)}` },
};

function openTool(name, args = {}, rect) {
  const tool = TOOLS[name];
  // Cluster windows have nothing to do with the folder, so they work without trusting it.
  if (!trusted && !tool.free) return status('Trust this folder to use this');
  if (name === 'history') args.path ??= openList.active()?.editor ? openList.active().id : lastFile;
  if (name === 'history' && !args.path) return status('Open a file first');
  const id = `tool:${name}${tool.many ? `:${JSON.stringify(args.commit?.hash ?? args)}` : ''}`;
  const old = cards.get(id);
  if (old && tool.keep) return jump(old);
  const place = old && { x: old.el.offsetLeft, y: old.el.offsetTop, w: old.el.offsetWidth, h: old.el.offsetHeight };
  if (old) closeCard(old);
  const title = tool.name?.(args) ?? tool.title;
  const max = el('button', { title: 'Maximize (double-click the title bar)', className: 'maximize' });
  max.append(codicon('screen-full'));
  const card = makeCard(id, rect ?? place ?? freeSpot(Math.max(460, Math.min(tool.size[0], viewport.clientWidth - 40)), Math.max(320, Math.min(tool.size[1], viewport.clientHeight - 40))), [codicon(tool.icon), el('span', { className: 'title', textContent: title, title }), max]);
  card.el.classList.add('tool', `tool-${name}`);
  card.tool = { name, title, icon: tool.icon, keep: tool.keep };
  max.addEventListener('click', () => toggleMaximize(card));
  card.el.querySelector('header').addEventListener('dblclick', (e) => { if (!e.target.closest('button')) toggleMaximize(card); });
  card.view = tool.create(card.body, {
    api: window.api,
    git: window.api.git,
    act: scm.act,
    state: scm.state,
    commitMenu: scm.commitMenu,
    settings: () => settings,
    aiShown,
    ai: askAi,
    aiCluster: (...where) => withAi((api) => api.kubeDiagnose(...where)),
    shell: (context, namespace, pod, container) => openTerminal(null, undefined, (cols, rows) => window.api.kube('exec', context, namespace, pod, container, cols, rows)),
    ask,
    confirm: confirmBox,
    popup: (event, items) => popup($('menu'), event, items),
    open: openTool,
    openDiff,
    openUrl: (url) => openBrowser(url),
    close: () => closeCard(card),
    report: status,
  }, args);
  raise(card.el);
  if (!rect) {
    if (view.z < 0.8) view.z = 1;
    reveal(card);
  }
  changed();
}

// ---- AI ----
const AI_NAMES = { claude: 'Claude Code', cursor: 'Cursor' };
const aiShown = () => !!settings['ai.provider'] || !locked.includes('ai.provider');
// Resolves the answer, or null when it was declined or failed.
const askAi = (task, ...args) => withAi((api) => api.ai(task, ...args));
async function withAi(work) {
  if (!settings['ai.provider']) {
    const found = await window.api.aiAvailable();
    if (!found.length) { status('AI needs the claude or cursor-agent command-line tool, installed and signed in'); return null; }
    const provider = found.length === 1 ? found[0] : await ask('Use which assistant?', found.map((f) => ({ label: AI_NAMES[f], value: f })));
    if (!provider) return null;
    if (!(await confirmBox(`Turn on AI help with ${AI_NAMES[provider]}? When you press an AI button, what it concerns (commits, changes or a pod's state) is sent to that service through your own signed-in tool. Files and values that look like secrets are removed first. You can turn this off in settings.`, { ok: 'Turn on' }))) return null;
    applySettings(await window.api.saveSettings({ 'ai.provider': provider }));
  }
  status(`${AI_NAMES[settings['ai.provider']]} is working…`);
  document.body.classList.add('ai-busy');
  try {
    const answer = await work(window.api);
    status('The assistant answered. Check it before using it');
    return answer;
  } catch (err) {
    status(clean(err));
    return null;
  } finally {
    document.body.classList.remove('ai-busy');
  }
}

const settingsDialog = createSettings({ api: window.api, commands, onChange: applySettings });
function applySettings({ values, locked: fixed = [] }) {
  settings = values;
  locked = fixed;
  $('ai-message').hidden = !aiShown();
  $('show-kube').hidden = !values['kubernetes.enabled'];
  $('show-db').hidden = !values['database.enabled'];
  document.querySelector('[data-tool=pulls]').hidden = !values['integrations.enabled'];
  $('show-tests').hidden = !values['tests.enabled'];
  commands.setOverrides(values.keybindings);
  for (const card of cards.values()) { card.applySettings?.(values); attachBlame(card); }
  for (const id of ['show-terminal', 'add-terminal']) $(id).hidden = !values['terminal.enabled'];
  if (!values['terminal.enabled']) terminals.show(false);
}

async function trustFolder() {
  await window.api.trust();
  trusted = true;
  $('trust').hidden = true;
  for (const card of cards.values()) if (card.editor) { attachLanguage(card).catch(() => {}); attachBlame(card); }
  explorer.refresh();
  showBranch();
  scm.refresh();
}
$('trust-folder').addEventListener('click', trustFolder);
// The window asks before closing over unsaved work or a running program.
let asking = false;
window.api.onConfirmClose(async (message) => {
  if (asking) return;
  asking = true;
  if (await confirmBox(message, { ok: 'Close', cancel: 'Keep open', danger: true })) await window.api.closeConfirmed();
  asking = false;
});
$('win-minimize').addEventListener('click', () => window.api.minimizeWindow());
$('win-maximize').addEventListener('click', () => window.api.maximizeWindow());
$('win-close').addEventListener('click', () => window.api.closeWindow());
window.api.onMaximized((maximized) => {
  $('win-maximize').firstElementChild.className = `codicon codicon-chrome-${maximized ? 'restore' : 'maximize'}`;
});
$('show-kube').addEventListener('click', () => openTool('kube'));
$('show-db').addEventListener('click', () => openTool('db'));
$('open-settings').addEventListener('click', () => settingsDialog.open());

function findSelected() {
  showSidebar('search');
  const card = [...cards.values()].find((c) => c.el.contains(document.activeElement));
  const range = card?.editor?.state.selection.main;
  const text = range && card.editor.state.sliceDoc(range.from, range.to);
  search.focus(text && !text.includes('\n') ? text : '');
}

const focused = () => [...cards.values()].find((c) => c.el.contains(document.activeElement));
commands.add(
  { id: 'palette', title: 'Show all commands', key: 'Ctrl+Shift+P', inTerminal: true, run: () => commands.open() },
  { id: 'file.find', title: 'Go to file', key: 'Ctrl+P', run: () => { showSidebar('explorer'); $('filter').select(); } },
  { id: 'file.search', title: 'Search in files', key: 'Ctrl+Shift+F', run: findSelected },
  { id: 'file.save', title: 'Save file', run: () => { const c = focused(); if (c?.editor) save(c); } },
  { id: 'file.saveAll', title: 'Save all files', key: 'Ctrl+Alt+S', run: async () => { for (const c of [...cards.values()]) if (c.dirty) await save(c); } },
  { id: 'file.new', title: 'New file', run: () => { showSidebar('explorer'); explorer.add('file'); } },
  { id: 'folder.open', title: 'Open folder', run: () => $('open').click() },
  { id: 'folder.trust', title: 'Trust this folder', run: trustFolder },
  { id: 'view.explorer', title: 'Show explorer', key: 'Ctrl+Shift+E', run: () => showSidebar('explorer') },
  { id: 'view.scm', title: 'Show source control', key: 'Ctrl+Shift+G', run: showScm },
  { id: 'view.sidebar', title: 'Toggle sidebar', key: 'Ctrl+B', run: () => showSidebar(sidebarHidden() ? 'explorer' : null) },
  { id: 'view.terminal', title: 'Toggle terminal panel', key: 'Ctrl+`', inTerminal: true, run: () => settings['terminal.enabled'] !== false && terminals.toggle() },
  { id: 'follow', title: 'Follow changes (agents and tools)', key: 'Ctrl+Shift+A', inTerminal: true, run: () => follow.toggle() },
  { id: 'view.tests', title: 'Show live tests', key: 'Ctrl+Shift+T', run: () => showSidebar('tests') },
  { id: 'tests.toggle', title: 'Live tests: Start or stop', run: () => liveTests.toggle() },
  { id: 'tests.all', title: 'Live tests: Run all', run: () => liveTests.runAll() },
  { id: 'git.float', title: 'Git: Open source control on canvas', run: () => floatScm() },
  { id: 'git.graph', title: 'Git: Commit graph', key: 'Ctrl+Shift+L', run: () => openTool('graph') },
  { id: 'db', title: 'Database: Open a connection', key: 'Ctrl+Shift+D', run: () => settings['database.enabled'] !== false && openTool('db') },
  { id: 'kube', title: 'Kubernetes: Open a cluster', key: 'Ctrl+Shift+K', run: () => settings['kubernetes.enabled'] !== false && openTool('kube') },
  { id: 'git.compose', title: 'Git: Compose commits from your changes', run: () => openTool('compose') },
  { id: 'git.compare', title: 'Git: Compare branches, tags or commits', run: () => openTool('compare') },
  { id: 'git.pulls', title: 'Git: Pull requests', run: () => openTool('pulls') },
  { id: 'git.insights', title: 'Git: Insights', run: () => openTool('insights') },
  { id: 'git.history', title: 'Git: Visual history of the current file', run: () => openTool('history') },
  { id: 'git.blame', title: 'Git: Blame every line of the current file', run: () => { const c = focused() ?? cards.get(lastFile); if (c?.editor) toggleNotes(c); } },
  { id: 'git.undo', title: 'Git: Undo the last step', run: () => scm.undo() },
  { id: 'git.patch', title: 'Git: Apply patch from clipboard', run: () => scm.applyPatch() },
  { id: 'git.recovery', title: 'Git: Recovery', run: () => openTool('recovery') },
  { id: 'git.audit', title: 'Git: Audit log', run: () => openTool('audit') },
  { id: 'git.switch', title: 'Git: Switch branch', run: () => scm.switchBranch() },
  { id: 'git.fetch', title: 'Git: Fetch', run: () => scm.fetch() },
  { id: 'git.pull', title: 'Git: Pull', run: () => scm.pull() },
  { id: 'git.push', title: 'Git: Push', run: () => scm.push() },
  { id: 'git.stash', title: 'Git: Stash all changes', run: () => scm.stash() },
  { id: 'canvas.terminal', title: 'New terminal on canvas', run: () => openTerminal() },
  { id: 'canvas.browser', title: 'New browser preview', run: () => openBrowser() },
  { id: 'canvas.tidy', title: 'Tidy layout', run: tidy },
  { id: 'canvas.fit', title: 'Fit all cards', run: () => { restoreAll(); fit(); } },
  { id: 'canvas.close', title: 'Close current card', key: 'Ctrl+W', run: () => focused()?.el.querySelector('header button[title="Close"]').click() },
  { id: 'settings', title: 'Open settings', key: 'Ctrl+,', run: () => settingsDialog.open() },
  { id: 'diagnostics', title: 'Export diagnostics', run: async () => { status(`Diagnostics saved to ${await window.api.exportDiagnostics()}`); } },
);

// Icon buttons are named by their tooltip for screen readers.
const nameButtons = () => {
  for (const b of document.querySelectorAll('button[title]')) {
    const words = b.textContent.trim();
    if (!words && !b.hasAttribute('aria-label')) b.setAttribute('aria-label', b.title);
    else if (words && b.getAttribute('aria-label') === b.title) b.removeAttribute('aria-label'); // its own words are its name
  }
};
new MutationObserver(nameButtons).observe(document.body, { childList: true, subtree: true });
nameButtons();

const startSession = createSessions({
  settings: () => settings,
  appKey: (e) => commands.takes(e),
  menu: $('menu'),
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
// Keep the tree and git badges current with changes made outside the app.
setInterval(() => root && document.hasFocus() && (showBranch(), scm.refresh(), explorer.refresh().catch(() => {})), 3000);
window.addEventListener('focus', () => root && explorer.refresh().catch(() => {}));

applyView();
window.api.settings().then(applySettings).then(window.api.initial).then(loadProject).catch((err) => status(err.message));
