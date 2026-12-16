// The code editor inside a card, with the parts VS Code puts around it: minimap, indent guides,
// breadcrumbs and a status line.
import { basicSetup, EditorView } from 'codemirror';
import { keymap } from '@codemirror/view';
import { EditorState, Prec } from '@codemirror/state';
import { indentWithTab } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { search } from '@codemirror/search';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { markdown } from '@codemirror/lang-markdown';
import { go } from '@codemirror/lang-go';
import { python } from '@codemirror/lang-python';
import { vscodeDark } from '@uiw/codemirror-theme-vscode';
import { showMinimap } from '@replit/codemirror-minimap';
import { indentationMarkers } from '@replit/codemirror-indentation-markers';
import { codicon, fileIcon } from './icons.mjs';

const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);

const js = (options) => () => javascript(options);
const LANGS = {
  js: ['JavaScript', js()], mjs: ['JavaScript', js()], cjs: ['JavaScript', js()],
  jsx: ['JavaScript JSX', js({ jsx: true })], ts: ['TypeScript', js({ typescript: true })],
  tsx: ['TypeScript JSX', js({ typescript: true, jsx: true })], json: ['JSON', json], css: ['CSS', css],
  html: ['HTML', html], md: ['Markdown', markdown], go: ['Go', go], py: ['Python', python],
};
const langOf = (path) => LANGS[path.split('.').pop().toLowerCase()] ?? ['Plain Text', () => []];

// Follow the file's own indentation so Tab does not mix styles.
function indentation(path, text) {
  if (/^\t/m.test(text) || (path.endsWith('.go') && !/^ {2,}\S/m.test(text))) return { unit: '\t', label: 'Tab Size: 4' };
  const widths = [...text.matchAll(/^( +)[^ \n*]/gm)].map((m) => m[1].length).filter((n) => n > 1);
  const size = widths.length ? Math.min(8, Math.min(...widths)) : path.endsWith('.py') ? 4 : 2;
  return { unit: ' '.repeat(size), label: `Spaces: ${size}` };
}

export function createEditor({ path, text, parent, onSave, onChange }) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const indent = indentation(path, text);
  const position = el('span', { className: 'position' });
  const language = el('span', { textContent: langOf(path)[0] });
  const bar = el('footer');
  bar.append(position, el('span', { textContent: indent.label }), el('span', { textContent: 'UTF-8' }),
    el('span', { textContent: eol === '\n' ? 'LF' : 'CRLF' }), language);

  const showPosition = (state) => {
    const { head, from, to } = state.selection.main;
    const line = state.doc.lineAt(head);
    position.textContent = `Ln ${line.number}, Col ${head - line.from + 1}${to > from ? ` (${to - from} selected)` : ''}`;
  };

  const view = new EditorView({
    doc: text,
    parent,
    extensions: [
      Prec.highest(keymap.of([{ key: 'Mod-s', run: () => { onSave(); return true; } }])),
      search({ top: true }), // where VS Code puts it
      basicSetup,
      keymap.of([indentWithTab]),
      vscodeDark,
      indentUnit.of(indent.unit),
      EditorState.tabSize.of(4),
      indentationMarkers({ thickness: 1, colors: { dark: '#404040', activeDark: '#707070' } }),
      showMinimap.of({ create: () => ({ dom: el('div') }), displayText: 'blocks', showOverlay: 'mouse-over' }),
      langOf(path)[1](),
      EditorView.updateListener.of((u) => {
        if (u.docChanged || u.selectionSet) showPosition(u.state);
        if (u.docChanged) onChange();
      }),
    ],
  });
  showPosition(view.state);

  return {
    view,
    status: bar,
    // The document with the line endings the file came with.
    text: () => view.state.doc.sliceString(0, view.state.doc.length, eol),
    setPath: (next) => { language.textContent = langOf(next)[0]; },
  };
}

// folder > folder > file; clicking a part shows it in the explorer.
export function breadcrumbs(path, onPick) {
  const parts = path.split('/');
  return parts.flatMap((name, i) => {
    const last = i === parts.length - 1;
    const crumb = el('span', { className: 'crumb' });
    if (last) crumb.append(fileIcon(path));
    crumb.append(name);
    crumb.addEventListener('click', () => onPick(parts.slice(0, i + 1).join('/')));
    return last ? [crumb] : [crumb, codicon('chevron-right')];
  });
}
