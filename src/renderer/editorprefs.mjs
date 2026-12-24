// What a code card does and shows because of settings: the pieces of CodeMirror's basic setup that
// can be turned off, and the extras VS Code has on top of it (coloured bracket pairs, visible
// whitespace, rulers, relative line numbers, sticky scroll, cursor styles). All of it is a pure
// function of the settings, so changing a setting re-creates one extension list for each editor.
import { EditorView, GutterMarker, Decoration, ViewPlugin, gutter, highlightActiveLine, keymap, lineNumbers,
  highlightActiveLineGutter, highlightSpecialChars, drawSelection, dropCursor, rectangularSelection, scrollPastEnd, showPanel } from '@codemirror/view';
import { EditorState, Prec, RangeSetBuilder } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { bracketMatching, defaultHighlightStyle, foldGutter, foldKeymap, indentOnInput, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { lintKeymap } from '@codemirror/lint';
import { indentationMarkers } from '@replit/codemirror-indentation-markers';
import { regionFolding } from './textcommands.mjs';
import { linkedTags } from './linkedtags.mjs';

/** CodeMirror's basic setup, minus what a setting can turn off (see preferences) and with VS Code's mouse. */
export const baseSetup = [
  lineNumbers(),
  highlightActiveLineGutter(),
  highlightSpecialChars(),
  history(),
  drawSelection(),
  dropCursor(),
  EditorState.allowMultipleSelections.of(true),
  // Alt+click adds a cursor; Shift+Alt+drag selects a column, as in VS Code.
  EditorView.clickAddsSelectionRange.of((e) => e.altKey && !e.shiftKey),
  rectangularSelection({ eventFilter: (e) => e.altKey && e.shiftKey && e.button === 0 }),
  indentOnInput(),
  syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
  bracketMatching(),
  autocompletion(),
  highlightSelectionMatches(),
  regionFolding,
  keymap.of([...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, ...lintKeymap]),
];

// ---- coloured bracket pairs ----

const OPEN = '([{';
const CLOSE = ')]}';
const SKIP = /string|comment|regex|template|char(?:acter)?\b|quoted|attribute/i;
const MAX_SCAN = 200_000; // characters read from the start to know how deep a bracket is
const COLORS = 3;

const bad = Decoration.mark({ class: 'cm-bracket-bad' });
const levels = Array.from({ length: COLORS }, (_, i) => Decoration.mark({ class: `cm-bracket-${i}` }));

/** Brackets in strings and comments are not brackets. */
function quoted(state, from, to) {
  const out = [];
  syntaxTree(state).iterate({ from, to, enter: (node) => { if (SKIP.test(node.name)) { out.push([node.from, node.to]); return false; } return undefined; } });
  return out;
}

/**
 * The decorations for the brackets in view: the nth level of nesting takes the nth colour, and a closing
 * bracket with no opener is marked.
 * @param {import('@codemirror/state').EditorState} state
 * @param {readonly { from: number, to: number }[]} visible
 */
export function bracketMarks(state, visible) {
  const builder = new RangeSetBuilder();
  if (!visible.length) return builder.finish();
  const end = visible.at(-1).to;
  const start = end > MAX_SCAN ? visible[0].from : 0;
  const skip = quoted(state, start, end);
  const text = state.doc.sliceString(start, end);
  const stack = [];
  let s = 0;
  let v = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const open = OPEN.indexOf(ch);
    const close = open < 0 ? CLOSE.indexOf(ch) : -1;
    if (open < 0 && close < 0) continue;
    const pos = start + i;
    while (s < skip.length && skip[s][1] <= pos) s++;
    if (s < skip.length && skip[s][0] <= pos) continue;
    let depth;
    let wrong = false;
    if (open >= 0) {
      depth = stack.length;
      stack.push(open);
    } else if (stack.length && stack.at(-1) === close) {
      stack.pop();
      depth = stack.length;
    } else wrong = true;
    while (v < visible.length && visible[v].to < pos) v++;
    if (v < visible.length && visible[v].from <= pos) builder.add(pos, pos + 1, wrong ? bad : levels[depth % COLORS]);
  }
  return builder.finish();
}

const bracketColors = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = bracketMarks(view.state, view.visibleRanges); }

  update(u) {
    if (u.docChanged || u.viewportChanged || syntaxTree(u.state) !== syntaxTree(u.startState)) this.decorations = bracketMarks(u.state, u.view.visibleRanges);
  }
}, { decorations: (v) => v.decorations });

// ---- visible whitespace ----

const space = Decoration.mark({ class: 'cm-ws-space' });
const tab = Decoration.mark({ class: 'cm-ws-tab' });

const PATTERNS = {
  all: /[ \t]+/g,
  boundary: /^[ \t]+|[ \t]+$|\t+| {2,}/g,
  trailing: /[ \t]+$/g,
};

