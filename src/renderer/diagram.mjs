// Mermaid diagrams in the page. What is written in a file is never trusted: the library runs at its strictest level
// (no scripts, no click handlers, no links), draws plain SVG text rather than HTML, and what it returns is cleaned again
// before it is shown. Nothing in a diagram is ever run or fetched. The library is large, so it is loaded the first
// time a diagram is drawn (dist/mermaid.js), not when the app starts.
import DOMPurify from 'dompurify';
import { EditorView } from '@codemirror/view';
import { StateEffect } from '@codemirror/state';
import { setDiagnostics } from '@codemirror/lint';
import { codicon } from './icons.mjs';
import { popup } from './ask.mjs';
import { describeError, exportPath, fence, fitView, isFenceLanguage, kindById, kindOf, looksLikeOutline, outlineToMermaid, svgSize, zoomAround } from './diagramlib.mjs';

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const iconButton = (icon, label, className = '') => {
  const b = el('button', { type: 'button', className: `dg-button ${className}`.trim(), title: label });
  b.setAttribute('aria-label', label);
  b.append(codicon(icon));
  return b;
};

// ---- the library ----

let loading = null;
/** Loads dist/mermaid.js once and resolves with the library. */
export function loadMermaid() {
  loading ??= new Promise((resolve, reject) => {
    const found = () => (window.AtelierMermaid?.default ? resolve(window.AtelierMermaid.default) : reject(new Error('The diagram library did not start')));
    if (window.AtelierMermaid) { found(); return; }
    const script = el('script', { src: new URL('../../dist/mermaid.js', document.baseURI).href });
    script.addEventListener('load', found);
    script.addEventListener('error', () => { loading = null; script.remove(); reject(new Error('The diagram library could not be loaded')); });
    document.head.append(script);
  });
  return loading;
}

// Themes Mermaid has. 'auto' follows the colour theme of the app.
export const THEMES = [['auto', 'Follow the colour theme'], ['default', 'Light'], ['dark', 'Dark'], ['forest', 'Forest'], ['neutral', 'Neutral']];
const config = { theme: 'auto' };
const watchers = new Set();
const themeName = () => (config.theme !== 'auto' ? config.theme : document.body.classList.contains('light') ? 'default' : 'dark');
let shownTheme = null;
const themeChanged = () => {
  const now = themeName();
  if (now === shownTheme) return;
  shownTheme = now;
  for (const redraw of watchers) redraw();
};
new MutationObserver(themeChanged).observe(document.body, { attributes: true, attributeFilter: ['class'] });

/** Calls `redraw` when a new theme changes how diagrams look. Returns a way to stop. */
export function onDiagramTheme(redraw) {
  watchers.add(redraw);
  return () => watchers.delete(redraw);
}

/** The diagram settings, when they are loaded or change: { theme }. Open previews are drawn again if that changes how they look. */
export function setDiagramSettings({ theme }) {
  config.theme = THEMES.some(([id]) => id === theme) ? theme : 'auto';
  themeChanged();
}

// Its own instance, so the rules for pictures here do not touch how Markdown is cleaned. A drawing keeps its shapes, text
// and styles; it loses anything that runs, links away or loads from elsewhere.
const purifier = DOMPurify(window);
purifier.addHook('afterSanitizeAttributes', (node) => {
  for (const name of ['href', 'xlink:href']) {
    const value = node.getAttribute?.(name);
    if (value !== null && value !== undefined && !value.startsWith('#')) node.removeAttribute(name);
  }
});
const SAFE = { USE_PROFILES: { svg: true, svgFilters: true }, FORBID_TAGS: ['a', 'image', 'script', 'foreignObject', 'iframe', 'object', 'embed'] };

let counter = 0;
let queue = Promise.resolve();
const cache = new Map();
const remember = (key, value) => {
  cache.set(key, value);
  if (cache.size > 60) cache.delete(cache.keys().next().value);
  return value;
};

