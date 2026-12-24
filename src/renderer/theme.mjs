// Dark or light, set in settings (workbench.theme) and followed from the system when it says "system", and a
// colour theme chosen on top of that (workbench.colorTheme): one of the built-in themes, or a VS Code theme file
// the person added. The interface colours come from the style sheets (light.css and themed.css are made from them
// at build time); the code, diffs and terminals take theirs from here.
import { vscodeDark, vscodeLight } from '@uiw/codemirror-theme-vscode';
import { EditorView } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { editorColors, rolesFrom, terminalColors, themeById, tokenStyles } from './themes.mjs';

let dark = true;
let theme = null; // the colour theme in use when it is not one of the two the interface was made in
let userThemes = [];
let chosen = '';
const listeners = new Set();
let built = null; // { id, extension, terminal }

export const isDark = () => dark;
/** The CodeMirror theme for the current mode and colour theme. */
export const editorTheme = () => (theme ? (built?.id === theme.id ? built.extension : (built = buildFor(theme)).extension) : dark ? vscodeDark : vscodeLight);
/** Called with true for dark, false for light, whenever the mode or the colour theme changes. */
export const onTheme = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
/** The id of the colour theme in use ('' for the default of the mode). */
export const colorThemeId = () => theme?.id ?? '';

export const DARK_TERMINAL = {
  background: '#181818', foreground: '#cccccc', cursor: '#cccccc', selectionBackground: '#264f78',
  black: '#000000', red: '#cd3131', green: '#0dbc79', yellow: '#e5e510', blue: '#2472c8', magenta: '#bc3fbc', cyan: '#11a8cd', white: '#e5e5e5',
  brightBlack: '#666666', brightRed: '#f14c4c', brightGreen: '#23d18b', brightYellow: '#f5f543', brightBlue: '#3b8eea', brightMagenta: '#d670d6', brightCyan: '#29b8db', brightWhite: '#e5e5e5',
};
export const LIGHT_TERMINAL = {
  background: '#f8f8f8', foreground: '#3b3b3b', cursor: '#3b3b3b', selectionBackground: '#add6ff',
  black: '#000000', red: '#cd3131', green: '#00a060', yellow: '#949800', blue: '#0451a5', magenta: '#bc05bc', cyan: '#0598bc', white: '#555555',
  brightBlack: '#666666', brightRed: '#cd3131', brightGreen: '#14ce14', brightYellow: '#b5ba00', brightBlue: '#0451a5', brightMagenta: '#bc05bc', brightCyan: '#0598bc', brightWhite: '#a5a5a5',
};
export const terminalTheme = () => {
  const base = dark ? DARK_TERMINAL : LIGHT_TERMINAL;
  const own = theme && (built?.id === theme.id ? built : (built = buildFor(theme))).terminal;
  return own ? { ...base, ...own } : base;
};

// ---- the editor, from a theme ----

const style = (s) => ({ ...(s.color ? { color: s.color } : {}), ...(s.bold ? { fontWeight: 'bold' } : s.bold === false ? { fontWeight: 'normal' } : {}), ...(s.italic ? { fontStyle: 'italic' } : s.italic === false ? { fontStyle: 'normal' } : {}), ...(s.underline ? { textDecoration: 'underline' } : {}) });

// Which of the editor's kinds of text each category of a theme's token colours paints.
const TAGS = {
  comment: [t.comment, t.lineComment, t.blockComment, t.docComment],
  string: [t.string, t.character, t.docString],
  regexp: [t.regexp],
  escape: [t.escape],
  number: [t.number, t.integer, t.float],
  constant: [t.bool, t.null, t.atom, t.self, t.constant(t.variableName)],
  keyword: [t.keyword, t.modifier, t.moduleKeyword, t.definitionKeyword],
  control: [t.controlKeyword],
  operator: [t.operator, t.operatorKeyword, t.compareOperator, t.logicOperator, t.arithmeticOperator, t.updateOperator, t.typeOperator, t.derefOperator],
  storage: [t.definitionKeyword, t.modifier],
  function: [t.function(t.variableName), t.function(t.propertyName), t.macroName],
  type: [t.typeName],
  class: [t.className],
  namespace: [t.namespace],
  variable: [t.variableName, t.definition(t.variableName), t.local(t.variableName)],
  property: [t.propertyName, t.definition(t.propertyName)],
  tag: [t.tagName],
  attribute: [t.attributeName],
  punctuation: [t.punctuation, t.bracket, t.separator, t.angleBracket, t.squareBracket, t.paren, t.brace],
  heading: [t.heading],
  link: [t.link, t.url],
  bold: [t.strong],
  italic: [t.emphasis],
  invalid: [t.invalid],
  decorator: [t.annotation],
};