/** Marks for spaces and tabs in some text, as an ordered list of [from, to, decoration]. */
export function whitespaceMarks(text, base, mode) {
  const re = PATTERNS[mode];
  const out = [];
  if (!re) return out;
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (!m[0]) { re.lastIndex++; continue; }
    // A run with both is split, so each part is drawn as what it is.
    let i = 0;
    while (i < m[0].length) {
      const tabs = m[0][i] === '\t';
      let j = i;
      while (j < m[0].length && (m[0][j] === '\t') === tabs) j++;
      out.push([base + m.index + i, base + m.index + j, tabs ? tab : space]);
      i = j;
    }
  }
  return out;
}

const whitespace = (mode) => ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = this.build(view); }

  update(u) { if (u.docChanged || u.viewportChanged || (mode === 'selection' && u.selectionSet)) this.decorations = this.build(u.view); }

  build(view) {
    const builder = new RangeSetBuilder();
    if (mode === 'selection') {
      for (const r of view.state.selection.ranges) {
        if (r.empty || r.to - r.from > 20_000) continue;
        for (const [a, b, d] of whitespaceMarks(view.state.sliceDoc(r.from, r.to), r.from, 'all')) builder.add(a, b, d);
      }
      return builder.finish();
    }
    for (const { from, to } of view.visibleRanges) {
      for (let pos = from; pos <= to;) {
        const line = view.state.doc.lineAt(pos);
        const a = Math.max(from, line.from);
        const b = Math.min(to, line.to);
        // Only the part of the line in view, but its ends are the line's own.
        const chunk = line.text.slice(a - line.from, b - line.from);
        for (const [x, y, d] of whitespaceMarks(chunk, a, mode)) builder.add(x, y, d);
        pos = line.to + 1;
      }
    }
    return builder.finish();
  }
}, { decorations: (v) => v.decorations });

// ---- relative line numbers ----

class RelativeNumber extends GutterMarker {
  constructor(text, current) { super(); this.text = text; this.current = current; }

  eq(other) { return other.text === this.text && other.current === this.current; }

  toDOM() { const s = document.createElement('span'); s.textContent = this.text; if (this.current) s.className = 'cm-current-line-number'; return s; }
}

/** Distance from the cursor's line, and the real number on the cursor's own line. */
export const relativeNumber = (line, cursorLine) => (line === cursorLine ? { text: String(line), current: true } : { text: String(Math.abs(line - cursorLine)), current: false });

const relativeLineNumbers = gutter({
  class: 'cm-lineNumbers cm-relativeNumbers',
  lineMarker(view, line) {
    const here = view.state.doc.lineAt(view.state.selection.main.head).number;
    const { text, current } = relativeNumber(view.state.doc.lineAt(line.from).number, here);
    return new RelativeNumber(text, current);
  },
  lineMarkerChange: (u) => u.selectionSet || u.docChanged,
  initialSpacer: (view) => new RelativeNumber(String(view.state.doc.lines), false),
});

// ---- sticky scroll ----

// The kinds of block worth pinning, whatever the language calls them.
const SCOPE = /(?:Function|Method|Class|Interface|Struct|Enum|Module|Namespace|Impl|Trait|Rule|Declaration|Definition|Decl|Element|Heading|Section)/;
const MAX_STICKY = 3;

/** The blocks around a line that start above it: [{ line, text }] from the outermost in. */
export function stickyScopes(state, lineNumber) {
  const doc = state.doc;
  const line = doc.line(Math.min(lineNumber, doc.lines));
  const indent = /^\s*/.exec(line.text)[0].length;
  const found = [];
  const seen = new Set();
  for (let node = syntaxTree(state).resolveInner(line.from + indent, 1); node; node = node.parent) {
    if (!SCOPE.test(node.name)) continue;
    const first = doc.lineAt(node.from);
    const last = doc.lineAt(node.to);
    if (first.number >= line.number || last.number <= first.number || last.number < line.number || seen.has(first.number)) continue;
    seen.add(first.number);
    const text = first.text.trim();
    if (text) found.push({ line: first.number, text });
  }
  return found.reverse().slice(-MAX_STICKY);
}

const stickyScroll = showPanel.of((view) => {
  const dom = document.createElement('div');
  dom.className = 'cm-sticky';
  dom.setAttribute('aria-hidden', 'true');
  const render = (number) => {
    const scopes = number > 1 ? stickyScopes(view.state, number) : [];
    // The scope of the first visible line starts at it or above it; only lines scrolled out of sight pin.
    const rows = scopes.filter((s) => s.line < number);
    const same = rows.length === dom.children.length && rows.every((r, i) => dom.children[i].textContent === r.text);
    if (same) return;
    dom.replaceChildren(...rows.map((r) => {
      const row = document.createElement('div');
      row.textContent = r.text;
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const at = view.state.doc.line(r.line).from;
        view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: 'start' }) });
        view.focus();
      });
      return row;
    }));
    dom.hidden = !rows.length;
  };
  // Reading the layout is not allowed while the editor updates, which is when a panel is made.
  const measure = {};
  const draw = () => view.requestMeasure({
    key: measure,
    read: () => view.state.doc.lineAt(view.lineBlockAtHeight(view.scrollDOM.scrollTop).from).number,
    write: render,
  });
  const onScroll = () => draw();
  view.scrollDOM.addEventListener('scroll', onScroll, { passive: true });
  draw();
  return { dom, top: true, update: draw, destroy: () => view.scrollDOM.removeEventListener('scroll', onScroll) };
});