/**
 * Draws a diagram: { svg, size } with svg a cleaned string, or throws what Mermaid said. One at a time, because the library has
 * a single configuration. The same text in the same theme is drawn once.
 * @param {string} text
 * @returns {Promise<{ svg: string, size: { w: number, h: number }, theme: string }>}
 */
export function drawDiagram(text) {
  const theme = themeName();
  const key = `${theme}\n${text}`;
  if (cache.has(key)) return Promise.resolve(cache.get(key));
  const run = queue.then(async () => {
    const mermaid = await loadMermaid();
    mermaid.initialize({
      startOnLoad: false, securityLevel: 'strict', theme, logLevel: 'fatal', suppressErrorRendering: true, htmlLabels: false,
      flowchart: { htmlLabels: false }, maxTextSize: 200000, maxEdges: 1000,
      // What a diagram's own %%{init}%% line or front matter may not change: besides the library's own list, the settings that
      // carry raw CSS or turn HTML labels back on.
      secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges', 'htmlLabels', 'logLevel', 'themeCSS', 'themeVariables', 'fontFamily', 'altFontFamily'],
    });
    const id = `atelier-diagram-${++counter}`;
    try {
      const { svg } = await mermaid.render(id, text);
      const safe = purifier.sanitize(svg, SAFE);
      const size = svgSize(safe);
      if (!size) throw new Error('The diagram came out empty');
      return remember(key, { svg: safe, size, theme });
    } finally {
      document.getElementById(id)?.remove();
      document.getElementById(`d${id}`)?.remove();
    }
  });
  queue = run.catch(() => {});
  return run;
}

/** An <svg> element from cleaned text, sized in pixels and described for screen readers. */
function svgElement({ svg, size }, label) {
  const holder = el('template');
  holder.innerHTML = svg;
  const node = holder.content.querySelector('svg');
  node.setAttribute('width', String(size.w));
  node.setAttribute('height', String(size.h));
  node.setAttribute('role', 'img');
  if (!node.hasAttribute('aria-labelledby')) node.setAttribute('aria-label', label);
  node.setAttribute('focusable', 'false');
  return node;
}
const labelFor = (text) => `${kindById(kindOf(text))?.name ?? 'Mermaid'} diagram`;

/**
 * Shows a drawing inside a shadow root of `host`. Mermaid writes a <style> into every drawing, and a <style> in inline SVG applies to the
 * whole page; in a shadow root it can only reach the drawing, whatever the text of the diagram asked for. `css` is the page's own styling of it.
 */
export function mount(host, node, css = 'svg { display: block; }') {
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  root.replaceChildren(el('style', { textContent: css }), node);
  return node;
}
const drawingIn = (host) => host.shadowRoot?.querySelector('svg') ?? null;

// ---- looking at one: zoom, pan, fit ----

/**
 * A stage that shows one drawing and lets it be zoomed and moved: the wheel zooms where the pointer is, dragging moves it,
 * + - 0 and the arrow keys do the same from the keyboard. Until the person moves or zooms it, it stays fitted to the stage.
 */
