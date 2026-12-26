import { edges, columns } from './graph.mjs';
import { createExplorer } from './explorer.mjs';
import { createOpenList } from './openlist.mjs';
import { createSearch } from './search.mjs';
import { createCommands } from './commands.mjs';
import { createSettings } from './settings.mjs';
import { createShortcuts } from './shortcuts.mjs';
import { createLsp } from './lsp.mjs';
import { createTasks } from './tasks.mjs';
import { createDebug, debugTool, debuggable } from './debug.mjs';
import { createScm, createDiff } from './scm.mjs';
import { annotateExtension, blameExtension } from './blame.mjs';
import { graphTool } from './graphview.mjs';
import { composeTool, linesTool, rebaseTool } from './rewrite.mjs';
import { mergeTool } from './mergeeditor.mjs';
import { auditTool, commitTool, compareTool, historyTool, insightsTool, newPullTool, pullsTool, recoveryTool } from './inspect.mjs';
import { clean, nameOf } from './gitui.mjs';
import { dbTool } from './db.mjs';
import { mcpTool } from './mcp.mjs';
import { kubeLogsTool, kubeTextTool, kubeTool, kubeYamlTool } from './kube.mjs';
import { ask, confirmBox, infoBox, pickFolder, popup } from './ask.mjs';
import { createFollow } from './follow.mjs';
import { createLiveTests } from './livetests.mjs';
import { createQuality } from './quality.mjs';
import { qualityTool } from './quality-window.mjs';
import { EditorView } from '@codemirror/view';
import { createEditor, breadcrumbs } from './editor.mjs';
import { attachPreview } from './markdown.mjs';
import { isMarkdown } from './mdlib.mjs';
import { attachDiagram, convertInEditor, setDiagramSettings } from './diagram.mjs';
import { diagramsTool } from './diagramnew.mjs';
import { createDiagramsPanel } from './diagrampanel.mjs';
import wikilib from '../shared/wikilib.js';
import { createWikiState } from './wikistate.mjs';
import { createWikiPanel } from './wikipanel.mjs';
import { createFactory } from './factory.mjs';
import { createAgentsPanel } from './agentspanel.mjs';
import { createPageChrome, replaceText } from './wikipage.mjs';
import { decisionsTool } from './wikidecisions.mjs';
import { parlamentTool } from './parlament.mjs';
import { isDiagram } from './diagramlib.mjs';
import { createSessions, createTerminalPanel } from './terminal.mjs';
import { runCommandFor } from './termfind.mjs';
import { codicon, fileIcon } from './icons.mjs';
import { onTheme, setColorTheme, setThemeMode } from './theme.mjs';
import { allThemes, readTheme } from './themes.mjs';
import { createGitExtras } from './gitextra.mjs';
import { createProblems } from './problems.mjs';
import { createOutline } from './outline.mjs';
import { conflictCount, goToConflict } from './conflicts.mjs';
import { languageKey, setAssociations } from './languages.mjs';
import { builtinSnippets, snippetSource } from './snippets.mjs';
import { createQuickOpen } from './quickopen.mjs';
import { createNavHistory } from './navhistory.mjs';
import { createStatusPickers } from './statusbar.mjs';
import { editorCommands } from './editcommands.mjs';
import { fallbackSymbols } from './symbols.mjs';
import { createMenuBar } from './menus.mjs';
import { enclosingSymbols } from './crumbs.mjs';
import { nextDiagnostic, previousDiagnostic } from '@codemirror/lint';
import { createCompare } from './compare.mjs';
import { createTimeline, merge as mergeTimeline } from './timeline.mjs';
import { createImageView } from './imageview.mjs';
import { workbenchCommands } from './wbcommands.mjs';
import { welcomeTool } from './welcome.mjs';
import { planDrop } from './dropfiles.mjs';
import { changesIn, goToChange, linesToStage, quickDiff, revertOf } from './quickdiff.mjs';
import { appliesTo, insertSnippet, languageIds, setUserSnippets, userSnippets } from './usersnippets.mjs';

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

// Where you have been (Go Back, Go Forward), the files used last (Quick Open) and the names of encodings.
// The person's own snippets, from their files; read again when one of those files is saved.
const isSnippetFile = (path) => path.startsWith('user:snippets/') || (path.startsWith('.vscode/') && path.endsWith('.code-snippets')) || path.startsWith('.atelier/snippets/');
async function loadSnippets() {
  try { setUserSnippets(await window.api.snippets(), root ? root.split('/').pop() : ''); } catch { setUserSnippets([]); }
}
// Colour themes: the built-in ones, and the files the person added (VS Code's format).
let userThemes = [];
async function loadThemes() {
  try {
    const { themes, problems } = await window.api.themes();
    const found = [];
    for (const { file, json } of themes) {
      const { theme, problems: notes } = readTheme(json, file.replace(/\.json$/, ''));
      if (theme) found.push({ ...theme, id: found.some((t) => t.id === theme.id) ? `${theme.id}-${found.length}` : theme.id, notes });
      else problems.push({ file, error: notes[0] ?? 'not a theme' });
    }
    userThemes = found;
    setColorTheme(settings['workbench.colorTheme'], userThemes);
    if (problems.length) status(`Colour theme ${problems[0].file}: ${problems[0].error}`);
  } catch (err) { status(err.message); }
}
async function pickTheme() {
  const current = settings['workbench.colorTheme'] || '';
  const label = (t) => `${t.type.startsWith('hc') ? 'high contrast ' : ''}${/light/.test(t.type) ? 'light' : 'dark'}${t.id.startsWith('user:') ? ' · yours' : ''}${t.id === current ? ' · current' : ''}`;
  const pick = await ask('Select colour theme', [
    { label: 'Default for the mode', detail: 'Dark Modern or Light Modern, as "Colour theme: dark, light or follow the computer" says', value: '' },
    ...allThemes(userThemes).map((t) => ({ label: t.label, detail: label(t), value: t.id })),
  ]);
  if (pick !== null) applySettings(await window.api.saveSettings({ 'workbench.colorTheme': pick }));
}
const nav = createNavHistory();
let navigating = false;
const recentFiles = []; // paths, the one used last first
const touch = (path) => {
  const i = recentFiles.indexOf(path);
  if (i >= 0) recentFiles.splice(i, 1);
  recentFiles.unshift(path);
  recentFiles.length = Math.min(recentFiles.length, 50);
};
const encodingNames = new Map([['utf8', 'UTF-8']]);
window.api.encodings().then((list) => { for (const e of list) encodingNames.set(e.id, e.label); }).catch(() => {});
let linkFrame;