function buildFor(def) {
  const e = editorColors(def.colors, def.type);
  const view = EditorView.theme({
    '&': { color: e.foreground, backgroundColor: e.background },
    '.cm-content': { caretColor: e.cursor },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: e.cursor },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: e.selection },
    '.cm-selectionMatch': { backgroundColor: e.inactiveSelection },
    '.cm-activeLine': { backgroundColor: e.lineHighlight },
    '.cm-gutters': { backgroundColor: e.gutterBackground, color: e.lineNumber, border: 'none' },
    '.cm-activeLineGutter': { backgroundColor: e.lineHighlight, color: e.activeLineNumber },
    '&.cm-focused .cm-matchingBracket': { backgroundColor: e.matchingBracket },
    '.cm-searchMatch': { backgroundColor: e.findMatch },
    '.cm-tooltip': { backgroundColor: e.widget, border: `1px solid ${e.widgetBorder}`, color: e.foreground },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: e.selection, color: e.foreground },
    '.cm-panels': { backgroundColor: e.widget, color: e.foreground },
    '.cm-ws-space, .cm-ws-tab': { color: e.whitespace },
  }, { dark: e.dark });
  const styles = tokenStyles(def.tokenColors);
  const specs = [];
  for (const [name, s] of Object.entries(styles)) if (TAGS[name]) specs.push({ tag: TAGS[name], ...style(s) });
  const terminal = terminalColors(def.colors, def.type);
  if (terminal) delete terminal.type;
  return { id: def.id, extension: [view, syntaxHighlighting(HighlightStyle.define(specs))], terminal };
}

// ---- choosing ----

const system = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
let mode = 'dark';
let applied = '';

const VARS = ['bg', 'editorBg', 'panelBg', 'border', 'borderStrong', 'inputBg', 'hover', 'selected', 'activeSelection', 'accent', 'link', 'fg', 'fgMuted', 'fgDim'];

function apply() {
  const found = chosen ? themeById(chosen, userThemes) : null;
  // The two the interface was made in are only a way of saying dark and light.
  theme = found && !found.default ? found : null;
  const light = found ? found.type === 'light' || found.type === 'hc-light' : mode === 'light' ? true : mode === 'system' ? !(system?.matches ?? true) : false;
  const next = !light;
  const body = document.body;
  body.classList.toggle('light', light);
  body.classList.toggle('hc', !!theme && theme.type.startsWith('hc'));
  if (theme) {
    const roles = rolesFrom(theme.colors, theme.type);
    body.dataset.theme = theme.id;
    for (const r of VARS) body.style.setProperty(`--t-${r}`, roles[r]);
  } else {
    delete body.dataset.theme;
    for (const r of VARS) body.style.removeProperty(`--t-${r}`);
  }
  const token = `${theme?.id ?? ''}|${next}`;
  if (token === applied) return;
  applied = token;
  dark = next;
  for (const fn of listeners) fn(dark);
}
system?.addEventListener('change', () => mode === 'system' && !chosen && apply());

/** 'dark', 'light' or 'system'. Anything else is dark. */
export function setThemeMode(value) {
  mode = value === 'light' || value === 'system' ? value : 'dark';
  apply();
}

/** The colour theme by id ('' goes back to the default of the mode); an id that is not known is the default. */
export function setColorTheme(id, user = userThemes) {
  chosen = id || '';
  userThemes = user;
  apply();
}