function createViewer(onZoom) {
  const stage = el('div', { className: 'dg-stage', tabIndex: 0 });
  stage.setAttribute('role', 'group');
  stage.setAttribute('aria-label', 'Diagram. Arrow keys move it, plus and minus zoom, 0 fits it to the window');
  const canvas = el('div', { className: 'dg-canvas' });
  stage.append(canvas);
  let view = { x: 0, y: 0, z: 1 };
  let size = null;
  let fitted = true;
  const box = () => ({ w: stage.clientWidth, h: stage.clientHeight });
  const apply = () => {
    canvas.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.z})`;
    onZoom?.(view.z);
  };
  const fit = () => { fitted = true; if (size) view = fitView(size, box()); apply(); };
  const move = (next) => { fitted = false; view = next; apply(); };
  const zoom = (factor, at = { x: stage.clientWidth / 2, y: stage.clientHeight / 2 }) => move(zoomAround(view, at.x, at.y, factor));
  const local = (e) => { const r = stage.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

  stage.addEventListener('wheel', (e) => {
    if (e.ctrlKey) return; // the canvas zooms with Ctrl
    e.preventDefault();
    e.stopPropagation();
    zoom(Math.exp(-e.deltaY * 0.0015), local(e));
  }, { passive: false });
  stage.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    stage.focus();
    stage.setPointerCapture(e.pointerId);
    stage.classList.add('panning');
    let last = { x: e.clientX, y: e.clientY };
    const onMove = (m) => { move({ ...view, x: view.x + m.clientX - last.x, y: view.y + m.clientY - last.y }); last = { x: m.clientX, y: m.clientY }; };
    const onUp = () => { stage.classList.remove('panning'); stage.removeEventListener('pointermove', onMove); };
    stage.addEventListener('pointermove', onMove);
    stage.addEventListener('lostpointercapture', onUp, { once: true });
  });
  stage.addEventListener('dblclick', fit);
  stage.addEventListener('click', (e) => { if (e.target.closest('a')) e.preventDefault(); });
  stage.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const step = 60;
    const keys = {
      '+': () => zoom(1.25), '=': () => zoom(1.25), '-': () => zoom(0.8), 0: fit, 1: () => move({ ...view, z: 1 }),
      ArrowLeft: () => move({ ...view, x: view.x + step }), ArrowRight: () => move({ ...view, x: view.x - step }),
      ArrowUp: () => move({ ...view, y: view.y + step }), ArrowDown: () => move({ ...view, y: view.y - step }),
    };
    if (!keys[e.key]) return;
    e.preventDefault();
    e.stopPropagation();
    keys[e.key]();
  });
  new ResizeObserver(() => { if (fitted && size) fit(); }).observe(stage);

  return {
    stage,
    // A new drawing: the view stays where it is if the person has moved it.
    show(node, drawn) {
      mount(canvas, node, 'svg { display: block; max-width: none !important; }');
      size = drawn;
      if (fitted) fit(); else apply();
    },
    clear() { canvas.shadowRoot?.replaceChildren(); size = null; },
    fit,
    actual: () => move({ ...view, z: 1 }),
    zoomIn: () => zoom(1.25),
    zoomOut: () => zoom(0.8),
    get zoom() { return view.z; },
    get node() { return drawingIn(canvas); },
  };
}

// ---- files ----

const rasterize = (svg, width, height, scale, background) => new Promise((resolve, reject) => {
  const image = new Image();
  image.onload = () => {
    const canvas = el('canvas', { width: Math.round(width * scale), height: Math.round(height * scale) });
    const g = canvas.getContext('2d');
    g.fillStyle = background;
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(image, 0, 0, canvas.width, canvas.height);
    try { canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The picture could not be made'))), 'image/png'); } catch (err) { reject(err); }
  };
  image.onerror = () => reject(new Error('The picture could not be made'));
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
});
const toBase64 = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).slice(String(reader.result).indexOf(',') + 1));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

/** The drawing as a standalone SVG file's text, with the background it is shown on. */
function standalone(node, size, background) {
  const copy = node.cloneNode(true);
  copy.setAttribute('width', String(size.w));
  copy.setAttribute('height', String(size.h));
  copy.removeAttribute('role');
  copy.style.maxWidth = '';
  copy.style.backgroundColor = background;
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(copy)}\n`;
}

const MODES = ['split', 'preview', 'edit'];
const NAMES = { split: 'Editor and diagram', preview: 'Diagram only', edit: 'Editor only' };

/**
 * Puts a preview beside the editor of a .mmd or .mermaid file. Returns what the Markdown preview returns, so the card treats both alike.
 * @param {any} card
 * @param {{ api: any, notify: (text: string) => void, saveTheme: (theme: string) => void, menu: HTMLElement }} options
 */
