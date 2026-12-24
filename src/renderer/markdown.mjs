// The Markdown preview beside an editor. What is written in a file is never trusted: the HTML is
// cleaned before it is shown, remote images are not fetched, and links go through the app.
import DOMPurify from 'dompurify';
import { StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { codicon } from './icons.mjs';
import { markdown, resolvePath, splitFrontMatter } from './mdlib.mjs';
import { diagramFences, diagramFigure, onDiagramTheme } from './diagram.mjs';

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const MODES = ['split', 'preview', 'edit'];
const NAMES = { split: 'Editor and preview', preview: 'Preview only', edit: 'Editor only' };

// Safe to show: no scripts, no frames, no forms, no styles of its own.
const clean = (html) => DOMPurify.sanitize(html, {
  USE_PROFILES: { html: true },
  FORBID_TAGS: ['style', 'form', 'input', 'button', 'select', 'textarea', 'iframe', 'object', 'embed', 'link', 'meta', 'base'],
  FORBID_ATTR: ['style', 'srcset', 'action', 'formaction'],
  RETURN_DOM_FRAGMENT: true,
});

// api: { image(path), copyText }. open: { url(address), file(path, anchor) }. diagrams(): whether ```mermaid blocks are drawn.
export function attachPreview(card, { path, api, open, diagrams = () => false, wiki = () => null, chrome = null }) {
  const view = card.editor;
  const pane = el('div', { className: 'md-preview', tabIndex: 0 });
  pane.setAttribute('role', 'document');
  pane.setAttribute('aria-label', `Preview of ${path}`);
  card.body.append(pane);
  let mode = 'split';
  let timer = null;
  let turn = 0;

  async function loadImage(img, target) {
    const mine = turn;
    try {
      const url = await api.image(target);
      if (mine === turn && img.isConnected) img.src = url;
    } catch {
      if (mine === turn && img.isConnected) img.replaceWith(el('span', { className: 'md-missing', textContent: `[${img.alt || target}: not found]` }));
    }
  }

  let drawing = false; // the last render had a diagram in it
  function render() {
    const mine = ++turn;
    const { meta, body } = splitFrontMatter(view.state.doc.toString());
    const fragment = clean(markdown.render(body, { wiki: wiki(), from: path }));
    // A ```mermaid block is a diagram, drawn by the library at its strictest level once the page is in place.
    const figures = diagrams() ? diagramFences(fragment).map(([pre, source]) => {
      const figure = diagramFigure(source, { copy: api.copyText });
      pre.replaceWith(figure.node);
      return figure;
    }) : [];
    drawing = figures.length > 0;
    for (const a of fragment.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href');
      if (href.startsWith('#')) a.dataset.anchor = href.slice(1);
      else if (/^(https?:|mailto:)/i.test(href)) { a.dataset.url = href; a.title = href; }
      else if (!/^[a-z][a-z0-9+.-]*:/i.test(href)) {
        const to = resolvePath(path, href);
        if (to !== null) { a.dataset.file = to; a.dataset.anchor = href.includes('#') ? href.split('#')[1] : ''; }
      }
      a.setAttribute('href', '#');
      a.removeAttribute('target');
    }
    for (const img of fragment.querySelectorAll('img')) {
      const src = img.getAttribute('src') ?? '';
      img.removeAttribute('src');
      img.setAttribute('loading', 'eager');
      if (/^data:image\//i.test(src)) img.src = src;
      else if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//')) {
        // Fetching it would tell whoever hosts it that this file was opened.
        img.replaceWith(el('span', { className: 'md-missing', textContent: `[${img.alt || 'image'}: online images are not loaded]`, title: src }));
      } else {
        const to = resolvePath(path, src);
        if (to === null) img.replaceWith(el('span', { className: 'md-missing', textContent: `[${img.alt || src}: outside the project]` }));
        else loadImage(img, to);
      }
    }
    for (const t of fragment.querySelectorAll('table')) {
      const wrap = el('div', { className: 'md-table' });
      t.replaceWith(wrap);
      wrap.append(t);
    }
    for (const pre of fragment.querySelectorAll('pre')) {
      const copy = el('button', { className: 'md-copy', title: 'Copy' });
      copy.append(codicon('copy'));
      copy.setAttribute('aria-label', 'Copy code');
      copy.addEventListener('click', () => api.copyText(pre.querySelector('code')?.textContent ?? pre.textContent));
      pre.append(copy);
    }
    const top = pane.scrollTop;
    // A wiki page has its own header, contents and list of what links to it, in place of the plain front matter.
    const extra = chrome?.({ view, path }) ?? null;
    const front = extra ? extra.before : meta ? [el('details', { className: 'md-meta' }, el('summary', { textContent: 'Front matter' }), el('pre', { textContent: meta }))] : [];
    pane.replaceChildren(...front, fragment, ...(extra?.after ?? []));
    pane.scrollTop = top;
    for (const figure of figures) figure.draw(() => mine === turn && figure.node.isConnected);
  }
  // A new colour theme draws the diagrams again, in the colours that suit it.
  const stopTheme = onDiagramTheme(() => { if (drawing && mode !== 'edit') render(); });
  const soon = () => { clearTimeout(timer); timer = setTimeout(() => { if (mode !== 'edit') render(); }, 150); };

  pane.addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (!a) return;
    e.preventDefault();
    if (a.dataset.wikiNew) open.newPage?.(a.dataset.wikiNew);
    else if (a.dataset.url) open.url(a.dataset.url);
    else if (a.dataset.file !== undefined) open.file(a.dataset.file, a.dataset.anchor);
    else if (a.dataset.anchor !== undefined) pane.querySelector(`[id="${CSS.escape(a.dataset.anchor)}"]`)?.scrollIntoView({ block: 'start' });
  });

  // Keep the preview about where the editor is.
  view.scrollDOM.addEventListener('scroll', () => {
    if (mode !== 'split') return;
    const range = view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight;
    if (range > 0) pane.scrollTop = (view.scrollDOM.scrollTop / range) * (pane.scrollHeight - pane.clientHeight);
  });
  view.dispatch({ effects: StateEffect.appendConfig.of(EditorView.updateListener.of((u) => { if (u.docChanged) soon(); })) });

  function set(next) {
    mode = next;
    card.el.classList.remove('md-view-split', 'md-view-preview', 'md-view-edit');
    card.el.classList.add(`md-view-${mode}`);
    button.querySelector('.codicon').className = `codicon codicon-${mode === 'edit' ? 'edit' : mode === 'preview' ? 'open-preview' : 'split-horizontal'}`;
    const after = MODES[(MODES.indexOf(mode) + 1) % MODES.length];
    button.title = `${NAMES[mode]}. Click for: ${NAMES[after].toLowerCase()}`;
    button.setAttribute('aria-label', button.title);
    if (mode !== 'edit') render();
    view.requestMeasure();
  }
  const button = el('button', { className: 'md-mode' });
  button.append(codicon('split-horizontal'));
  button.addEventListener('click', () => set(MODES[(MODES.indexOf(mode) + 1) % MODES.length]));
  set('split');

  return { button, scrollTo: (id) => pane.querySelector(`[id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'start' }), cycle: () => button.click(), refresh: () => mode !== 'edit' && render(), dispose: () => { clearTimeout(timer); turn++; stopTheme(); } };
}