// ---- the extension list for a set of settings ----

const RULER = (columns) => {
  const lines = columns.map((c) => `linear-gradient(to right, var(--ruler, rgba(128,128,128,.3)) 0 1px, transparent 1px) calc(6px + ${c}ch) 0 / 1px 100% no-repeat`);
  return lines.join(', ');
};

/** Whole numbers from a list setting, such as the columns for rulers. */
export const columnsOf = (list) => [...new Set((list ?? []).map((v) => Number.parseInt(v, 10)).filter((n) => Number.isInteger(n) && n > 0 && n < 1000))].sort((a, b) => a - b);

function lineHeightOf(n) {
  const v = Number(n);
  if (!(v > 0)) return null;
  return v < 8 ? String(v) : `${v}px`;
}

/**
 * Everything a setting changes in an editor, as one list. Put it in a Compartment and reconfigure it
 * when settings change.
 * @param {Record<string, any>} s settings
 * @param {{ minimap?: any, large?: boolean, markup?: boolean }} [parts] things the card adds itself; large leaves out what is slow on a big file
 */
export function preferences(s, parts = {}) {
  const theme = {
    '&': { fontSize: `${s['editor.fontSize']}px` },
    '.cm-content, .cm-gutters': {
      ...(s['editor.fontFamily'] ? { fontFamily: s['editor.fontFamily'] } : {}),
      fontVariantLigatures: s['editor.fontLigatures'] ? 'normal' : 'none',
    },
    ...(lineHeightOf(s['editor.lineHeight']) ? { '.cm-scroller': { lineHeight: lineHeightOf(s['editor.lineHeight']) } } : {}),
  };
  const cursor = s['editor.cursorStyle'];
  if (cursor === 'block') Object.assign(theme, { '.cm-cursor, .cm-dropCursor': { borderLeft: 'none', width: '1ch', backgroundColor: 'var(--cursor-block, rgba(174, 175, 173, 0.55))' } });
  else if (cursor === 'underline') Object.assign(theme, { '.cm-cursor, .cm-dropCursor': { borderLeft: 'none', width: '1ch', borderBottom: '2px solid var(--cursor-line, #aeafad)' } });
  else if (cursor === 'line-thin') Object.assign(theme, { '.cm-cursor, .cm-dropCursor': { borderLeftWidth: '1px' } });
  if (s['editor.cursorBlinking'] === 'solid') Object.assign(theme, { '.cm-cursorLayer': { animation: 'none !important' } });
  const numbers = s['editor.lineNumbers'];
  if (numbers === 'off' || numbers === 'relative') Object.assign(theme, { '.cm-lineNumbers:not(.cm-relativeNumbers)': { display: 'none !important' } });
  if (numbers === 'off') Object.assign(theme, { '.cm-relativeNumbers': { display: 'none !important' } });
  if (s['editor.highlightActiveLine'] === false) Object.assign(theme, { '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'transparent !important' } });
  const rulers = columnsOf(s['editor.rulers']);
  if (rulers.length) Object.assign(theme, { '.cm-content': { background: RULER(rulers) } });

  const mode = s['editor.renderWhitespace'];
  return [
    EditorView.theme(theme),
    EditorState.tabSize.of(Math.min(16, Math.max(1, Number(s['editor.tabSize']) || 4))),
    s['editor.wordWrap'] ? EditorView.lineWrapping : [],
    numbers === 'relative' ? relativeLineNumbers : [],
    s['editor.guides.indentation'] === false || parts.large ? [] : indentationMarkers({ thickness: 1, colors: { dark: '#404040', activeDark: '#707070' } }),
    s['editor.folding'] === false ? [] : foldGutter(),
    s['editor.highlightActiveLine'] === false ? [] : highlightActiveLine(),
    s['editor.autoClosingBrackets'] === false ? [] : [closeBrackets(), Prec.high(keymap.of(closeBracketsKeymap))],
    s['editor.bracketPairColorization'] === false || parts.large ? [] : bracketColors,
    mode && mode !== 'none' && !parts.large ? whitespace(mode) : [],
    s['editor.stickyScroll'] && !parts.large ? stickyScroll : [],
    s['editor.linkedEditing'] !== false && parts.markup && !parts.large ? linkedTags : [],
    s['editor.scrollBeyondLastLine'] ? scrollPastEnd() : [],
    parts.minimap ?? [],
  ];
}