export function attachDiagram(card, { api, notify, saveTheme, menu }) {
  const editor = card.editor;
  const pane = el('div', { className: 'dg-preview' });
  const viewer = createViewer((z) => { zoomLabel.textContent = `${Math.round(z * 100)}%`; });
  const zoomLabel = el('span', { className: 'dg-zoom', textContent: '100%', title: 'Zoom' });
  zoomLabel.setAttribute('aria-hidden', 'true');
  const message = el('div', { className: 'dg-message', hidden: true });
  message.setAttribute('role', 'status');
  const empty = el('p', { className: 'dg-empty', textContent: 'Nothing to draw yet. Type Mermaid text on the left, or start from a template with the command "Diagram: New diagram from a template".', hidden: true });
  const toolbar = el('div', { className: 'dg-toolbar' });
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', 'Diagram');
  const out = iconButton('zoom-out', 'Zoom out');
  const into = iconButton('zoom-in', 'Zoom in');
  const fit = iconButton('screen-normal', 'Fit to window');
  const actual = el('button', { type: 'button', className: 'dg-button dg-text', textContent: '1:1', title: 'Actual size' });
  actual.setAttribute('aria-label', '1:1, actual size'); // contains the words on it, and differs from the title, which the app would take as redundant
  const themeButton = iconButton('symbol-color', 'Theme');
  const svgButton = iconButton('file-code', 'Save as SVG next to this file');
  const pngButton = iconButton('file-media', 'Save as PNG next to this file');
  const copyButton = iconButton('markdown', 'Copy as a Markdown code block');
  const spacer = el('span', { className: 'spacer' });
  toolbar.append(out, into, fit, actual, zoomLabel, spacer, themeButton, svgButton, pngButton, copyButton);
  pane.append(toolbar, viewer.stage, empty, message);
  card.body.append(pane);

  let mode = 'split';
  let timer = null;
  let turn = 0;
  let current = null; // { drawn, text } of the last text that drew
  let failure = null;

  const text = () => editor.state.doc.toString();
  const buttons = [svgButton, pngButton];
  const enable = (on) => buttons.forEach((b) => { b.disabled = !on; });
  enable(false);

  let marked = false;
  function mark(found) {
    // The line shows in the editor too, as an error underline.
    if (!found && !marked) return;
    marked = !!found;
    try {
      const doc = editor.state.doc;
      const diagnostics = found?.line && found.line <= doc.lines
        ? [{ from: doc.line(found.line).from, to: Math.max(doc.line(found.line).from, doc.line(found.line).to), severity: 'error', message: found.message, source: 'Mermaid' }]
        : [];
      editor.dispatch(setDiagnostics(editor.state, diagnostics));
    } catch { /* the editor is going away */ }
  }

  function goToLine(line) {
    const at = editor.state.doc.line(Math.min(line, editor.state.doc.lines));
    editor.dispatch({ selection: { anchor: at.from }, effects: EditorView.scrollIntoView(at.from, { y: 'center' }) });
    editor.focus();
  }

  function convert() {
    const made = outlineToMermaid(text());
    if (!made) return;
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: made.text }, selection: { anchor: 0 } });
    notify(`Turned the outline into a ${made.kind === 'mindmap' ? 'mind map' : 'flowchart'}. Undo (Ctrl+Z) brings the outline back`);
  }

  function say(kind, parts, action) {
    message.className = `dg-message ${kind}`;
    message.replaceChildren(codicon(kind === 'error' ? 'error' : 'info'), el('span', { className: 'words' }, ...parts));
    if (action) message.append(el('button', { type: 'button', className: 'dg-action', textContent: action.label, onclick: action.run }));
    message.hidden = false;
  }

  async function render() {
    const mine = ++turn;
    const source = text();
    if (!source.trim()) {
      viewer.clear();
      current = null;
      enable(false);
      empty.hidden = false;
      message.hidden = true;
      viewer.stage.hidden = true;
      mark(null);
      return;
    }
    empty.hidden = true;
    viewer.stage.hidden = false;
    try {
      const drawn = await drawDiagram(source);
      if (mine !== turn) return;
      current = { drawn, text: source };
      failure = null;
      viewer.show(svgElement(drawn, labelFor(source)), drawn.size);
      viewer.stage.classList.remove('stale');
      message.hidden = true;
      enable(true);
      mark(null);
    } catch (err) {
      if (mine !== turn) return;
      const found = describeError(err, source);
      failure = found;
      // The last drawing that worked stays, dimmed, so a typing slip does not blank the page.
      viewer.stage.classList.toggle('stale', !!current);
      if (!current) viewer.stage.hidden = true;
      if (looksLikeOutline(source) && outlineToMermaid(source)) {
        const made = outlineToMermaid(source);
        const name = made.kind === 'mindmap' ? 'mind map' : 'flowchart';
        say('info', [el('strong', { textContent: 'This is not a diagram yet. ' }), `It reads as an outline, so it can become a ${name}.`], { label: `Make a ${name}`, run: convert });
      } else {
        say('error', [el('strong', { textContent: found.line ? `Line ${found.line}${found.column ? `, column ${found.column}` : ''}: ` : 'Cannot draw this: ' }), found.message],
          found.line ? { label: `Go to line ${found.line}`, run: () => goToLine(found.line) } : null);
      }
      enable(!!current);
      mark(found);
    }
  }
  const soon = () => { clearTimeout(timer); timer = setTimeout(() => { if (mode !== 'edit') render(); }, 250); };
  editor.dispatch({ effects: StateEffect.appendConfig.of(EditorView.updateListener.of((u) => { if (u.docChanged) soon(); })) });

  // ---- buttons ----
  out.addEventListener('click', viewer.zoomOut);
  into.addEventListener('click', viewer.zoomIn);
  fit.addEventListener('click', viewer.fit);
  actual.addEventListener('click', viewer.actual);

  const background = () => getComputedStyle(viewer.stage).backgroundColor;
  async function save(kind) {
    if (!current || !viewer.node) return;
    const to = exportPath(card.id, kind);
    try {
      const { size } = current.drawn;
      const svg = standalone(viewer.node, size, background());
      if (kind === 'svg') await api.exportFile(to, svg, false);
      else {
        // Twice the size, so it stays sharp; the browser limits how large a picture can be.
        const scale = Math.min(2, 8000 / Math.max(size.w, size.h));
        await api.exportFile(to, await toBase64(await rasterize(svg, size.w, size.h, scale, background())), true);
      }
      notify(`Saved ${to}`);
    } catch (err) {
      notify(`Could not save ${to}: ${String(err.message).replace(/^.*?Error: /, '')}`);
    }
  }
  svgButton.addEventListener('click', () => save('svg'));
  pngButton.addEventListener('click', () => save('png'));
  copyButton.addEventListener('click', async () => {
    await api.copyText(fence(text()));
    notify('Copied as a Markdown code block');
  });
  themeButton.addEventListener('click', (e) => {
    const rect = themeButton.getBoundingClientRect();
    popup(menu, { preventDefault() {}, stopPropagation() {}, clientX: rect.left, clientY: rect.bottom },
      THEMES.map(([id, label]) => [`${config.theme === id ? '✓ ' : '   '}${label}`, () => saveTheme(id)]));
    e.stopPropagation();
  });

  // ---- how the card shows it ----
  const watcher = () => { if (mode !== 'edit') render(); };
  watchers.add(watcher);
  const button = el('button', { className: 'md-mode' });
  button.append(codicon('split-horizontal'));
  function set(next) {
    mode = next;
    card.el.classList.remove('md-view-split', 'md-view-preview', 'md-view-edit');
    card.el.classList.add(`md-view-${mode}`);
    button.querySelector('.codicon').className = `codicon codicon-${mode === 'edit' ? 'edit' : mode === 'preview' ? 'open-preview' : 'split-horizontal'}`;
    const after = MODES[(MODES.indexOf(mode) + 1) % MODES.length];
    button.title = `${NAMES[mode]}. Click for: ${NAMES[after].toLowerCase()}`;
    button.setAttribute('aria-label', button.title);
    if (mode !== 'edit') render();
    editor.requestMeasure();
  }
  button.addEventListener('click', () => set(MODES[(MODES.indexOf(mode) + 1) % MODES.length]));
  card.el.classList.add('diagram');
  set('split');

  return {
    button,
    scrollTo: () => {},
    cycle: () => button.click(),
    refresh: () => mode !== 'edit' && render(),
    convert,
    get error() { return failure; },
    dispose: () => { clearTimeout(timer); turn++; watchers.delete(watcher); },
  };
}

