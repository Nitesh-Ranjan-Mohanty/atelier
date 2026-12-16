// The code editor inside a card, with the parts VS Code puts around it: minimap, indent guides,
// breadcrumbs and a status line.
import { basicSetup, EditorView } from 'codemirror';
import { keymap } from '@codemirror/view';
import { Compartment, EditorState, Prec } from '@codemirror/state';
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
import { yaml } from '@codemirror/lang-yaml';
import { vscodeDark } from '@uiw/codemirror-theme-vscode';
import { showMinimap } from '@replit/codemirror-minimap';
import { indentationMarkers } from '@replit/codemirror-indentation-markers';
import { codicon, fileIcon } from './icons.mjs';
import { getChunks, getOriginalDoc, unifiedMergeView } from '@codemirror/merge';

const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);

const js = (options) => () => javascript(options);
const LANGS = {
  js: ['JavaScript', js()], mjs: ['JavaScript', js()], cjs: ['JavaScript', js()],
  jsx: ['JavaScript JSX', js({ jsx: true })], ts: ['TypeScript', js({ typescript: true })],
  tsx: ['TypeScript JSX', js({ typescript: true, jsx: true })], json: ['JSON', json], css: ['CSS', css],
  html: ['HTML', html], md: ['Markdown', markdown], go: ['Go', go], py: ['Python', python], yaml: ['YAML', yaml], yml: ['YAML', yaml],
};
export const langOf = (path) => LANGS[path.split('.').pop().toLowerCase()] ?? ['Plain Text', () => []];

// Follow the file's own indentation so Tab does not mix styles.
function indentation(path, text) {
  if (/^\t/m.test(text) || (path.endsWith('.go') && !/^ {2,}\S/m.test(text))) return { unit: '\t', label: 'Tab Size: 4' };
  const widths = [...text.matchAll(/^( +)[^ \n*]/gm)].map((m) => m[1].length).filter((n) => n > 1);
  const size = widths.length ? Math.min(8, Math.min(...widths)) : path.endsWith('.py') ? 4 : 2;
  return { unit: ' '.repeat(size), label: `Spaces: ${size}` };
}

export function createEditor({ path, text, parent, onSave, onChange, settings }) {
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

  const prefs = new Compartment();
  const server = new Compartment(); // filled in when a language server takes the file
  const blame = new Compartment(); // inline blame, in a git repository
  const notes = new Compartment(); // blame beside every line
  const review = new Compartment(); // highlighted changes, in follow mode
  // The minimap is the costliest part, so only cards you can actually read get one.
  let detailed = false;
  let current = settings;
  const preferences = (s) => [
    EditorView.theme({ '&': { fontSize: `${s['editor.fontSize']}px` } }),
    s['editor.wordWrap'] ? EditorView.lineWrapping : [],
    // Turned off with null, not removed: the plugin throws if its state field disappears.
    showMinimap.of(s['editor.minimap'] && detailed ? { create: () => ({ dom: el('div') }), displayText: 'blocks', showOverlay: 'mouse-over' } : null),
  ];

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
      prefs.of(preferences(settings)),
      server.of([]),
      blame.of([]),
      notes.of([]),
      review.of([]),
      EditorState.phrases.of({ Accept: 'Keep', Reject: 'Undo' }),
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
    server,
    setBlame: (extension) => view.dispatch({ effects: blame.reconfigure(extension) }),
    setNotes: (extension) => view.dispatch({ effects: notes.reconfigure(extension) }),
    // Shows what differs from original, with Keep and Undo on each change. null turns it off.
    // onKeep gets the new original; onUndo means the text changed and should be saved.
    setReview: (original, { onKeep, onUndo } = {}) => view.dispatch({
      effects: review.reconfigure(original === null ? [] : [
        unifiedMergeView({ original, gutter: true, mergeControls: true, syntaxHighlightDeletions: true }),
        EditorView.updateListener.of((u) => {
          if (u.transactions.some((t) => t.isUserEvent('accept'))) onKeep(getOriginalDoc(u.state).toString());
          if (u.transactions.some((t) => t.isUserEvent('revert'))) onUndo();
        }),
      ]),
    }),
    changedChunks: () => getChunks(view.state)?.chunks.length ?? 0,
    applySettings: (s) => { current = s; view.dispatch({ effects: prefs.reconfigure(preferences(s)) }); },
    setDetailed: (value) => {
      if (value === detailed) return;
      detailed = value;
      view.dispatch({ effects: prefs.reconfigure(preferences(current)) });
    },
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
