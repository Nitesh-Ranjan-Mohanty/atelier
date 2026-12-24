// The code editor inside a card, with the parts VS Code puts around it: minimap, indent guides,
// breadcrumbs and a status line whose parts can be clicked (position, indentation, encoding, line
// endings, language).
import { EditorView, keymap } from '@codemirror/view';
import { Annotation, Compartment, EditorState, Prec } from '@codemirror/state';
import { indentWithTab } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { search } from '@codemirror/search';
import { showMinimap } from '@replit/codemirror-minimap';
import { codicon, fileIcon } from './icons.mjs';
import { getChunks, getOriginalDoc, unifiedMergeView } from '@codemirror/merge';
import { LANGS, languageKey, langOf } from './languages.mjs';
import { colorSwatches, expandOnTab, snippetSource } from './snippets.mjs';
import { conflictKeys, conflictMarkers } from './conflicts.mjs';
import { editorTheme } from './theme.mjs';
import { baseSetup, preferences } from './editorprefs.mjs';
import { urlLinks } from './links.mjs';
import { detectIndentation, finalNewline, run, trimTrailingWhitespace } from './textcommands.mjs';

export { langOf };

const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);

/** What indentation a new file uses: its own, when the setting says to look, otherwise the settings. */
export function indentationFor(path, text, s) {
  if (s['editor.detectIndentation'] !== false) return detectIndentation(path, text);
  return { insertSpaces: s['editor.insertSpaces'] !== false, size: Math.min(16, Math.max(1, Number(s['editor.tabSize']) || 4)) };
}
const unitOf = ({ insertSpaces, size }) => (insertSpaces ? ' '.repeat(size) : '\t');
const indentLabel = ({ insertSpaces, size }) => (insertSpaces ? `Spaces: ${size}` : `Tab Size: ${size}`);

/** Line endings for a text: what it uses, or the setting for a text that has none yet. */
export function eolFor(text, s) {
  if (text.includes('\r\n')) return '\r\n';
  if (text.includes('\n')) return '\n';
  return s?.['files.eol'] === 'crlf' ? '\r\n' : '\n';
}