// ---- diagrams inside Markdown ----

/** The fenced code blocks of a rendered Markdown fragment that hold a diagram, as [pre, source]. */
export function diagramFences(fragment) {
  const found = [];
  for (const code of fragment.querySelectorAll('pre > code')) {
    const lang = [...code.classList].find((c) => c.startsWith('language-'))?.slice(9);
    if (lang && isFenceLanguage(lang)) found.push([code.parentElement, code.textContent]);
  }
  return found;
}

/**
 * What stands in the Markdown preview for a ```mermaid block: a figure that draws the diagram when `draw` is called, or says
 * what is wrong with it and keeps its text.
 * @returns {{ node: HTMLElement, draw: (alive: () => boolean) => Promise<void> }}
 */
export function diagramFigure(source, { copy }) {
  const node = el('figure', { className: 'dg-fence' });
  node.setAttribute('role', 'group');
  node.setAttribute('aria-label', labelFor(source));
  const body = el('div', { className: 'dg-fence-body', textContent: 'Drawing the diagram…' });
  const button = iconButton('copy', 'Copy the diagram text', 'dg-fence-copy');
  button.addEventListener('click', () => copy(source));
  node.append(body, button);
  return {
    node,
    async draw(alive) {
      try {
        const drawn = await drawDiagram(source);
        if (!alive()) return;
        const svg = svgElement(drawn, labelFor(source));
        svg.style.maxWidth = `${drawn.size.w}px`; // as wide as it is drawn, or less if the page is narrower
        svg.setAttribute('width', '100%');
        svg.removeAttribute('height');
        mount(body, svg, 'svg { display: block; margin: 0 auto; max-width: 100%; height: auto; }');
      } catch (err) {
        if (!alive()) return;
        const found = describeError(err, source);
        node.classList.add('failed');
        body.replaceChildren(
          el('p', { className: 'dg-fence-error', role: 'status' }, codicon('error'), ` ${found.line ? `Line ${found.line} of this diagram` : 'This diagram cannot be drawn'}: ${found.message}`),
          el('pre', {}, el('code', { textContent: source })),
        );
      }
    },
  };
}

// ---- turning an outline into a diagram, in any editor ----

/**
 * Replaces the selection (or, in a diagram file, the whole text) with the diagram an outline describes. In other files the
 * result goes in a ```mermaid block. Returns what it made, or a sentence saying why not.
 * @returns {{ kind: string } | { problem: string }}
 */
export function convertInEditor(view, inDiagramFile) {
  const { state } = view;
  const range = state.selection.main;
  const whole = inDiagramFile && range.empty;
  const from = whole ? 0 : range.from;
  const to = whole ? state.doc.length : range.to;
  if (from === to) return { problem: 'Select an outline first: an indented list, or lines like A -> B -> C' };
  const made = outlineToMermaid(state.sliceDoc(from, to));
  if (!made) return { problem: 'There is nothing in that to draw' };
  view.dispatch({ changes: { from, to, insert: inDiagramFile ? made.text : fence(made.text) }, selection: { anchor: from } });
  return { kind: made.kind === 'mindmap' ? 'mind map' : 'flowchart' };
}