// What was said in the status line, kept so a message that went by can be read again.
const notices = [];
const status = (text) => {
  $('status').textContent = text;
  if (text && notices.at(-1) !== text) { notices.push(text); if (notices.length > 100) notices.shift(); }
};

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
    if (card.editor && !navigating) nav.record(currentPlace()); // where you were, before this card takes focus
    if (card.editor) { touch(card.id); lastFile = card.id; if (!card.user) scm.showFile(card.id); }
    raise(node);
    if (card.editor && !card.user) explorer.reveal(card.id);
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
const closedFiles = []; // files closed lately, for Reopen closed editor
async function closeCard(card) {
  if (card.dirty) {
    if (!(await confirmBox(`${card.id} has unsaved changes. Discard them?`, { ok: 'Discard', danger: true }))) return;
    if (cards.get(card.id) !== card) return;
    forgetBackup(card);
  }
  if (card.editor && !card.mirrorOf && !card.diff && !closedFiles.includes(card.id)) { closedFiles.push(card.id); if (closedFiles.length > 30) closedFiles.shift(); }
  card.language?.close();
  card.diffView?.destroy();
  card.view?.dispose?.();
  card.preview?.dispose();
  for (const other of [...cards.values()]) if (other.mirrorOf === card) closeCard(other);
  card.mirrorHandle?.destroy();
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
// New windows open at 70% of the canvas on screen, however far it is zoomed out (down to 50%).
// A panel that belongs in a narrow column, such as source control, asks to keep its own size.
function freeSpot(w, h, roomy = true) {
  if (roomy) {
    const z = Math.max(view.z, 0.5);
    w = Math.max(w, Math.round((viewport.clientWidth * 0.7) / z));
    h = Math.max(h, Math.round((viewport.clientHeight * 0.7) / z));
  }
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

// Changed lines in the margin, against what git has staged; again when git changes something.
// Staging or putting back just the changes under the selection, or under the cursor when nothing is selected.
async function changesInSelection(what) {
  const card = activeCard();
  if (!card?.editor || !trusted || card.user) return status('Put the cursor in a file of the project');
  const { from, to } = card.editor.state.selection.main;
  const doc = card.editor.state.doc;
  const first = doc.lineAt(from).number;
  const last = doc.lineAt(to).number - (to > from && doc.lineAt(to).from === to ? 1 : 0); // a selection ending at the start of a line does not take it
  if (what === 'revert') {
    const found = changesIn(card.quick?.changes(card.editor) ?? [], first, Math.max(first, last));
    if (!found.length) return status('There are no changes in the selection');
    card.editor.dispatch({ changes: found.map((c) => revertOf(card.editor.state, c)), scrollIntoView: true });
    return status(`Put back ${found.length === 1 ? 'one change' : `${found.length} changes`}; save to keep it`);
  }
  if (card.dirty) await save(card);
  try {
    const { hunks, mark } = await window.api.git('hunks', card.id);
    const lines = linesToStage(hunks, first, Math.max(first, last));
    if (!lines.length) return status('There are no unstaged changes in the selection');
    await window.api.git('stageLines', card.id, lines, mark, false);
    scm.refresh();
    attachQuickDiff(card);
    status(`Staged ${lines.length === 1 ? 'one line' : `${lines.length} lines`} of ${card.id}`);
  } catch (err) {
    status(err.message.replace(/^.*?Error: /, ''));
  }
}

function attachQuickDiff(card) {
  if (!card.setQuickDiff) return;
  const wanted = trusted && settings['scm.diffDecorations'] !== 'none' && !card.large;
  if (!wanted || card.user) {
    if (card.quick) { card.setQuickDiff([]); card.quick = null; }
    return;
  }
  if (!card.quick) {
    card.quick = quickDiff({ load: () => window.api.git('baseText', card.id) });
    card.setQuickDiff(card.quick.extension);
  } else card.quick.refresh(card.editor);
}

// The symbols the cursor is inside, after the path: Widget > render. They come from the language server when there is
// one, otherwise from the shape of the text; asked again only when the text changed.
function scheduleCrumbs(card, changed) {
  clearTimeout(card.crumbTimer);
  card.crumbTimer = setTimeout(async () => {
    if (!card.crumbs?.isConnected || !card.editor) return;
    try {
      if (changed || !card.symbolCache) {
        const found = card.language ? await card.language.outline().catch(() => []) : [];
        card.symbolCache = found.length ? found : fallbackSymbols(card.id, card.text());
      }
      const head = card.editor.state.selection.main.head;
      const line = card.editor.state.doc.lineAt(head).number;
      const inside = enclosingSymbols(card.symbolCache, line);
      card.crumbs.replaceChildren(...card.pathCrumbs, ...inside.flatMap((s) => {
        const crumb = el('span', { className: 'crumb symbol', textContent: s.name, title: `${s.kind ?? ''} ${s.name}`.trim() });
        crumb.addEventListener('click', () => openMatch(card.id, { line: s.line, col: s.col ?? 0, length: 0 }));
        return [codicon('chevron-right'), crumb];
      }));
    } catch { /* the path alone is enough */ }
  }, changed ? 500 : 150);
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
  if (!trusted || card.language || card.large || card.user) return; // a large file gets no language server, and a file of the person's own has no project
  const language = await lsp.attach(card.editor, card.server, () => card.id);
  if (!cards.has(card.id)) language?.close();
  else { card.language = language; language?.ready(); }
}

const opening = new Set();

async function openFile(path, rect) {
  if (cards.has(path)) { touch(path); return reveal(cards.get(path)); }
  if (opening.has(path)) return;
  opening.add(path);
  const forRoot = root;
  try {
    const { text, mtime, encoding = 'utf8', large = false } = await window.api.read(path);
    if (root !== forRoot) return;
    const name = el('div', { className: 'card-name' });
    const max = el('button', { title: 'Maximize (double-click the title bar)', className: 'maximize' });
    max.append(codicon('screen-full'));
    const notes = el('button', { title: 'Blame every line', className: 'notes' });
    notes.append(codicon('git-commit'));
    notes.setAttribute('aria-pressed', 'false');
    const split = el('button', { title: 'Open another view of this file beside it', className: 'split' });
    split.append(codicon('split-horizontal'));
    const card = makeCard(path, rect ?? (isDiagram(path) ? freeSpot(1000, 560) : freeSpot(640, 460)), [name, el('span', { className: 'spacer' }), split, notes, max]);
    notes.addEventListener('click', () => toggleNotes(card));
    split.addEventListener('click', () => openMirror(card));
    card.el.classList.add('code');
    const header = card.el.querySelector('header');
    const close = header.lastElementChild; // beside maximize; shows a dot while unsaved
    close.classList.add('file-close');
    close.append(codicon('circle-filled'));
    name.append(fileIcon(path), el('span', { className: 'title' }), el('span', { className: 'git' }));
    max.addEventListener('click', () => toggleMaximize(card));
    header.addEventListener('dblclick', (e) => { if (!e.target.closest('button')) toggleMaximize(card); });
    card.mtime = mtime;
    card.user = path.startsWith('user:'); // one of the person's own files (snippets), not in the folder
    const crumbs = el('div', { className: 'crumbs' });
    card.body.before(crumbs);
    card.crumbs = crumbs;
    const editor = createEditor({
      path,
      text,
      parent: card.body,
      onSave: () => save(card),
      settings,
      encoding: { id: encoding, label: encodingNames.get(encoding) ?? 'UTF-8' },
      large,
      onStatus: (kind, api) => statusPick(kind, api, card),
      onLink: (url) => openBrowser(url),
      onJump: (line) => { if (!navigating) nav.record({ path: card.id, line, col: 0 }); },
      extensions: [...debug.extensions(path), EditorView.updateListener.of((u) => { if (u.docChanged || u.selectionSet) scheduleCrumbs(card, u.docChanged); })],
      onChange: () => { if (!card.reloading) { setDirty(card, true); scheduleBackup(card); scheduleAutoSave(card); if (!$('outline-view').hidden && openList.active() === card) outline.refresh(false); changed(); } },
    });
    card.server = editor.server;
    card.applySettings = editor.applySettings;
    card.setDetailed = editor.setDetailed;
    card.setBlame = editor.setBlame;
    card.setReview = editor.setReview;
    card.setNotes = editor.setNotes;
    card.setQuickDiff = editor.setQuickDiff;
    card.beforeSave = editor.beforeSave;
    card.editorApi = editor;
    card.encoding = encoding;
    card.large = large;
    if (large) status(`${path} is large, so colouring, language features and the minimap are off`);
    card.setDark = editor.setDark;
    card.openMirror = editor.mirror;
    attachBlame(card);
    detail(card);
    attachQuickDiff(card);
    card.editor = editor.view;
    card.conflicted = conflictCount(card.editor) > 0;
    debug.attach(path, editor.view);
    if (isMarkdown(path)) {
      card.preview = attachPreview(card, {
        path,
        api: window.api,
        open: {
          url: (address) => openBrowser(address),
          newPage: (title) => newWikiPage({ title, template: 'page', folder: '' }),
          file: async (target, anchor) => {
            await openFile(target);
            const found = cards.get(target);
            if (!found) return;
            jump(found);
            if (found.preview && anchor) found.preview.scrollTo(anchor);
          },
        },
        diagrams: () => settings['diagrams.enabled'] !== false,
        wiki: () => wikiState.forMarkdown(),
        chrome: pageChrome,
      });
      // Beside the other buttons, before maximize.
      card.el.querySelector('header .notes')?.before(card.preview.button);
    } else if (isDiagram(path) && settings['diagrams.enabled'] !== false) {
      // A Mermaid file: the diagram beside the text, with zoom and export.
      card.preview = attachDiagram(card, {
        api: window.api,
        notify: status,
        menu: $('menu'),
        saveTheme: async (theme) => applySettings(await window.api.saveSettings({ 'diagrams.theme': theme })),
      });
      card.el.querySelector('header .notes')?.before(card.preview.button);
    }
    card.text = editor.text;
    // Saving when focus leaves the file, if that is how the person wants it.
    card.el.addEventListener('focusout', (e) => {
      if (settings['files.autoSave'] === 'onFocusChange' && card.dirty && !card.el.contains(e.relatedTarget)) save(card, { auto: true });
    });
    if (!card.user) { liveTests.attach(card); quality.attach(card); }
    card.setPath = () => {
      const title = name.querySelector('.title');
      title.textContent = card.id.slice(card.id.lastIndexOf('/') + 1);
      title.title = card.id;
      name.querySelector('.icon').replaceWith(fileIcon(card.id));
      card.pathCrumbs = breadcrumbs(card.id, (p) => { if (!card.user) explorer.reveal(p); });
      crumbs.replaceChildren(...card.pathCrumbs);
      scheduleCrumbs(card, true);
      editor.setPath(card.id);
    };
    card.setPath();
    card.el.append(editor.status);
    showGit(card);
    attachLanguage(card).catch(() => {});
    raise(card.el);
    touch(path);
    if (!rect) reveal(card);
    explorer.draw();
    changed();
  } catch (err) {
    // A picture is shown as a picture; other files that are not text are said to be so.
    if (/Binary file/.test(err.message) && !cards.has(path)) openBinary(path, rect);
    else status(`${path}: ${err.message.replace(/^.*Error: /, '')}`);
  } finally {
    opening.delete(path);
  }
}

const PICTURE = /\.(?:png|jpe?g|gif|webp|bmp|ico|svg)$/i;
async function openBinary(path, rect) {
  if (PICTURE.test(path)) return openImage(path, rect);
  status(`${path} is not a text file, so it is not shown here. Right-click it in the explorer to reveal it in the file manager`);
  return undefined;
}

// A picture in a card, with zoom.
async function openImage(path, rect) {
  if (cards.has(path)) return reveal(cards.get(path));
  let src;
  try {
    src = await window.api.image(path);
  } catch (err) {
    return status(`${path}: ${String(err.message).replace(/^.*?Error: /, '')}`);
  }
  const max = el('button', { title: 'Maximize (double-click the title bar)', className: 'maximize' });
  max.append(codicon('screen-full'));
  const card = makeCard(path, rect ?? freeSpot(560, 440), [fileIcon(path), el('span', { className: 'title', textContent: path.slice(path.lastIndexOf('/') + 1), title: path }), el('span', { className: 'spacer' }), max]);
  card.el.classList.add('image');
  card.image = true;
  max.addEventListener('click', () => toggleMaximize(card));
  card.el.querySelector('header').addEventListener('dblclick', (e) => { if (!e.target.closest('button')) toggleMaximize(card); });
  card.view = createImageView(card.body, { src, name: path, bytes: Math.round((src.length - src.indexOf(',') - 1) * 0.75) });
  raise(card.el);
  if (!rect) reveal(card);
  explorer.draw();
  changed();
  return undefined;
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

async function save(card, { auto = false } = {}) {
  if (card.saving) return;
  card.saving = true;
  try {
    await saveNow(card, auto);
  } finally {
    card.saving = false;
  }
}

async function saveNow(card, auto) {
  // The file had conflicts when it was opened or changed on disk, and none are left in the editor now.
  const resolvedAll = card.conflicted && conflictCount(card.editor) === 0;
  // An automatic save leaves the text alone: no formatting under the cursor, no question about an
  // overwrite. The person saves by hand when the file changed on disk.
  // What the settings ask to run on a save by hand: kinds of action (organize imports, fix all), then formatting.
  if (!auto && card.language) for (const kind of settings['editor.codeActionsOnSave'] ?? []) await card.language.runKind?.(kind.trim(), { quiet: true });
  if (!auto && settings['editor.formatOnSave'] && card.language) await card.language.format({ quiet: true });
  // Trimming spaces and the final line break, as settings ask; an automatic save leaves the text alone.
  if (!auto) card.beforeSave?.(settings);
  let result;
  try {
    result = await window.api.write(card.id, card.text(), card.mtime, card.encoding);
  } catch (err) {
    status(`Could not save ${card.id}: ${err.message.replace(/^.*?Error: /, '')}`);
    return;
  }
  if (result.conflict && auto) {
    status(`${card.id} changed on disk, so it was not saved automatically. Save it yourself to choose.`);
    return;
  }
  if (result.conflict) {
    if (!(await confirmBox(`${card.id} changed on disk. Overwrite it with your version?`, { ok: 'Overwrite', danger: true }))) return;
    result = await window.api.write(card.id, card.text(), null, card.encoding);
  }
  card.mtime = result.mtime;
  setDirty(card, false);
  forgetBackup(card);
  if (wikiState.isPage(card.id)) wikiState.refresh();
  if (isSnippetFile(card.id)) loadSnippets();
  if (!$('timeline-view').hidden) timeline.refresh();
  follow.saved(card.id, card.editor.state.doc.toString());
  if (resolvedAll) card.conflicted = false;
  status(result.note ? `${card.id}: ${result.note}` : resolvedAll ? `Saved ${card.id}. Every conflict in it is resolved; stage it in Source Control to finish.` : `${auto ? 'Saved automatically' : 'Saved'} ${card.id}`);
  // Reload previews that have no hot reload of their own.
  for (const c of cards.values()) if (c.web && c.autoReload) c.web.reload();
}

// ---- auto save ----
function scheduleAutoSave(card) {
  clearTimeout(card.autoSave);
  if (settings['files.autoSave'] !== 'afterDelay') return;
  card.autoSave = setTimeout(() => { if (card.dirty && cards.has(card.id)) save(card, { auto: true }); }, Math.max(200, Number(settings['files.autoSaveDelay']) || 1000));
}
window.addEventListener('blur', async () => {
  if (settings['files.autoSave'] !== 'onFocusChange') return;
  for (const card of [...cards.values()]) if (card.dirty && card.editor) await save(card, { auto: true });
});

// ---- another view of a file ----
// A second editor on the same text, for reading one part while working in another. It is not a file of
// its own: it has no save, no backup and is not remembered with the layout.
function openMirror(card) {
  if (!card.openMirror) return;
  let n = 1;
  while (cards.has(`split:${n}:${card.id}`)) n++;
  const title = el('span', { className: 'title', textContent: `${card.id.slice(card.id.lastIndexOf('/') + 1)} (view ${n + 1})`, title: `${card.id} (another view of the same text)` });
  const max = el('button', { title: 'Maximize (double-click the title bar)', className: 'maximize' });
  max.append(codicon('screen-full'));
  const rect = { x: card.el.offsetLeft + card.el.offsetWidth + 40, y: card.el.offsetTop, w: card.el.offsetWidth, h: card.el.offsetHeight };
  const other = makeCard(`split:${n}:${card.id}`, rect, [fileIcon(card.id), title, max]);
  other.el.classList.add('mirror');
  other.mirrorOf = card;
  other.mirrorHandle = card.openMirror(other.body);
  other.focus = () => other.mirrorHandle.view.focus();
  max.addEventListener('click', () => toggleMaximize(other));
  other.el.querySelector('header').addEventListener('dblclick', (e) => { if (!e.target.closest('button')) toggleMaximize(other); });
  raise(other.el);
  reveal(other);
  changed();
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
    const { text, mtime: fresh } = await window.api.read(card.id, card.encoding);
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
    card.conflicted = conflictCount(card.editor) > 0; // a merge may have just written markers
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
  const card = makeCard('scm', rect ?? freeSpot(420, 640, false), [codicon('source-control'), el('span', { className: 'title', textContent: 'Source control' }), dock, max]);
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
    cards: [...cards.values()].filter((c) => !c.diff && !c.mirrorOf && !c.term?.fleeting && (!c.tool || c.tool.keep)).map((c) => ({
      ...(c.restore
        ? { x: c.restore.x, y: c.restore.y, w: c.restore.w, h: c.restore.h }
        : { x: c.el.offsetLeft, y: c.el.offsetTop, w: c.el.offsetWidth, h: c.el.offsetHeight }),
      ...(c.web ? { url: c.url, autoReload: c.autoReload } : c.editor ? { path: c.id } : c.image ? { image: c.id } : c.scm ? { scm: true } : c.tool ? { tool: c.tool.name } : { terminal: true }),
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
    nav.rename(from, to);
    for (const card of under(from)) {
      const unsaved = card.dirty;
      if (unsaved) forgetBackup(card);
      card.language?.close();
      card.language = null;
      cards.delete(card.id);
      card.id = to + card.id.slice(from.length);
      cards.set(card.id, card);
      card.setPath();
      card.preview?.refresh();
      if (unsaved) saveBackup(card);
      attachLanguage(card).catch(() => {});
    }
    changed();
  },
  // With dryRun, only counts the open files that have unsaved edits.
  onRemoved: (path, dryRun) => {
    if (dryRun) return under(path).filter((c) => c.dirty).length;
    nav.forget(path);
    for (const card of under(path)) { setDirty(card, false); forgetBackup(card); closeCard(card); }
    return 0;
  },
  onChange: () => changed(),
  onStatus: () => { for (const card of cards.values()) if (card.editor) showGit(card); openList.draw(); },
  onFindIn: (folder) => { showSidebar('search'); search.focus('', folder); },
  onNewDiagram: (folder) => newDiagram({ folder }),
  // A file renamed here: the language server says what imports of it to change, and the person says yes.
  beforeRename: (from, to) => updateImportsFor(from, to),
  onTerminal: (folder) => { if (settings['terminal.enabled'] === false) return status('The terminal is turned off'); terminals.add(undefined, { cwd: folder }); },
  onCompare: (a, b) => openCompare(a, b),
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
  wikiState.reset();
  if (project.settings) applySettings(project.settings); // this folder's own settings, on top of the person's
  loadSnippets();
  $('trust').hidden = trusted;
  scm.reset();
  nav.clear();
  $('folder').textContent = root.split('/').pop();
  showBranch();
  $('folder').title = root;
  document.title = `${root.split('/').pop()} - Atelier`;
  $('window-title').textContent = document.title;
  search.reset();
  debug.load();
  follow.stop();
  liveTests.reset();
  quality.reset();
  await explorer.open(project.layout?.expanded);
  view = project.layout?.view ?? { x: 40, y: 40, z: 1 };
  for (const c of project.layout?.cards ?? []) {
    const rect = { x: c.x, y: c.y, w: c.w, h: c.h };
    if (c.path) await openFile(c.path, rect);
    else if (c.image) await openImage(c.image, rect);
    else if (c.scm) floatScm(rect);
    else if (c.tool) {
      const name = c.tool === 'agents' ? 'parlament' : c.tool;
      if (name === 'parlament') {
        if (!cards.has('tool:parlament') && (canDebate() || settings['agents.enabled'] !== false))
          openTool(name, { tab: c.tool === 'agents' ? 'agents' : undefined }, rect);
      } else if (TOOLS[name]?.keep && (trusted || TOOLS[name].free) && !(name === 'kube' && !settings['kubernetes.enabled']) && !(name === 'decisions' && settings['wiki.enabled'] === false)) openTool(name, {}, rect);
    }
    else if (c.terminal) await openTerminal(null, rect); // a new shell in the old place
    else openBrowser(c.url, rect, c.autoReload);
  }
  explorer.draw();
  applyView();
  restoring = false;
  await restoreBackups(project.backups);
  changed();
  scm.refresh();
  liveTests.auto();
  quality.auto();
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
  for (const view of ['explorer', 'search', 'scm', 'problems', 'outline', 'timeline', 'diagrams', 'wiki', 'quality']) {
    // A floating source control view lives in its card, not in the sidebar.
    if (name && !(view === 'scm' && scmCard())) $(`${view}-view`).hidden = view !== name;
    $(`show-${view}`).classList.toggle('active', name === view);
  }
}
// As in VS Code, clicking the icon of the view already shown hides the sidebar.
for (const name of ['explorer', 'search', 'scm', 'problems', 'outline', 'timeline', 'diagrams', 'wiki']) {
  $(`show-${name}`).addEventListener('click', () => {
    if (name === 'scm' && scmCard()) return jump(scmCard());
    const current = !sidebarHidden() && !$(`${name}-view`).hidden;
    showSidebar(current ? null : name);
    if (name === 'search' && !current) search.focus();
    if (name === 'scm' && !current) scm.refresh();
    if (name === 'outline' && !current) outline.refresh();
    if (name === 'timeline' && !current) timeline.refresh();
    if (name === 'diagrams' && !current) diagramsPanel.refresh();
    if (name === 'wiki' && !current) { wikiState.refresh(); wikiPanel.focus(); }

  });
}

const search = createSearch({
  input: $('query'),
  include: $('include'),
  replacement: $('replacement'),
  replaceAll: $('replace-all'),
  undo: $('undo-replace'),
  exclude: $('exclude'),
  clear: $('search-clear'),
  collapse: $('search-collapse'),
  toggles: { matchCase: $('match-case'), wholeWord: $('whole-word'), regex: $('use-regex'), preserveCase: $('preserve-case'), openOnly: $('open-only'), ignoreFiles: $('ignore-files') },
  excludeGlobs: () => [...(settings['files.exclude'] ?? []), ...(settings['search.exclude'] ?? [])],
  openPaths: () => [...cards.values()].filter((c) => c.editor && !c.user && !c.mirrorOf).map((c) => c.id),
  summary: $('summary'),
  list: $('results'),
  api: window.api,
  onPick: openMatch,
  unsaved: () => [...cards.values()].filter((c) => c.dirty).map((c) => c.id),
  onReplaced: () => refreshFromDisk().catch((err) => status(err.message)), // open files show what was written
  confirm: confirmBox,
});

// Open the file, fly to its card and select the match.
async function openMatch(path, { line, col, length }) {
  if (!navigating) nav.record(currentPlace());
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
  if (!navigating) nav.record({ path, line: Math.min(line, doc.lines), col });
}

// The place the cursor is in the editor being used, for the history.
function currentPlace() {
  const card = activeCard();
  const view = card?.editor;
  if (!view || card.mirrorOf) return null;
  const head = view.state.selection.main.head;
  const line = view.state.doc.lineAt(head);
  return { path: card.id, line: line.number, col: head - line.from };
}

async function navigate(place, empty) {
  if (!place) return status(empty);
  navigating = true;
  try { await openMatch(place.path, { line: place.line, col: place.col, length: 0 }); } finally { navigating = false; }
}

const liveTests = createLiveTests({
  api: window.api,
  cards,
  root: () => root,
  trusted: () => trusted,
  settings: () => settings,
  onPick: (path, line) => openMatch(path, { line, col: 0, length: 0 }),
  onCoverage: (files) => explorer.setCoverage(files),
  onOpen: () => openTool('quality', { tab: 'tests' }),
  report: status,
});

$('show-quality').addEventListener('click', () => openTool('quality'));
const quality = createQuality({
  api: window.api,
  cards,
  root: () => root,
  trusted: () => trusted,
  settings: () => settings,
  onPick: (path, line) => openMatch(path, { line, col: 0, length: 0 }),
  onFiles: (files) => explorer.setQuality(files),
  onStartTests: () => liveTests.toggle(),
  onRunIntegration: () => liveTests.runIntegration(),
  report: status,
});

const commands = createCommands();
const lsp = createLsp({
  api: window.api,
  onLocation: openMatch,
  report: status,
  prompt: ask,
  viewOf: (path) => cards.get(path)?.editor ?? null,
  showPlaces: (label, result) => { showSidebar('search'); search.show(label, result); },
  settings: () => settings,
  sources: (path) => [snippetSource(languageKey(path), path)].filter(Boolean),
});

// Breakpoints, and the program being debugged.
const debug = createDebug({
  api: window.api,
  cards,
  root: () => root,
  openMatch,
  openTool,
  prompt: ask,
  currentFile: () => (focused()?.editor ? focused().id : openList.active()?.editor ? openList.active().id : cards.has(lastFile) ? lastFile : [...cards.values()].findLast((c) => c.editor)?.id),
  saved: async (path) => { const card = cards.get(path); if (card?.dirty) await save(card); },
  report: status,
});

commands.context((name) => name === 'debugging' && debug.state.status !== 'idle');
const withDebuggable = (run) => { const c = activeCard(); if (c?.editor && debuggable(c.id)) run(c); else status('Put the cursor in a JavaScript, TypeScript, Python or Go file'); };

// What the language servers report, for the open files and the rest of the project.
const problems = createProblems({
  list: $('problems-list'),
  summary: $('problems-summary'),
  filters: { error: $('filter-error'), warning: $('filter-warning'), info: $('filter-info') },
  badge: $('problems-badge'),
  onStatus: ({ error, warning }) => {
    const button = $('problems-status');
    button.hidden = !error && !warning;
    // Its words are its spoken name, so they say what the numbers are; the tooltip stays as it is.
    button.replaceChildren(codicon('error'), `${error} error${error === 1 ? '' : 's'}`, codicon('warning'), `${warning} warning${warning === 1 ? '' : 's'}`);
  },
  onPick: openMatch,
  onFiles: (files) => explorer.setProblems(files),
});
$('problems-status').addEventListener('click', () => showSidebar('problems'));
window.api.onDiagnostics((path, diagnostics) => { problems.set(path, diagnostics); cards.get(path)?.language?.show(diagnostics); });

// The Diagrams view: the Mermaid files in the project, and templates to start one.
const diagramsPanel = createDiagramsPanel({
  body: $('diagrams-body'),
  list: () => window.api.list(),
  onOpen: (path) => openFile(path),
  onNew: (kind) => newDiagram({ kind }),
});
$('diagrams-new').addEventListener('click', () => newDiagram());
$('diagrams-refresh').addEventListener('click', () => diagramsPanel.refresh());
window.addEventListener('focus', () => { if (!$('diagrams-view').hidden && !sidebarHidden()) diagramsPanel.refresh(); });

// The Agent Code Factory window, or a word of why not.
function openParlament(args = {}) {
  if (!args.mode && settings['agents.enabled'] !== false) {
    if (!root) return status('Open a folder first');
    return trusted ? openTool('parlament',{tab:'board'}) : showAgents();
  }
  if (settings['parlament.enabled'] === false) return status('Agent Code Factory is turned off');
  if (settings['wiki.enabled'] === false) return status('Agent Code Factory writes to the wiki, which is turned off');
  if (!root) return status('Open a folder first');
  return openTool('parlament', { ...args, tab: args.mode || 'sessions' });
}

// ---- the wiki: pages are Markdown files in a folder of the project ----
const wikiState = createWikiState({ api: window.api, enabled: () => settings['wiki.enabled'] !== false });
const pageChrome = createPageChrome({ state: wikiState, ask, notify: status, replaces: (path) => chooseReplaced(path) });
const wikiPanel = createWikiPanel({ body: $('wiki-body'), state: wikiState, onOpen: (path) => openFile(path), onNew: (folder) => newWikiPage({ folder }) });
$('wiki-new').addEventListener('click', () => newWikiPage());
$('wiki-decisions').addEventListener('click', () => openTool('decisions'));
$('wiki-refresh').addEventListener('click', () => wikiState.refresh());
window.addEventListener('focus', () => { if (settings['wiki.enabled'] !== false && root) wikiState.refresh(); });

// ---- agents: the project's roster, installed tools, and local project messages ----
function showAgents() {
  if (settings['agents.enabled'] === false) return status('Agents is turned off');
  if (!root) return status('Open a folder first');
  return openTool('parlament', { tab: 'agents' });
}

function canDebate() {
  return trusted && settings['parlament.enabled'] !== false && settings['wiki.enabled'] !== false;
}

function parlamentWindow(body, context, args) {
  const bar = el('div', { className: 'pl-navigation' });
  const board = el('button', { textContent:'Board', id:'acf-board' });
  const lane = el('div',{className:'pl-pane'});
  const factory = createFactory(lane,window.api,()=>show('agents'),async(t,a)=>{
    if(!await confirmBox('Open '+a.kind+' as '+a.name+' for ACF-'+t.id+'? The agent can read project files, use provider quota, update tickets and perform the requested work with normal CLI permissions.',{ok:'Run agent'}))return false;
    let failure;
    const session=await terminals.add(async(cols,rows)=>{
      try{return await window.api.agents('runTask',t.id,t.version,a.id,cols,rows)}
      catch(error){failure=error;throw error}
    });
    if(!session)throw failure||Error('Could not open the agent terminal');
    return true;
  });
  const sessions = el('button', { textContent: 'Planning' });
  const chat=el('button',{textContent:'Chat',id:'acf-chat'});
  const agents = el('button', { textContent: 'Agents', id: 'pl-agents' });
  const floor = el('div', { className: 'pl-pane' });
  const roster = el('div', { className: 'pl-pane' });
  for(const [tab,icon] of [[board,'layout'],[sessions,'list-tree'],[chat,'comment-discussion'],[agents,'organization']]){
    tab.title=tab.ariaLabel=tab.textContent;
    tab.className='acf-tab';
    tab.prepend(codicon(icon));
  }
  bar.append(board, sessions, chat, agents);
  body.append(bar, lane, floor, roster);
  let debate, panel, active;
  function show(tab, seed) {
    board.hidden = !trusted || settings['agents.enabled'] === false;
    const onBoard = !board.hidden && (tab || active || 'board') === 'board';
    lane.hidden = !onBoard;
    board.setAttribute('aria-pressed', String(onBoard));
    if (onBoard) factory.load(seed);
    sessions.hidden = !canDebate();
    agents.hidden = settings['agents.enabled'] === false;
    chat.hidden=agents.hidden||!trusted;
    const chatting=!chat.hidden && (tab||active)==='chat';
    chat.setAttribute('aria-pressed',String(chatting));
    roster.classList.toggle('acf-chatting',chatting);
    const useAgents = chatting || !onBoard && !agents.hidden && (sessions.hidden || tab === 'agents' || (!tab && active === 'agents'));
    active = chatting ? 'chat' : onBoard ? 'board' : useAgents ? 'agents' : 'sessions';
    sessions.setAttribute('aria-pressed', String(!useAgents && !onBoard));
    agents.setAttribute('aria-pressed', String(useAgents&&!chatting));
    floor.hidden = onBoard || useAgents || sessions.hidden;
    roster.hidden = !useAgents;
    if (sessions.hidden && debate) { debate.dispose(); debate = null; floor.replaceChildren(); }
    if (agents.hidden && panel) { panel.dispose(); panel = null; roster.replaceChildren(); }
    if (useAgents) {
      panel ??= agentsWindow(roster, bar);
      panel.show(chatting);
    } else if (!onBoard && !sessions.hidden) {
      if (!debate) debate = parlamentTool(floor, context, { ...args, mode: tab, deliver: seed => show('board',seed), hasBoard:()=>!board.hidden });
      else debate.show(tab);
    }
    if (panel) panel.refresh.hidden = !useAgents;
  }
  board.onclick = () => show('board');
  sessions.onclick = () => show('sessions');
  chat.onclick=()=>show('chat');
  agents.onclick = () => show('agents');
  $('show-parlament').classList.add('active');
  show(args.tab);
  return { show, dispose() {
    factory.dispose();
    debate?.dispose();
    panel?.dispose();
    $('show-parlament').classList.remove('active');
  } };
}


function agentsWindow(body, bar) {
  const view = el('div', { id:'agents-view' });
  const content = el('div', { id:'agents-body', className:'agents-side' });
  const refresh = el('button', { title:'Refresh agents', id:'agents-refresh' });
  refresh.append(codicon('refresh'));
  bar.append(refresh);
  view.append(content);
  body.append(view);

  const agentsPanel = createAgentsPanel({
    body: content,
    api: window.api,
    confirm: confirmBox,
    status,
    openUrl: (url) => openBrowser(url),
    openFile: (path) => openFile(path),
    ask,
    openPersona: async (a,message)=>{
      let failure;
      const session=await terminals.add(async(cols,rows)=>{
        try{return await window.api.agents('openPersona',null,a.kind,a.id,cols,rows,message)}
        catch(e){failure=e;throw e}
      });
      if(!session)throw failure||Error('Could not start '+a.name);
      if(message)terminals.show(true);
    },
    start: async (command, title) => {
      if (settings['terminal.enabled'] === false) return status('The terminal is turned off');
      const session = await terminals.add();
      if (!session) return;
      terminals.show(true);
      session.write(`${command}\r`);
      status(`Started ${title}`);
    },
  });
  refresh.onclick = () => agentsPanel.refresh();
  agentsPanel.refresh();
  return {
    refresh,
    show: chatting => chatting ? agentsPanel.chat() : agentsPanel.focus(),
    dispose() {
      agentsPanel.dispose();
      refresh.remove();
    },
  };
}

// A page's header, links and what links to it change with the index.
wikiState.onChange(() => { for (const c of cards.values()) if (c.preview && isMarkdown(c.id)) c.preview.refresh(); });

/** A new page from a template, in `folder` of the wiki (the template's own when there is none). Opens it. */
async function newWikiPage({ template: id, title, folder } = {}) {
  if (settings['wiki.enabled'] === false) return status('The wiki is turned off');
  if (!root) return status('Open a folder first');
  await wikiState.refresh();
  const template = id ? wikilib.templateById(id) : await ask('New wiki page: choose a template', wikilib.TEMPLATES.map((t) => ({ label: t.name, detail: t.hint, value: t })));
  if (!template) return undefined;
  const name = title ?? await ask(`${template.name}: title of the page`, null, '');
  if (!name) return undefined;
  const path = `${wikiState.folder}/${wikilib.newPagePath(template, name, { pages: wikiState.index.pages, folder })}`;
  try {
    await window.api.create(path, false, template.text(name, wikilib.today()));
  } catch (err) {
    return status(`Could not make ${path}: ${String(err.message).replace(/^.*?Error: /, '')}`);
  }
  await wikiState.refresh();
  await openFile(path);
  return path;
}

/** Changes the front matter of a page, in its editor when it is open, and saves. */
async function applyMeta(path, changes) {
  const card = cards.get(path);
  try {
    const before = card?.editor ? card.editor.state.doc.toString() : (await window.api.read(path)).text;
    const next = wikilib.withMeta(before, changes);
    if (card?.editor) { replaceText(card.editor, next); await save(card); } else {
      const { mtime } = await window.api.read(path);
      await window.api.write(path, next, mtime);
    }
    await wikiState.refresh();
  } catch (err) {
    status(String(err.message).replace(/^.*?Error: /, ''));
  }
}

/** Marks an earlier decision as replaced by this one: the old one is superseded and points forward, this one points back. */
async function chooseReplaced(path) {
  await wikiState.refresh();
  const rows = wikiState.decisions().filter((r) => r.path !== path && r.status !== 'superseded');
  if (!rows.length) return status('There is no earlier decision to replace');
  const old = await ask('Which earlier decision does this one replace?', rows.map((r) => ({ label: `${r.number === null ? '' : `${String(r.number).padStart(4, '0')}  `}${r.title}`, detail: r.status, value: r })));
  const mine = wikiState.pageAt(path);
  const earlier = old && wikiState.pageAt(old.path);
  if (!earlier || !mine) return undefined;
  for (const edit of wikilib.supersedeEdits(earlier, mine, wikiState.folder)) await applyMeta(edit.path, edit.changes);
  return status(`${earlier.title} is now superseded by ${mine.title}`);
}

// What happened to the file in front: saves made in the app, and the commits that touched it.
const timeline = createTimeline({
  list: $('timeline-list'),
  title: $('timeline-title'),
  load: async () => {
    const card = activeCard();
    const target = card?.mirrorOf ?? card;
    if (!target?.editor || target.user) return null;
    const [local, commits] = await Promise.all([
      window.api.history(target.id).catch(() => []),
      trusted ? window.api.git('log', { file: target.id, limit: 100 }).catch(() => []) : [],
    ]);
    return { path: target.id, entries: mergeTimeline(local, commits) };
  },
  onCommit: (path, hash) => openDiff({ path, kind: hash }),
  onLocal: async (path, entry) => {
    const card = cards.get(path);
    const [before] = await Promise.all([window.api.historyText(path, entry.id)]);
    const after = card?.editor ? card.editor.state.doc.toString() : (await window.api.read(path)).text;
    openCompareTexts({ id: `diff:history:${path}:${entry.id}`, title: `${path}: saved ${new Date(entry.time).toLocaleString()} ↔ now`, path, before: before.replaceAll('\r\n', '\n'), after });
  },
  onRestore: async (path, entry) => {
    await openFile(path);
    const card = cards.get(path);
    if (!card?.editor) return;
    if (!(await confirmBox(`Replace the text of ${path} with the version saved ${new Date(entry.time).toLocaleString()}? The change can be undone in the editor.`, { ok: 'Restore' }))) return;
    const text = (await window.api.historyText(path, entry.id)).replaceAll('\r\n', '\n');
    card.editor.dispatch({ changes: { from: 0, to: card.editor.state.doc.length, insert: text }, userEvent: 'input.restore' });
    jump(card);
    status(`Restored the version saved ${new Date(entry.time).toLocaleString()}; save to keep it`);
  },
});
{
  // The timeline follows the file that comes to the front, and is made again after each save.
  const setActive = openList.setActive;
  openList.setActive = (card) => { setActive(card); if (!$('timeline-view').hidden) timeline.refresh(); };
}

const outline = createOutline({
  list: $('outline-list'),
  title: $('outline-title'),
  current: () => (openList.active()?.editor ? openList.active() : cards.get(lastFile)),
  onPick: openMatch,
});
{
  // The outline follows whichever file comes to the front.
  const setActive = openList.setActive;
  openList.setActive = (card) => { setActive(card); if (!$('outline-view').hidden) outline.refresh(); };
}
onTheme(() => { for (const card of cards.values()) card.setDark?.(); });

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
  // The staged text or the branch may have changed (also by git run in a terminal), so the margin marks are made again.
  onMoved: (moved) => { for (const card of cards.values()) { card.view?.refresh?.(moved); if (card.editor) attachQuickDiff(card); } },
  onChanged: () => {
    refreshFromDisk().catch(() => {});
    explorer.refresh().catch(() => {});
    showBranch();
    for (const card of cards.values()) if (card.editor) { attachBlame(card); attachQuickDiff(card); if (card.notes) toggleNotes(card, true); }
  },
  extras: () => gitExtras,
  currentFile: () => (openList.active()?.editor ? openList.active().id : cards.has(lastFile) ? lastFile : [...cards.values()].findLast((c) => c.editor)?.id),
  report: status,
});

const gitExtras = createGitExtras({ api: window.api, act: (label, work) => scm.act(label, work), ask, confirm: confirmBox, pickFolder, report: status, openFolder: (folder) => switchFolder(folder) });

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
  addDiffButtons(card);
  if (view.z < 0.8) view.z = 1;
  reveal(card);
  changed();
}

// Next and previous change, and inline or side by side, in the header of any diff.
function addDiffButtons(card) {
  const make = (icon, title, run) => {
    const b = el('button', { title, type: 'button' });
    b.append(codicon(icon));
    b.addEventListener('click', run);
    return b;
  };
  const inline = make('list-flat', 'Show the changes inline', () => {
    const on = card.diffView.toggle();
    inline.title = on ? 'Show the two sides next to each other' : 'Show the changes inline';
    inline.setAttribute('aria-pressed', String(on));
  });
  inline.setAttribute('aria-pressed', 'false');
  card.el.querySelector('header .maximize').before(make('arrow-up', 'Previous change (Shift+F7)', () => card.diffView.previous()), make('arrow-down', 'Next change (F7)', () => card.diffView.next()), inline);
}

// Two texts side by side: the id says what is being compared, so asking again brings the same card.
function openCompareTexts({ id, title, path, before, after }) {
  const old = cards.get(id);
  if (old) return jump(old);
  const max = el('button', { title: 'Maximize', className: 'maximize' });
  max.append(codicon('screen-full'));
  const card = makeCard(id, freeSpot(900, 520), [codicon('diff'), el('span', { className: 'title', textContent: title, title }), max]);
  max.addEventListener('click', () => toggleMaximize(card));
  card.el.classList.add('diff');
  card.diff = path;
  card.label = title;
  card.diffView = createCompare(card.body, { path, before, after });
  addDiffButtons(card);
  if (view.z < 0.8) view.z = 1;
  reveal(card);
  changed();
}

// Two files of the folder.
async function openCompare(a, b) {
  try {
    const [one, two] = await Promise.all([window.api.read(a), window.api.read(b)]);
    openCompareTexts({ id: `diff:compare:${a}..${b}`, title: `${a} ↔ ${b}`, path: b, before: one.text, after: two.text });
  } catch (err) {
    status(`Could not compare: ${String(err.message).replace(/^.*?Error: /, '')}`);
  }
}

// The editor's text against what is saved, against the clipboard, or against an earlier save.
async function compareActive(what) {
  const card = activeCard();
  const target = card?.mirrorOf ?? card;
  if (!target?.editor) return status('Open a file first');
  const now = target.editor.state.doc.toString();
  try {
    if (what === 'saved') {
      const { text } = await window.api.read(target.id, target.encoding);
      if (text.replaceAll('\r\n', '\n') === now) return status('The file matches what is saved');
      openCompareTexts({ id: `diff:saved:${target.id}`, title: `${target.id}: saved ↔ editor`, path: target.id, before: text.replaceAll('\r\n', '\n'), after: now });
    } else {
      const clip = await window.api.readClipboard();
      openCompareTexts({ id: `diff:clipboard:${target.id}:${Date.now()}`, title: `${target.id}: clipboard ↔ editor`, path: target.id, before: clip ?? '', after: now });
    }
  } catch (err) {
    status(`Could not compare: ${String(err.message).replace(/^.*?Error: /, '')}`);
  }
}
function stepDiff(direction) {
  const card = activeCard();
  const diffs = [...cards.values()].filter((c) => c.diffView?.next);
  const target = diffs.find((c) => c.el.contains(document.activeElement)) ?? diffs.findLast((c) => c.el.offsetParent !== null);
  if (!target) return status('Open a diff first');
  if (!(direction > 0 ? target.diffView.next() : target.diffView.previous())) status('No more changes');
  return card;
}

// The window that starts a diagram from a template, in `folder` (empty: the diagrams folder from the settings).
function newDiagram({ folder, kind } = {}) {
  if (settings['diagrams.enabled'] === false) return status('Diagrams are turned off');
  if (!root) return status('Open a folder first');
  return openTool('diagrams', { folder: folder || undefined, kind });
}

// ---- git windows ----
const TOOLS = {
  welcome: { title: 'Welcome', icon: 'home', size: [720, 600], create: welcomeTool, free: true },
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
  debug: { title: 'Debug', icon: 'debug-alt', size: [820, 600], create: debugTool, keep: true },
  merge: { title: 'Merge editor', icon: 'git-merge', size: [1180, 760], create: mergeTool, many: true, name: (a) => `Merge: ${nameOf(a.path)}` },
  quality: { title: 'Quality', icon: 'verified', size: [1280, 860], create: qualityTool, keep: true },
  kube: { title: 'Kubernetes', icon: 'symbol-constructor', size: [1200, 720], create: kubeTool, keep: true, free: true },
  kubelogs: { title: 'Logs', icon: 'output', size: [860, 480], create: kubeLogsTool, many: true, free: true, name: (a) => `Logs: ${a.title}` },
  kubeyaml: { title: 'YAML', icon: 'code', size: [760, 620], create: kubeYamlTool, many: true, free: true, name: (a) => `${a.resource.kind}: ${a.name}` },
  kubetext: { title: 'Text', icon: 'file-code', size: [700, 560], create: kubeTextTool, many: true, free: true, name: (a) => a.title },
  db: { title: 'Database', icon: 'database', size: [1200, 720], create: dbTool, keep: true, free: true },
  mcp: { title: 'MCP servers', icon: 'plug', size: [1100, 700], create: mcpTool, keep: true, free: true },
  parlament: { title: 'Agent Code Factory', icon: 'circuit-board', size: [1200, 780], create: parlamentWindow, free: true, keep: true },
  decisions: { title: 'Decision log', icon: 'law', size: [1000, 620], create: decisionsTool, keep: true, free: true },
  diagrams: { title: 'New diagram', icon: 'type-hierarchy', size: [1000, 640], create: diagramsTool, free: true },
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
  if (old && tool.keep) { old.view?.show?.(args.tab); return jump(old); }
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
    quality,
    tests: liveTests,
    debug,
    // The text of a file as it is now (what is open in an editor, or on disk), and writing it back the way a save does.
    fileText: async (path) => { const c = cards.get(path); return c?.editor ? c.editor.state.doc.toString() : (await window.api.read(path)).text; },
    writeFile: async (path, text) => {
      const c = cards.get(path);
      if (c?.editor) {
        c.editor.dispatch({ changes: { from: 0, to: c.editor.state.doc.length, insert: text } });
        await save(c);
      } else {
        const { mtime } = await window.api.read(path);
        await window.api.write(path, text, mtime);
      }
    },
    openFile: openMatch,
    created: () => diagramsPanel.refresh(),
    wiki: wikiState,
    openPath: (path) => openFile(path),
    openFiles: () => [...cards.values()].filter((c) => c.editor && !c.user && !c.mirrorOf).map((c) => c.id),
    startTerminal: (open) => terminals.add(open),
    setStatus: (path, state) => applyMeta(path, { status: state }),
    replaces: (path) => chooseReplaced(path),
    newDecision: () => newWikiPage({ template: 'decision' }),
    commands,
    run: (id) => commands.run(id),
    openFolder: (folder) => switchFolder(folder),
    save: async (changes) => applySettings(await window.api.saveSettings(changes)),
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

// What the person's own shortcut file says, read again whenever it is saved.
async function loadKeys() {
  try {
    const { entries, error } = await window.api.keys();
    commands.setEntries(entries);
    menubar?.build?.();
    const problems = [error, ...commands.problems()].filter(Boolean);
    if (problems.length) status(problems[0] + (problems.length > 1 ? ` (and ${problems.length - 1} more)` : ''));
  } catch (err) { status(err.message); }
}
window.api.onKeysChanged(loadKeys);
window.api.onSettingsChanged(applySettings);

const shortcuts = createShortcuts({ commands, api: window.api, report: status, openJson: () => openFile('user:keybindings.json'), locked: () => locked.includes('keybindings') });

// Settings, shortcuts and snippets as one file, to take to another computer.
async function exportProfile() {
  try { status(`Saved ${await window.api.exportProfile()}`); } catch (err) { status(`Could not save: ${err.message.replace(/^.*?Error: /, '')}`); }
}
async function importProfile() {
  const file = await ask('Settings file to read, in your home folder (such as ~/atelier-profile-2026-01-01.json)', null);
  if (!file) return;
  const path = file.startsWith('~/') ? `${(await window.api.home()).replace(/\/$/, '')}/${file.slice(2)}` : file;
  if (!(await confirmBox(`Read settings, shortcuts and snippets from ${path}? They are added to what you have, and take the place of what has the same name.`, { ok: 'Import' }))) return;
  try {
    const done = await window.api.importProfile(path);
    status(`Imported ${done.settings} settings, ${done.keybindings} shortcuts and ${done.snippets} snippet files${done.problems.length ? `; ${done.problems[0]}` : ''}`);
    loadSnippets();
  } catch (err) { status(err.message.replace(/^.*?Error: /, '')); }
}

const settingsDialog = createSettings({ api: window.api, onChange: applySettings, openJson: () => openFile('user:settings.json'), openShortcuts: () => shortcuts.open(), exportSettings: exportProfile, importSettings: importProfile });
function applySettings({ values, locked: fixed = [] }) {
  const before = settings;
  settings = values;
  locked = fixed;
  $('ai-message').hidden = !aiShown();
  $('show-kube').hidden = !values['kubernetes.enabled'];
  $('show-db').hidden = !values['database.enabled'];
  $('show-mcp').hidden = !values['mcp.enabled'];
  $('new-diagram').hidden = values['diagrams.enabled'] === false;
  $('show-diagrams').hidden = values['diagrams.enabled'] === false;
  $('show-wiki').hidden = values['wiki.enabled'] === false;
  $('show-parlament').hidden = values['agents.enabled'] === false && (values['parlament.enabled'] === false || values['wiki.enabled'] === false);
  if (values['wiki.enabled'] === false && !$('wiki-view').hidden) showSidebar('explorer');
  const chamber = cards.get('tool:parlament');
  if (chamber && !canDebate() && values['agents.enabled'] === false) closeCard(chamber);
  else chamber?.view?.show();
  wikiState.refresh();
  if (values['diagrams.enabled'] === false && !$('diagrams-view').hidden) showSidebar('explorer');
  setDiagramSettings({ theme: values['diagrams.theme'] });
  document.querySelector('[data-tool=pulls]').hidden = !values['integrations.enabled'];
  $('show-quality').hidden = !values['quality.enabled'];
  commands.setOverrides(values.keybindings);
  setThemeMode(values['workbench.theme']);
  setColorTheme(values['workbench.colorTheme'], userThemes);
  setAssociations(values['files.associations']);
  if (['files.exclude', 'explorer.sortOrder'].some((k) => JSON.stringify(before[k]) !== JSON.stringify(values[k]))) explorer.configure({ exclude: values['files.exclude'], sortOrder: values['explorer.sortOrder'] }).catch(() => {});
  for (const card of cards.values()) card.editorApi?.setPath(card.id); // a new association can change a file's language
  // Language servers start over when their settings change, so each open file asks again.
  if (['languageServers.enabled', 'languageServers.commands', 'editor.inlayHints'].some((k) => JSON.stringify(before[k]) !== JSON.stringify(values[k]))) {
    for (const card of cards.values()) if (card.editor) { card.language?.close(); card.language = null; attachLanguage(card).catch(() => {}); }
  }
  for (const card of cards.values()) { card.applySettings?.(values); attachBlame(card); if (card.editor && before['scm.diffDecorations'] !== values['scm.diffDecorations']) attachQuickDiff(card); }
  for (const id of ['show-terminal', 'add-terminal']) $(id).hidden = !values['terminal.enabled'];
  startSession.applySettings?.(values);
  scm.setAutoFetch(values['git.autofetch'] === true, values['git.autofetchPeriod']);
  if (!values['terminal.enabled']) terminals.show(false);
}

async function trustFolder() {
  await window.api.trust();
  trusted = true;
  cards.get('tool:parlament')?.view?.show();
  $('trust').hidden = true;
  for (const card of cards.values()) if (card.editor) { attachLanguage(card).catch(() => {}); attachBlame(card); attachQuickDiff(card); }
  explorer.refresh();
  showBranch();
  scm.refresh();
  liveTests.auto();
  quality.auto();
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
// How the click arrived goes with the request, so the log can say whether a person pressed it.
$('win-minimize').addEventListener('click', (e) => window.api.minimizeWindow({ trusted: e.isTrusted, x: Math.round(e.clientX), y: Math.round(e.clientY), clicks: e.detail }));
$('win-maximize').addEventListener('click', () => window.api.maximizeWindow());
$('win-close').addEventListener('click', () => window.api.closeWindow());
window.api.onMaximized((maximized) => {
  $('win-maximize').firstElementChild.className = `codicon codicon-chrome-${maximized ? 'restore' : 'maximize'}`;
});
$('show-kube').addEventListener('click', () => openTool('kube'));
$('show-db').addEventListener('click', () => openTool('db'));
$('show-mcp').addEventListener('click', () => openTool('mcp'));
$('show-parlament').addEventListener('click', () => openParlament());
$('open-settings').addEventListener('click', () => settingsDialog.open());

function findSelected() {
  showSidebar('search');
  const card = [...cards.values()].find((c) => c.el.contains(document.activeElement));
  const range = card?.editor?.state.selection.main;
  const text = range && card.editor.state.sliceDoc(range.from, range.to);
  search.focus(text && !text.includes('\n') ? text : '');
}

const focused = () => [...cards.values()].find((c) => c.el.contains(document.activeElement));
// The code card being used: the one with focus, else the one in front, else the one clicked last.
function activeCard() {
  const f = focused();
  if (f?.editor || f?.mirrorHandle) return f;
  const front = openList.active();
  if (front?.editor) return front;
  return cards.get(lastFile) ?? [...cards.values()].findLast((c) => c.editor) ?? null;
}
// The language features of the editor being used, if a language server has taken its file.
const withLanguage = (run) => () => {
  const language = (activeCard())?.language;
  if (language) run(language);
  else status('No language server is running for this file (the folder must be trusted, and a server installed for the language)');
};
commands.add(
  { id: 'palette', title: 'Show all commands', key: 'Ctrl+Shift+P', inTerminal: true, run: () => commands.open() },
  { id: 'file.find', title: 'Go to file (Quick open)', key: 'Ctrl+P', run: () => quickOpen.show() },
  { id: 'file.goToLine', title: 'Go to line', key: 'Ctrl+G', run: () => quickOpen.show(':') },
  { id: 'compare.saved', title: 'File: Compare the editor with what is saved', run: () => compareActive('saved') },
  { id: 'compare.clipboard', title: 'File: Compare the editor with the clipboard', run: () => compareActive('clipboard') },
  { id: 'compare.files', title: 'File: Compare two files', run: async () => {
    const list = await window.api.list();
    const a = await ask('First file', list.slice(0, 5000).map((p) => ({ label: p, value: p })));
    if (!a) return;
    const b = await ask(`Compare ${a} with`, list.filter((p) => p !== a).slice(0, 5000).map((p) => ({ label: p, value: p })));
    if (b) openCompare(a, b);
  } },
  { id: 'diff.next', title: 'Diff: Go to the next change', key: 'F7', run: () => stepDiff(1) },
  { id: 'diff.previous', title: 'Diff: Go to the previous change', key: 'Shift+F7', run: () => stepDiff(-1) },
  { id: 'timeline.show', title: 'Timeline: Show saves and commits of this file', run: () => { showSidebar('timeline'); timeline.refresh(); } },
  { id: 'nav.back', title: 'Go back', key: 'Ctrl+Alt+-', run: () => navigate(nav.back(currentPlace()), 'Nothing to go back to') },
  { id: 'nav.forward', title: 'Go forward', key: 'Ctrl+Shift+-', run: () => navigate(nav.forward(), 'Nothing to go forward to') },
  { id: 'explorer.filter', title: 'Filter files in the explorer', run: () => { showSidebar('explorer'); $('filter').select(); } },
  { id: 'file.search', title: 'Search in files', key: 'Ctrl+Shift+F', run: findSelected },
  { id: 'file.save', title: 'Save file', key: 'Ctrl+S', run: () => { const c = activeCard(); const target = c?.mirrorOf ?? c; if (target?.editor) save(target); } },
  { id: 'file.saveAll', title: 'Save all files', key: 'Ctrl+Alt+S', run: async () => { for (const c of [...cards.values()]) if (c.dirty) await save(c); } },
  { id: 'lsp.rename', title: 'Rename symbol (F2)', run: withLanguage((l) => l.rename()) },
  { id: 'lsp.references', title: 'Find all references (Shift+F12)', run: withLanguage((l) => l.references()) },
  { id: 'lsp.format', title: 'Format document (Shift+Alt+F)', run: withLanguage((l) => l.format()) },
  { id: 'lsp.actions', title: 'Quick fix and refactor (Ctrl+.)', run: withLanguage((l) => l.actions()) },
  { id: 'lsp.symbols', title: 'Go to symbol in file (Ctrl+Shift+O)', run: withLanguage((l) => l.symbols()) },
  { id: 'lsp.workspaceSymbols', title: 'Go to symbol in workspace (Ctrl+T)', run: withLanguage((l) => l.workspaceSymbols()) },
  { id: 'lsp.hint', title: 'Show parameter hints (Ctrl+Shift+Space)', run: withLanguage((l) => l.hint()) },
  { id: 'file.new', title: 'New file', run: () => { showSidebar('explorer'); explorer.add('file'); } },
  { id: 'folder.open', title: 'Open folder', run: () => $('open').click() },
  { id: 'folder.trust', title: 'Trust this folder', run: trustFolder },
  { id: 'view.explorer', title: 'Show explorer', key: 'Ctrl+Shift+E', run: () => showSidebar('explorer') },
  { id: 'view.scm', title: 'Show source control', key: 'Ctrl+Shift+G', run: showScm },
  { id: 'view.sidebar', title: 'Toggle sidebar', key: 'Ctrl+B', run: () => showSidebar(sidebarHidden() ? 'explorer' : null) },
  { id: 'view.terminal', title: 'Toggle terminal panel', key: 'Ctrl+`', inTerminal: true, run: () => settings['terminal.enabled'] !== false && terminals.toggle() },
  { id: 'follow', title: 'Follow changes (agents and tools)', key: 'Ctrl+Shift+A', inTerminal: true, run: () => follow.toggle() },
  { id: 'view.quality', title: 'Show code quality', key: 'Ctrl+Shift+Q', run: () => openTool('quality') },
  { id: 'view.quality.side', title: 'Quality: Show summary in the sidebar', run: () => showSidebar('quality') },
  { id: 'quality.toggle', title: 'Quality: Start or stop analysis', run: () => quality.toggle() },
  { id: 'quality.rescan', title: 'Quality: Analyze again', run: () => quality.rescan() },
  { id: 'quality.export', title: 'Quality: Save a report (SARIF)', run: () => quality.exportReport() },
  { id: 'view.tests', title: 'Show live tests', key: 'Ctrl+Shift+T', run: () => openTool('quality', { tab: 'tests' }) },
  { id: 'tests.toggle', title: 'Live tests: Start or stop', run: () => liveTests.toggle() },
  { id: 'tests.all', title: 'Live tests: Run all', run: () => liveTests.runAll() },
  { id: 'lsp.implementation', title: 'Go to implementation (Ctrl+F12)', run: withLanguage((l) => l.implementation()) },
  { id: 'lsp.typeDefinition', title: 'Go to type definition', run: withLanguage((l) => l.typeDefinition()) },
  { id: 'lsp.callers', title: 'Show callers (call hierarchy)', run: withLanguage((l) => l.incomingCalls()) },
  { id: 'lsp.callees', title: 'Show what this calls (call hierarchy)', run: withLanguage((l) => l.outgoingCalls()) },
  { id: 'git.clone', title: 'Git: Clone a repository', run: () => gitExtras.clone() },
  { id: 'git.init', title: 'Git: Initialize a repository in this folder', run: () => gitExtras.init() },
  { id: 'git.submodules', title: 'Git: Submodules', run: () => gitExtras.submodules() },
  { id: 'git.bisect', title: 'Git: Start bisect to find the commit that broke something', run: () => gitExtras.startBisect() },
  { id: 'git.pull.merge', title: 'Git: Pull and merge', run: () => gitExtras.pull('merge') },
  { id: 'git.pull.rebase', title: 'Git: Pull and rebase', run: () => gitExtras.pull('rebase') },
  { id: 'view.problems', title: 'Show problems', key: 'Ctrl+Shift+M', run: () => showSidebar('problems') },
  { id: 'view.outline', title: 'Show outline of the current file', run: () => { showSidebar('outline'); outline.refresh(); } },
  { id: 'view.diagrams', title: 'Show diagrams: the Mermaid diagrams in this project, and templates', run: () => { if (settings['diagrams.enabled'] === false) return status('Diagrams are turned off'); showSidebar('diagrams'); diagramsPanel.refresh(); } },
  { id: 'view.split', title: 'Open another view of the current file', run: () => { const c = activeCard(); if (c?.editor) openMirror(c); else status('Open a file first'); } },
  { id: 'git.stageSelected', title: 'Git: Stage the changes in the selection (or on this line)', run: () => changesInSelection('stage') },
  { id: 'git.revertSelected', title: 'Git: Revert the changes in the selection (or on this line)', run: () => changesInSelection('revert') },
  { id: 'merge.editor', title: 'Merge conflict: open the merge editor for this file', run: () => { const c = activeCard(); if (c?.editor) openTool('merge', { path: c.id }); else status('Open the conflicted file first'); } },
  { id: 'merge.next', title: 'Merge conflict: go to the next one', run: () => { const c = activeCard(); if (!c?.editor || !goToConflict(c.editor, 1)) status('There are no merge conflicts in this file'); } },
  { id: 'merge.previous', title: 'Merge conflict: go to the previous one', run: () => { const c = activeCard(); if (!c?.editor || !goToConflict(c.editor, -1)) status('There are no merge conflicts in this file'); } },
  { id: 'folder.recent', title: 'Open a recent folder', run: async () => {
    const list = (await window.api.recentFolders()).filter((f) => f !== root);
    if (!list.length) return status('No other folders opened yet');
    const pick = await ask('Open recent folder', list.map((f) => ({ label: f.split('/').pop(), detail: f, value: f })));
    if (pick) await switchFolder(pick);
  } },
  { id: 'file.autoSave', title: 'Save files automatically: choose when', run: async () => {
    const choice = await ask('Save files automatically', [
      { label: 'Off', detail: 'save with Ctrl+S', value: 'off' }, { label: 'After a pause in typing', value: 'afterDelay' }, { label: 'When focus leaves the file or the window', value: 'onFocusChange' }]);
    if (choice) applySettings(await window.api.saveSettings({ 'files.autoSave': choice }));
  } },
  { id: 'view.theme', title: 'Colour theme: dark, light or follow the computer', run: async () => {
    const choice = await ask('Colour theme', [{ label: 'Dark', value: 'dark' }, { label: 'Light', value: 'light' }, { label: 'Follow the computer', value: 'system' }]);
    if (choice) applySettings(await window.api.saveSettings({ 'workbench.theme': choice }));
  } },
  { id: 'parlament.new', title: 'Agent Code Factory: New planning brief', run: () => openParlament({ mode: 'new' }) },
  { id: 'view.parlament', title: 'Show Agent Code Factory: tickets, planning and agents', run: () => openParlament() },
  { id: 'wiki.new', title: 'Wiki: New page from a template (decision record, design document, runbook, meeting notes…)', run: () => newWikiPage() },
  { id: 'view.wiki', title: 'Show the wiki: pages, search and labels', run: () => { if (settings['wiki.enabled'] === false) return status('The wiki is turned off'); showSidebar('wiki'); wikiState.refresh(); return wikiPanel.focus(); } },
  { id: 'view.agents', title: 'Agent Code Factory: Show Agents', run: showAgents },
  { id: 'wiki.decisions', title: 'Wiki: Decision log', run: () => (settings['wiki.enabled'] === false ? status('The wiki is turned off') : openTool('decisions')) },
  { id: 'wiki.find', title: 'Wiki: Find a page by its title', run: async () => {
    if (settings['wiki.enabled'] === false) return status('The wiki is turned off');
    const pages = (await wikiState.refresh()).pages;
    if (!pages.length) return status(`The wiki has no pages yet (${wikiState.folder}/)`);
    const pick = await ask('Find a wiki page', pages.map((p) => ({ label: p.title, detail: `${p.status ? `${p.status} · ` : ''}${p.rel}`, value: p.path })));
    return pick ? openFile(pick) : undefined;
  } },
  { id: 'diagram.new', title: 'Diagram: New diagram from a template (mind map, flowchart, sequence, class, state, ER, timeline, journey, Gantt, git graph, pie)', run: () => newDiagram() },
  { id: 'diagram.mindmap', title: 'Diagram: New mind map to brainstorm in', run: () => newDiagram({ kind: 'mindmap' }) },
  { id: 'diagram.outline', title: 'Diagram: Turn the selected outline into a diagram (an indented list, or A -> B -> C)', run: () => {
    const c = activeCard();
    if (!c?.editor) return status('Open a file and select an outline first');
    const done = convertInEditor(c.editor, isDiagram(c.id));
    status(done.problem ?? `Turned the outline into a ${done.kind}. Undo (Ctrl+Z) brings it back`);
  } },
  { id: 'diagram.view', title: 'Diagram: Change between editor, split and diagram', run: () => { const c = activeCard(); if (c?.preview && isDiagram(c.id)) c.preview.cycle(); else status('Open a Mermaid file (.mmd) first'); } },
  { id: 'md.preview', title: 'Markdown: Change between editor, split and preview', run: () => { const c = activeCard(); if (c?.preview) c.preview.cycle(); else status('Open a Markdown file first'); } },
  { id: 'git.float', title: 'Git: Open source control on canvas', run: () => floatScm() },
  { id: 'git.graph', title: 'Git: Commit graph', key: 'Ctrl+Shift+L', run: () => openTool('graph') },
  { id: 'db', title: 'Database: Open a connection', key: 'Ctrl+Shift+D', run: () => settings['database.enabled'] !== false && openTool('db') },
  { id: 'kube', title: 'Kubernetes: Open a cluster', key: 'Ctrl+Shift+K', when: '!editor', run: () => settings['kubernetes.enabled'] !== false && openTool('kube') },
  { id: 'mcp', title: 'MCP: Servers and their tools, called by you', run: () => settings['mcp.enabled'] !== false && openTool('mcp') },
  { id: 'git.compose', title: 'Git: Compose commits from your changes', run: () => openTool('compose') },
  { id: 'git.compare', title: 'Git: Compare branches, tags or commits', run: () => openTool('compare') },
  { id: 'git.pulls', title: 'Git: Pull requests', run: () => openTool('pulls') },
  { id: 'git.insights', title: 'Git: Insights', run: () => openTool('insights') },
  { id: 'git.history', title: 'Git: Visual history of the current file', run: () => openTool('history') },
  { id: 'git.blame', title: 'Git: Blame every line of the current file', run: () => { const c = activeCard(); if (c?.editor) toggleNotes(c); } },
  { id: 'git.undo', title: 'Git: Undo the last step', run: () => scm.undo() },
  { id: 'git.patch', title: 'Git: Apply patch from clipboard', run: () => scm.applyPatch() },
  { id: 'git.recovery', title: 'Git: Recovery', run: () => openTool('recovery') },
  { id: 'git.audit', title: 'Git: Audit log', run: () => openTool('audit') },
  { id: 'git.switch', title: 'Git: Switch branch', run: () => scm.switchBranch() },
  { id: 'git.fetch', title: 'Git: Fetch', run: () => scm.fetch() },
  { id: 'git.pull', title: 'Git: Pull', run: () => scm.pull() },
  { id: 'git.push', title: 'Git: Push', run: () => scm.push() },
  { id: 'git.stash', title: 'Git: Stash all changes', run: () => scm.stash() },
  { id: 'git.renameBranch', title: 'Git: Rename the current branch', run: () => scm.renameBranch() },
  { id: 'git.publishBranch', title: 'Git: Publish the current branch', run: () => scm.publishBranch() },
  { id: 'git.followBranch', title: 'Git: Make the current branch follow a remote branch', run: () => scm.followBranch() },
  { id: 'git.deleteRemoteBranch', title: 'Git: Delete a branch from its remote', run: () => scm.deleteRemoteBranch() },
  { id: 'git.checkoutDetached', title: 'Git: Check out a branch or tag with no branch (detached)', run: () => scm.checkoutDetached() },
  { id: 'tasks.run', title: 'Tasks: Run a build, test or lint task', run: () => tasks.pick() },
  { id: 'tasks.rerun', title: 'Tasks: Run the last task again', run: () => tasks.rerun() },
  { id: 'tasks.build', title: 'Tasks: Run the build task', key: 'Ctrl+Shift+B', run: () => tasks.runGroup('build') },
  { id: 'tasks.test', title: 'Tasks: Run the test task', run: () => tasks.runGroup('test') },
  { id: 'tasks.terminate', title: 'Tasks: Terminate a running task', run: () => tasks.terminate() },
  { id: 'tasks.restart', title: 'Tasks: Restart the last task', run: () => tasks.restart() },
  { id: 'tasks.configure', title: 'Tasks: Configure tasks (open .vscode/tasks.json)', run: () => tasks.configure() },
  { id: 'debug.start', title: 'Debug: Start debugging, or continue', key: 'F5', run: () => debug.start() },
  { id: 'debug.startWith', title: 'Debug: Select a configuration and start debugging', run: () => debug.startWith() },
  { id: 'debug.select', title: 'Debug: Select a configuration (what F5 starts)', run: () => debug.selectConfig() },
  { id: 'debug.openLaunch', title: 'Debug: Open launch.json', run: () => debug.openLaunch() },
  { id: 'debug.attach', title: 'Debug: Attach to a program running with --inspect', run: () => debug.attachToPort() },
  { id: 'debug.runWithout', title: 'Debug: Run without debugging', key: 'Ctrl+F5', run: () => debug.runWithout() },
  { id: 'debug.stop', title: 'Debug: Stop', key: 'Shift+F5', run: () => debug.stop() },
  { id: 'debug.restart', title: 'Debug: Restart', key: 'Ctrl+Shift+F5', run: () => debug.restart() },
  { id: 'debug.pause', title: 'Debug: Pause', key: 'F6', run: () => debug.pause() },
  { id: 'debug.over', title: 'Debug: Step over', key: 'F10', run: () => debug.stepOver() },
  { id: 'debug.into', title: 'Debug: Step into', key: 'F11', when: 'debugging', run: () => debug.stepInto() },
  { id: 'debug.out', title: 'Debug: Step out', key: 'Shift+F11', when: 'debugging', run: () => debug.stepOut() },
  { id: 'debug.breakpoint', title: 'Debug: Toggle breakpoint on this line', key: 'F9', run: () => { const c = activeCard(); if (c?.editor && debuggable(c.id)) debug.toggleBreakpoint(c.editor); else status('Put the cursor in a JavaScript, TypeScript, Python or Go file'); } },
  { id: 'debug.conditional', title: 'Debug: Add a conditional breakpoint on this line', run: () => withDebuggable((c) => debug.addSpecial(c.id, c.editor, 'condition')) },
  { id: 'debug.logpoint', title: 'Debug: Add a logpoint on this line (a message instead of stopping)', run: () => withDebuggable((c) => debug.addSpecial(c.id, c.editor, 'log')) },
  { id: 'debug.hitCount', title: 'Debug: Add a breakpoint with a hit count on this line', run: () => withDebuggable((c) => debug.addSpecial(c.id, c.editor, 'hits')) },
  { id: 'debug.editBreakpoint', title: 'Debug: Edit the breakpoint on this line', run: () => withDebuggable((c) => debug.editBreakpoint(c.id, c.editor)) },
  { id: 'debug.disableAll', title: 'Debug: Turn all breakpoints off', run: () => debug.setAllDisabled(true) },
  { id: 'debug.enableAll', title: 'Debug: Turn all breakpoints on', run: () => debug.setAllDisabled(false) },
  { id: 'debug.removeAll', title: 'Debug: Remove all breakpoints', run: () => debug.removeAll() },
  { id: 'debug.exceptions', title: 'Debug: Choose when to stop for exceptions', run: () => debug.chooseExceptions() },
  { id: 'debug.watch', title: 'Debug: Add a watch expression', run: () => { openTool('debug'); const sel = activeCard()?.editor?.state; debug.askWatch(sel && !sel.selection.main.empty ? sel.sliceDoc(sel.selection.main.from, sel.selection.main.to).slice(0, 200) : ''); } },
  { id: 'debug.removeWatches', title: 'Debug: Remove all watch expressions', run: () => debug.removeWatches() },
  { id: 'debug.show', title: 'Debug: Show the Debug window', run: () => openTool('debug') },
  { id: 'canvas.terminal', title: 'New terminal on canvas', run: () => openTerminal() },
  { id: 'canvas.browser', title: 'New browser preview', run: () => openBrowser() },
  { id: 'canvas.tidy', title: 'Tidy layout', run: tidy },
  { id: 'canvas.fit', title: 'Fit all cards', run: () => { restoreAll(); fit(); } },
  { id: 'canvas.close', title: 'Close current card', key: 'Ctrl+W', run: () => focused()?.el.querySelector('header button[title="Close"]').click() },
  { id: 'settings', title: 'Open settings', key: 'Ctrl+,', run: () => settingsDialog.open() },
  { id: 'settings.json', title: 'Preferences: Open user settings (JSON)', run: () => openFile('user:settings.json') },
  { id: 'view.theme.pick', title: 'Preferences: Color Theme', run: pickTheme },
  { id: 'themes.add', title: 'Preferences: Add a colour theme from a file', run: async () => {
    const file = await ask('Theme file (a VS Code colour theme .json in your home folder, such as ~/Downloads/night.json)', null);
    if (!file) return;
    try {
      const base = (await window.api.home()).replace(/\/$/, '');
      await window.api.addTheme(file.startsWith('~/') ? `${base}/${file.slice(2)}` : file);
      await loadThemes();
      status('Theme added. Choose it with "Preferences: Color Theme"');
    } catch (err) { status(String(err.message).replace(/^.*?Error: /, '')); }
  } },
  { id: 'themes.folder', title: 'Preferences: Show where colour themes are kept', run: async () => infoBox('Colour themes', [`Put VS Code colour theme files (.json) in: ${await window.api.themesDir()}`, 'Then choose one with "Preferences: Color Theme". Themes that come in a .vsix extension can be unzipped; the theme file is in its themes folder.']) },
  { id: 'shortcuts.open', title: 'Preferences: Open keyboard shortcuts', run: () => shortcuts.open() },
  { id: 'shortcuts.json', title: 'Preferences: Open keyboard shortcuts (JSON)', run: () => openFile('user:keybindings.json') },
  { id: 'profile.export', title: 'Preferences: Export settings, shortcuts and snippets to a file', run: exportProfile },
  { id: 'profile.import', title: 'Preferences: Import settings, shortcuts and snippets from a file', run: importProfile },
  { id: 'diagnostics', title: 'Export diagnostics', run: async () => { status(`Diagnostics saved to ${await window.api.exportDiagnostics()}`); } },
);

commands.add(
  { id: 'snippets.configure', title: 'Snippets: Configure user snippets', run: async () => {
    const language = await ask('Snippets for which language?', [{ label: 'New global snippets file', detail: 'for every language', value: 'global' }, ...languageIds().map((id) => ({ label: id, value: id }))]);
    if (language) openFile(await window.api.openSnippets(language));
  } },
  { id: 'snippets.insert', title: 'Snippets: Insert snippet', run: async () => {
    const card = activeCard();
    const view = card?.mirrorHandle?.view ?? card?.editor;
    if (!view) return status('Open a file first');
    const key = languageKey(card.id);
    const items = [
      ...userSnippets().filter((s) => appliesTo(s, key)).flatMap((s) => s.prefixes.map((prefix) => ({ label: prefix, detail: s.description, value: { body: s.body } }))),
      ...builtinSnippets(key).map((s) => ({ label: s.label, detail: s.detail, value: { body: s.template } })),
    ];
    if (!items.length) return status('No snippets for this language yet; "Configure user snippets" makes a file for yours');
    const pick = await ask('Insert snippet', items);
    if (pick) { view.focus(); insertSnippet(view, pick, card.id); }
  } },
);

// Editing commands: case, lines, folding, selection, and the View toggles.
commands.add(
  { id: 'editor.nextChange', title: 'Go to next change', key: 'Alt+F3', run: () => { const c = activeCard(); if (!c?.quick || !goToChange(c.editor, c.quick.changes(c.editor), 1)) status('No changes in this file against what git has staged'); } },
  { id: 'editor.previousChange', title: 'Go to previous change', key: 'Alt+Shift+F3', run: () => { const c = activeCard(); if (!c?.quick || !goToChange(c.editor, c.quick.changes(c.editor), -1)) status('No changes in this file against what git has staged'); } },
);
const settingNow = (key) => settings[key];
const changeSetting = async (key, value) => applySettings(await window.api.saveSettings({ [key]: value }));
commands.add(...editorCommands({
  view: () => { const c = activeCard(); return c?.mirrorHandle?.view ?? c?.editor ?? null; },
  card: () => activeCard(),
  status,
  ask,
  api: window.api,
  chain: async () => activeCard()?.language?.selectionChain?.() ?? null,
  toggle: (key) => changeSetting(key, !settingNow(key)),
  cycle: (key, values) => changeSetting(key, values[(values.indexOf(settingNow(key)) + 1) % values.length]),
}));

// What the pieces of a card's status line do when clicked.
async function reopenWith(card, id) {
  if (card.dirty && !(await confirmBox(`${card.id} has unsaved changes. Reopening drops them.`, { ok: 'Reopen', danger: true }))) return;
  try {
    const { text, mtime } = await window.api.read(card.id, id);
    card.reloading = true;
    card.editor.dispatch({ changes: { from: 0, to: card.editor.state.doc.length, insert: text.replaceAll('\r\n', '\n') } });
    card.reloading = false;
    card.encoding = id;
    card.editorApi.setEncoding({ id, label: encodingNames.get(id) ?? id });
    card.mtime = mtime;
    setDirty(card, false);
    forgetBackup(card);
    status(`Reopened ${card.id} as ${encodingNames.get(id) ?? id}`);
  } catch (err) {
    card.reloading = false;
    status(`Could not reopen ${card.id}: ${err.message.replace(/^.*?Error: /, '')}`);
  }
}
async function saveWith(card, id) {
  const before = card.encoding;
  card.encoding = id;
  card.editorApi.setEncoding({ id, label: encodingNames.get(id) ?? id });
  setDirty(card, true);
  await save(card);
  if (card.dirty) { // the save was refused, so the file is still in its old encoding
    card.encoding = before;
    card.editorApi.setEncoding({ id: before, label: encodingNames.get(before) ?? before });
  }
}
async function associate(card, key) {
  const ext = card.id.slice(card.id.lastIndexOf('.'));
  applySettings(await window.api.saveSettings({ 'files.associations': [...(settings['files.associations'] ?? []), `*${ext}=${key}`] }));
}
const statusPick = createStatusPickers({ ask, api: window.api, report: status, goToLine: () => quickOpen.show(':'), reopen: reopenWith, saveWith, associate });

// Quick open (Ctrl+P): files, :line, @symbol, #symbol, >command.
const quickOpen = createQuickOpen({
  files: () => window.api.list(),
  recent: () => recentFiles,
  hasEditor: () => !!(activeCard())?.editor,
  open: (path, place) => (place ? openMatch(path, { line: place.line, col: place.col - 1, length: 0 }) : openFile(path)),
  goToLine: (line, col) => { const c = activeCard(); if (c?.editor) openMatch(c.id, { line, col: col - 1, length: 0 }); },
  commands: (term) => commands.open(term ? `${term}` : ''),
  symbols: async () => {
    const card = activeCard();
    if (!card?.editor) return status('Open a file first');
    if (card.language) return card.language.symbols();
    // No language server: the shape of the text gives the same list.
    const found = fallbackSymbols(card.id, card.text());
    if (!found.length) return status('No symbols found in this file');
    const pick = await ask('Go to symbol in file', found.map((s) => ({ label: `${'  '.repeat(s.depth)}${s.name}`, detail: `${s.kind} · line ${s.line}`, value: s })));
    if (pick) openMatch(card.id, { line: pick.line, col: pick.col, length: 0 });
  },
  workspaceSymbols: () => withLanguage((l) => l.workspaceSymbols())(),
});

// Imports of a file that is being renamed, changed by the language server before the rename.
async function updateImportsFor(from, to) {
  const mode = settings['files.updateImportsOnMove'];
  if (mode === 'never' || !trusted || /\/$/.test(from)) return;
  let edit;
  try { edit = await window.api.lspWillRename(from, to); } catch { return; }
  if (!edit?.files?.length || edit.outside || edit.unsupported) return;
  const n = edit.files.length;
  if (mode !== 'always' && !(await confirmBox(`Change the imports in ${n} file${n === 1 ? '' : 's'} for the new name of ${from}?`, { ok: 'Update imports', cancel: 'Just rename' }))) return;
  await lsp.applyFiles(edit.files);
  status(`Changed the imports in ${n} file${n === 1 ? '' : 's'}. Save them to keep the changes`);
}

// Language server features by command: go to definition and declaration, peek, organize imports, fix all, problems.
commands.add(
  { id: 'lsp.definition', title: 'Go to definition (F12)', run: withLanguage((l) => l.definition()) },
  { id: 'lsp.declaration', title: 'Go to declaration', run: withLanguage((l) => l.declaration()) },
  { id: 'lsp.peekDefinition', title: 'Peek definition', key: 'Alt+F12', run: withLanguage((l) => l.peekDefinition()) },
  { id: 'lsp.peekReferences', title: 'Peek references', run: withLanguage((l) => l.peekReferences()) },
  { id: 'lsp.organizeImports', title: 'Organize imports', key: 'Alt+Shift+O', run: withLanguage((l) => l.organizeImports()) },
  { id: 'lsp.fixAll', title: 'Fix all that can be fixed automatically', run: withLanguage((l) => l.fixAll()) },
  { id: 'lsp.removeUnused', title: 'Remove unused imports', run: withLanguage((l) => l.removeUnusedImports()) },
  { id: 'editor.nextProblem', title: 'Go to next problem in this file', key: 'F8', run: () => { const v = activeCard()?.editor; if (!v || !nextDiagnostic(v)) status('No problems in this file'); } },
  { id: 'editor.previousProblem', title: 'Go to previous problem in this file', key: 'Shift+F8', run: () => { const v = activeCard()?.editor; if (!v || !previousDiagnostic(v)) status('No problems in this file'); } },
);

// Closing and switching editors, full screen, zen mode, zoom, help and earlier messages.
function toggleZen() {
  const on = document.body.classList.toggle('zen');
  window.api.fullScreen(on);
  status(on ? 'Zen mode. Press Escape twice, or use "Toggle zen mode", to leave' : '');
}
let lastEscape = 0;
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !document.body.classList.contains('zen') || document.querySelector('dialog[open]')) return;
  if (Date.now() - lastEscape < 700) toggleZen();
  lastEscape = Date.now();
});
commands.add(...workbenchCommands({
  cards: () => [...cards.values()],
  active: () => activeCard(),
  closeCard,
  openFile: (path) => openFile(path),
  status,
  recent: () => recentFiles,
  closed: closedFiles,
  api: window.api,
  ask,
  jump,
  welcome: () => openTool('welcome'),
  notifications: () => notices,
  toggleZen,
}));
$('status').addEventListener('click', () => commands.run('notifications.show'));
$('status').title = 'Click to read earlier messages';
window.api.setZoom(Number(localStorage.getItem('zoom')) || 0);

// The menu bar is made from the commands above, so it comes last.
const menubar = createMenuBar({ bar: $('menubar'), commands, run: (id) => commands.run(id) });
menubar.build();

// Files and folders dropped from the system's file manager.
document.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
document.addEventListener('drop', (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
window.api.onDrop(async (paths) => {
  try {
    const plan = planDrop(await window.api.resolveDrop(paths), root);
    if (plan.action === 'folder') await switchFolder(plan.folder);
    else if (plan.action === 'start') { await switchFolder(plan.folder); for (const file of plan.files) await openFile(file); }
    else if (plan.action === 'files') { for (const file of plan.files) await openFile(file); if (plan.rest) status(`Opened ${plan.files.length} files; ${plan.rest} more were left out`); }
    else if (plan.action === 'outside') status(`${plan.names.join(', ')} is outside the folder that is open; drop its folder to open that instead`);
  } catch (err) { status(String(err.message).replace(/^.*?Error: /, '')); }
});

// Terminals: new, split, find, rename, shell profiles, and running a selection or a file.
async function chooseProfile(title) {
  const { shells, own, default: current } = await window.api.terminalProfiles();
  const all = [...own, ...shells.filter((s) => !own.some((o) => o.name === s.name))];
  return ask(title, [{ label: 'Default', detail: 'the system shell', value: '' }, ...all.map((p) => ({ label: p.name, detail: `${p.file}${p.args?.length ? ` ${p.args.join(' ')}` : ''}${p.name === current ? ' · default' : ''}`, value: p.name }))]);
}
async function toTerminal(text) {
  if (settings['terminal.enabled'] === false) return status('The terminal is turned off');
  let session = terminals.current();
  if (!session) session = await terminals.add();
  if (!session) return undefined;
  terminals.show(true);
  session.write(text.replace(/\r?\n/g, '\r') + '\r');
  return session.focus();
}
commands.add(
  { id: 'terminal.new', title: 'Terminal: Create new terminal', key: 'Ctrl+Shift+`', inTerminal: true, run: () => settings['terminal.enabled'] !== false && terminals.add() },
  { id: 'terminal.split', title: 'Terminal: Split terminal', key: 'Ctrl+Shift+5', inTerminal: true, run: () => settings['terminal.enabled'] !== false && terminals.split() },
  { id: 'terminal.rename', title: 'Terminal: Rename the terminal', run: () => (terminals.current() ? terminals.rename() : status('No terminal is open')) },
  { id: 'terminal.find', title: 'Terminal: Find in the terminal', run: () => (terminals.current() ? terminals.current().find() : status('No terminal is open')) },
  { id: 'terminal.clear', title: 'Terminal: Clear the terminal', run: () => terminals.current()?.clear() },
  { id: 'terminal.killAll', title: 'Terminal: Kill all terminals', run: () => terminals.killAll() },
  { id: 'terminal.profile', title: 'Terminal: Select default profile', run: async () => { const name = await chooseProfile('Select the default shell for new terminals'); if (name !== null) changeSetting('terminal.defaultProfile', name); } },
  { id: 'terminal.newWithProfile', title: 'Terminal: Create new terminal with profile', run: async () => { const name = await chooseProfile('Start a terminal with which shell?'); if (name !== null && settings['terminal.enabled'] !== false) terminals.add(undefined, { profile: name }); } },
  { id: 'terminal.here', title: 'Terminal: Create new terminal in the folder of the current file', run: () => { const c = activeCard(); const target = c?.mirrorOf ?? c; const dir = target?.editor ? target.id.slice(0, Math.max(target.id.lastIndexOf('/'), 0)) : ''; if (settings['terminal.enabled'] !== false) terminals.add(undefined, { cwd: dir }); } },
  { id: 'terminal.runSelection', title: 'Terminal: Run the selected text (or the current line) in the terminal', run: () => {
    const c = activeCard();
    const v = c?.mirrorHandle?.view ?? c?.editor;
    if (!v) return status('Open a file first');
    const r = v.state.selection.main;
    const text = r.empty ? v.state.doc.lineAt(r.head).text : v.state.sliceDoc(r.from, r.to);
    if (!text.trim()) return status('There is nothing to run');
    return toTerminal(text);
  } },
  { id: 'terminal.runFile', title: 'Terminal: Run the active file in the terminal', run: async () => {
    const c = activeCard();
    const target = c?.mirrorOf ?? c;
    if (!target?.editor || target.user) return status('Open a file first');
    // The whole path, since the terminal in front may be in another folder.
    const command = runCommandFor(`${root}/${target.id}`);
    if (!command) return status(`There is no known way to run ${target.id}; add one with a task (.atelier/tasks.json)`);
    if (target.dirty) await save(target);
    return toTerminal(command);
  } },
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
  onFile: (file, line, col) => { // "src/app.ts:12:5" in a build's output opens that place
    const rel = file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file.replace(/^\.\//, '');
    openMatch(rel, { line, col, length: 0 });
  },
  report: status,
});
const terminals = createTerminalPanel({
  panel: $('panel'),
  tabs: $('term-tabs'),
  body: $('term-body'),
  start: startSession,
  onFloat: (session) => openTerminal(session),
  menu: $('menu'),
  ask,
  onShow: (visible) => $('show-terminal').classList.toggle('active', visible),
});
$('add-terminal').addEventListener('click', () => openTerminal());
$('show-terminal').addEventListener('click', terminals.toggle);
$('term-new').addEventListener('click', terminals.add);
const tasks = createTasks({
  api: window.api,
  prompt: ask,
  start: (open) => terminals.add(open),
  report: status,
  problems,
  root: () => root,
  currentFile: () => { const c = activeCard(); return c?.editor ? c.id : cards.has(lastFile) ? lastFile : ''; },
  open: (path) => openMatch(path, { line: 1, col: 0, length: 0 }),
  exists: (path) => window.api.mtime(path).then((time) => time !== null, () => false),
});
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
$('new-diagram').addEventListener('click', () => newDiagram());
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
setInterval(() => root && document.hasFocus() && !document.hidden && (showBranch(), scm.refresh(), explorer.refresh().catch(() => {})), 3000);
window.addEventListener('focus', () => root && explorer.refresh().catch(() => {}));

applyView();
window.api.settings().then(applySettings).then(loadKeys).then(loadThemes).then(window.api.initial).then(async (project) => {
  await loadProject(project);
  if (!project && settings['workbench.startupEditor'] !== 'none') openTool('welcome');
  // Started with a file to show (file:line:col, --goto): fly to it.
  if (project?.goto) openMatch(project.goto.path, { line: project.goto.line, col: project.goto.col - 1, length: 0 });
  // --diff a b: the two files, compared.
  if (project?.diff) openCompare(project.diff[0], project.diff[1]);
}).catch((err) => status(err.message));