export function createEditor({ path, text, parent, onSave, onChange, onStatus, onJump, onLink, settings, extensions: extra = [], encoding = { id: 'utf8', label: 'UTF-8' }, large = false }) {
  let eol = eolFor(text, settings);
  let indent = indentationFor(path, text, settings);
  let chosenLanguage; // set when the person picks a language; undefined means "by the file name"
  const lang = new Compartment();
  const indentation = new Compartment();
  const languageExtension = () => (large ? [] : (chosenLanguage === undefined ? langOf(path) : chosenLanguage === null ? ['Plain Text', () => []] : LANGS[chosenLanguage])[1]());
  const languageName = () => (chosenLanguage === undefined ? langOf(path)[0] : chosenLanguage === null ? 'Plain Text' : LANGS[chosenLanguage][0]);

  // The status line: each part is a button for the picker of that setting.
  const part = (kind, title) => {
    const node = el('span', { className: 'status-item', tabIndex: 0, title });
    node.setAttribute('role', 'button');
    node.dataset.status = kind;
    const go = () => onStatus?.(kind, api);
    node.addEventListener('click', go);
    node.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    return node;
  };
  const position = part('position', 'Go to line (Ctrl+G)');
  position.className += ' position';
  const indentItem = part('indentation', 'Select indentation');
  const encodingItem = part('encoding', 'Select encoding');
  const eolItem = part('eol', 'Select end of line sequence');
  const language = part('language', 'Select language mode');
  const bar = el('footer');
  bar.append(position, indentItem, encodingItem, eolItem, language);
  const labels = () => {
    indentItem.textContent = indentLabel(indent);
    encodingItem.textContent = encoding.label;
    eolItem.textContent = eol === '\n' ? 'LF' : 'CRLF';
    language.textContent = `${large ? 'Large file: ' : ''}${languageName()}`;
  };
  labels();

  const showPosition = (state) => {
    const { head, from, to } = state.selection.main;
    const line = state.doc.lineAt(head);
    const cursors = state.selection.ranges.length > 1 ? `${state.selection.ranges.length} cursors, ` : '';
    position.textContent = `${cursors}Ln ${line.number}, Col ${head - line.from + 1}${to > from ? ` (${to - from} selected)` : ''}`;
  };

  const prefs = new Compartment();
  const appearance = new Compartment(); // dark or light
  const server = new Compartment(); // filled in when a language server takes the file
  const blame = new Compartment(); // inline blame, in a git repository
  const notes = new Compartment(); // blame beside every line
  const review = new Compartment(); // highlighted changes, in follow mode
  const quick = new Compartment(); // changed lines in the margin, in a git repository
  // The minimap is the costliest part, so only cards you can actually read get one.
  let detailed = false;
  let current = settings;
  const minimap = (s) => showMinimap.of(s['editor.minimap'] && detailed && !large ? { create: () => ({ dom: el('div') }), displayText: 'blocks', showOverlay: 'mouse-over' } : null);
  // Turned off with null, not removed: the plugin throws if its state field disappears.
  const markup = new Set(['html', 'htm', 'vue', 'svelte', 'xml', 'svg', 'xsl', 'xsd', 'plist', 'xaml', 'jsx', 'tsx']).has(languageKey(path));
  const preferencesOf = (s) => preferences(s, { minimap: minimap(s), large, markup });
  const lightPrefs = (s) => preferences(s, { large, markup });

  // Another view of the same text, for reading one part of a file while editing another. Every
  // change goes to all the views; the Sync note stops it going round again.
  const Sync = Annotation.define();
  const mirrors = new Set();
  const forward = (u) => {
    if (!u.docChanged || u.transactions.some((t) => t.annotation(Sync))) return;
    for (const other of [view, ...mirrors]) if (other !== u.view) other.dispatch({ changes: u.changes, annotations: Sync.of(true) });
  };
  const key = languageKey(path);
  const snippets = snippetSource(key, path);
  const indentExtensions = () => [indentUnit.of(unitOf(indent)), EditorState.tabSize.of(indent.insertSpaces ? Math.min(16, Math.max(1, Number(current['editor.tabSize']) || 4)) : indent.size)];
  const shared = () => [
    search({ top: true }), // where VS Code puts it
    baseSetup,
    keymap.of([indentWithTab]),
    appearance.of(editorTheme()),
    indentation.of(indentExtensions()),
    lang.of(languageExtension()),
    // Snippets for the language, offered with everything else; a language server's own list adds them itself.
    snippets ? EditorState.languageData.of(() => [{ autocomplete: snippets }]) : [],
    expandOnTab(key),
    colorSwatches(key),
    conflictMarkers,
    conflictKeys,
    onLink && !large ? urlLinks(onLink) : [],
    EditorView.updateListener.of(forward),
  ];

  const view = new EditorView({
    doc: text,
    parent,
    extensions: [
      Prec.highest(keymap.of([{ key: 'Mod-s', run: () => { onSave(); return true; } }])),
      shared(),
      prefs.of(preferencesOf(settings)),
      server.of([]),
      blame.of([]),
      notes.of([]),
      review.of([]),
      quick.of([]),
      ...extra,
      EditorState.phrases.of({ Accept: 'Keep', Reject: 'Undo' }),
      EditorView.updateListener.of((u) => {
        if (u.docChanged || u.selectionSet) showPosition(u.state);
        if (u.docChanged) onChange();
        // A long jump (go to line, a definition, a search result) is a place to come back to.
        if (u.selectionSet && !u.docChanged && onJump) {
          const before = u.startState.doc.lineAt(u.startState.selection.main.head).number;
          const after = u.state.doc.lineAt(u.state.selection.main.head).number;
          if (Math.abs(after - before) > 10) onJump(before);
        }
      }),
    ],
  });
  showPosition(view.state);

  const api = {
    view,
    server,
    setBlame: (extension) => view.dispatch({ effects: blame.reconfigure(extension) }),
    setNotes: (extension) => view.dispatch({ effects: notes.reconfigure(extension) }),
    setQuickDiff: (extension) => view.dispatch({ effects: quick.reconfigure(extension) }),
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
    applySettings: (s) => {
      current = s;
      view.dispatch({ effects: [prefs.reconfigure(preferencesOf(s)), indentation.reconfigure(indentExtensions())] });
      for (const m of mirrors) m.dispatch({ effects: [prefs.reconfigure(lightPrefs(s)), indentation.reconfigure(indentExtensions())] });
    },
    // Dark or light, for this view and every mirror of it.
    setDark: () => { for (const v of [view, ...mirrors]) v.dispatch({ effects: appearance.reconfigure(editorTheme()) }); },
    // A second view of this text in another element. Closing it does not close the file.
    mirror: (element) => {
      const other = new EditorView({
        doc: view.state.doc,
        parent: element,
        extensions: [Prec.highest(keymap.of([{ key: 'Mod-s', run: () => { onSave(); return true; } }])), shared(), prefs.of(lightPrefs(current))],
      });
      mirrors.add(other);
      return { view: other, destroy: () => { mirrors.delete(other); other.destroy(); } };
    },
    sourceFor: () => snippets,
    setDetailed: (value) => {
      if (value === detailed) return;
      detailed = value;
      view.dispatch({ effects: prefs.reconfigure(preferencesOf(current)) });
    },
    status: bar,
    // The document with the line endings the file came with.
    text: () => view.state.doc.sliceString(0, view.state.doc.length, eol),
    setPath: (next) => {
      path = next;
      if (chosenLanguage === undefined) for (const v of [view, ...mirrors]) v.dispatch({ effects: lang.reconfigure(languageExtension()) });
      labels();
    },
    destroyMirrors: () => { for (const m of mirrors) m.destroy(); mirrors.clear(); },

    // ---- what the status line changes ----
    indent: () => ({ ...indent }),
    /** Indent with spaces or a tab from now on; says whether the text's existing indentation is left as it is. */
    setIndent: (next) => {
      indent = { insertSpaces: next.insertSpaces, size: Math.min(16, Math.max(1, next.size)) };
      for (const v of [view, ...mirrors]) v.dispatch({ effects: indentation.reconfigure(indentExtensions()) });
      labels();
    },
    eol: () => eol,
    setEol: (next) => {
      if (next === eol) return;
      eol = next;
      labels();
      onChange(); // the file now differs from what is on disk
    },
    encoding: () => encoding,
    setEncoding: (next) => { encoding = next; labels(); },
    language: () => ({ name: languageName(), key: chosenLanguage === undefined ? languageKey(path) : chosenLanguage }),
    setLanguage: (next) => {
      chosenLanguage = next;
      for (const v of [view, ...mirrors]) v.dispatch({ effects: lang.reconfigure(languageExtension()) });
      labels();
    },
    large: () => large,

    /**
     * What saving does to the text, as settings say: trim trailing spaces, end with a line break, drop
     * blank lines at the end. Returns whether the text changed.
     */
    beforeSave: (s = current) => {
      let changed = false;
      if (s['files.trimTrailingWhitespace']) changed = run(view, trimTrailingWhitespace) || changed;
      if (s['files.trimFinalNewlines'] || s['files.insertFinalNewline']) {
        changed = run(view, finalNewline, { insert: !!s['files.insertFinalNewline'], trim: !!s['files.trimFinalNewlines'] }) || changed;
      }
      return changed;
    },
  };
  return api;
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
