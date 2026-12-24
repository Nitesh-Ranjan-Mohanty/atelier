// Colour themes, in VS Code's own format: a theme is { name, type, colors, tokenColors }. The built-in ones
// are written that way too, so a theme file from VS Code (the .json inside an extension) works as it is. This file
// turns a theme into what the app uses: colours for its surfaces (CSS variables), for the editor and for the terminal.
// It has no page in it, so it can be tested.

// ---- colours ----

/** "#rgb", "#rgba", "#rrggbb" or "#rrggbbaa" as { r, g, b, a } (a from 0 to 1), or null. */
export function parseHex(text) {
  const m = /^#([\da-f]{3,8})$/i.exec(String(text ?? '').trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
  if (h.length !== 6 && h.length !== 8) return null;
  return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1 };
}
const two = (n) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0');
export const toHex = ({ r, g, b, a = 1 }) => `#${two(r)}${two(g)}${two(b)}${a < 1 ? two(a * 255) : ''}`;

/** The colour a share of the way from one colour to another (opaque, over the first). */
export function mix(from, to, share) {
  const a = parseHex(from);
  const b = parseHex(to);
  if (!a || !b) return from;
  return toHex({ r: a.r + (b.r - a.r) * share, g: a.g + (b.g - a.g) * share, b: a.b + (b.b - a.b) * share });
}

/** A colour with its transparency laid over a background, as a plain colour. */
export function flatten(color, over) {
  const c = parseHex(color);
  const o = parseHex(over);
  if (!c) return color;
  if (c.a >= 1 || !o) return toHex({ ...c, a: 1 });
  return toHex({ r: c.r * c.a + o.r * (1 - c.a), g: c.g * c.a + o.g * (1 - c.a), b: c.b * c.a + o.b * (1 - c.a) });
}

const luminance = ({ r, g, b }) => {
  const ch = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
};
/** WCAG contrast of two colours; 4.5 reads as text. */
export function contrast(a, b) {
  const x = parseHex(a);
  const y = parseHex(b);
  if (!x || !y) return 1;
  const l1 = luminance(x);
  const l2 = luminance(y);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

// ---- the roles the interface's style sheets use (see themecss.js) ----

/** @typedef {'bg'|'editorBg'|'panelBg'|'border'|'borderStrong'|'inputBg'|'hover'|'selected'|'activeSelection'|'accent'|'link'|'fg'|'fgMuted'|'fgDim'} Role */

const pick = (colors, ...keys) => { for (const k of keys) if (typeof colors?.[k] === 'string' && parseHex(colors[k])) return colors[k]; return null; };
const dark = (type) => type === 'dark' || type === 'hc' || type === 'hc-dark';

/**
 * The colours of the interface, from a theme's colours. What a theme does not say is made from what it does: borders
 * and the dimmer text are mixes of its background and text colours, so a partial theme still looks like one theme.
 * @param {Record<string, string>} colors VS Code colour keys
 * @param {string} type 'dark', 'light', 'hc-dark' or 'hc-light'
 * @returns {Record<Role, string>}
 */
export function rolesFrom(colors = {}, type = 'dark') {
  const isDark = dark(type);
  const editorBg = pick(colors, 'editor.background') ?? (isDark ? '#1f1f1f' : '#ffffff');
  const fg = pick(colors, 'foreground', 'editor.foreground') ?? (isDark ? '#cccccc' : '#3b3b3b');
  const bg = pick(colors, 'sideBar.background', 'activityBar.background', 'titleBar.activeBackground') ?? editorBg;
  const over = (c) => flatten(c, editorBg);
  const accent = pick(colors, 'focusBorder', 'button.background', 'activityBarBadge.background', 'textLink.foreground') ?? (isDark ? '#0078d4' : '#005fb8');
  const border = pick(colors, 'sideBar.border', 'panel.border', 'activityBar.border', 'contrastBorder');
  const roles = {
    bg,
    editorBg,
    panelBg: pick(colors, 'editorWidget.background', 'sideBarSectionHeader.background', 'panel.background', 'menu.background') ?? mix(editorBg, fg, 0.06),
    border: border ? over(border) : mix(bg, fg, 0.13),
    borderStrong: pick(colors, 'input.border', 'menu.border', 'dropdown.border') ?? mix(bg, fg, 0.22),
    inputBg: pick(colors, 'input.background') ?? mix(bg, fg, 0.08),
    hover: over(pick(colors, 'list.hoverBackground') ?? mix(bg, fg, 0.09)),
    selected: over(pick(colors, 'list.inactiveSelectionBackground') ?? mix(bg, fg, 0.14)),
    activeSelection: over(pick(colors, 'list.activeSelectionBackground') ?? mix(bg, accent, 0.4)),
    accent,
    link: pick(colors, 'textLink.foreground') ?? accent,
    fg,
    fgMuted: pick(colors, 'descriptionForeground') ?? mix(fg, bg, 0.3),
    fgDim: mix(fg, bg, 0.45),
  };
  // Text must be readable on the surfaces it sits on, whatever a theme author chose for the rest.
  if (contrast(roles.fgMuted, roles.bg) < 3) roles.fgMuted = mix(roles.fg, roles.bg, 0.2);
  if (contrast(roles.fgDim, roles.bg) < 2.2) roles.fgDim = mix(roles.fg, roles.bg, 0.35);
  return roles;
}

// ---- the editor ----

/** The colours the editor needs, from a theme's colours, with fallbacks drawn from its background and text. */
export function editorColors(colors = {}, type = 'dark') {
  const isDark = dark(type);
  const background = pick(colors, 'editor.background') ?? (isDark ? '#1f1f1f' : '#ffffff');
  const foreground = pick(colors, 'editor.foreground', 'foreground') ?? (isDark ? '#cccccc' : '#3b3b3b');
  return {
    dark: isDark,
    background,
    foreground,
    cursor: pick(colors, 'editorCursor.foreground') ?? foreground,
    selection: pick(colors, 'editor.selectionBackground') ?? (isDark ? '#264f78' : '#add6ff'),
    inactiveSelection: pick(colors, 'editor.inactiveSelectionBackground') ?? mix(background, foreground, 0.12),
    lineHighlight: pick(colors, 'editor.lineHighlightBackground') ?? mix(background, foreground, 0.05),
    gutterBackground: pick(colors, 'editorGutter.background') ?? background,
    lineNumber: pick(colors, 'editorLineNumber.foreground') ?? mix(foreground, background, 0.55),
    activeLineNumber: pick(colors, 'editorLineNumber.activeForeground') ?? foreground,
    matchingBracket: pick(colors, 'editorBracketMatch.background') ?? mix(background, foreground, 0.25),
    findMatch: pick(colors, 'editor.findMatchHighlightBackground', 'editor.findMatchBackground') ?? (isDark ? '#ea5c0055' : '#ea5c0055'),
    widget: pick(colors, 'editorWidget.background', 'editorSuggestWidget.background') ?? mix(background, foreground, 0.08),
    widgetBorder: pick(colors, 'editorWidget.border', 'editorSuggestWidget.border', 'contrastBorder') ?? mix(background, foreground, 0.2),
    whitespace: pick(colors, 'editorWhitespace.foreground') ?? mix(background, foreground, 0.3),
  };
}

// What each kind of text in code is called in VS Code's themes, most specific scope first for the matching below.
export const CATEGORIES = [
  ['comment', 'comment'], ['string', 'string'], ['regexp', 'string.regexp'], ['number', 'constant.numeric'], ['constant', 'constant'],
  ['keyword', 'keyword'], ['control', 'keyword.control'], ['operator', 'keyword.operator'], ['storage', 'storage.type'],
  ['function', 'entity.name.function'], ['type', 'entity.name.type'], ['class', 'entity.name.class'], ['variable', 'variable'],
  ['parameter', 'variable.parameter'], ['property', 'variable.other.property'], ['tag', 'entity.name.tag'], ['attribute', 'entity.other.attribute-name'],
  ['punctuation', 'punctuation'], ['heading', 'markup.heading'], ['link', 'markup.underline.link'], ['bold', 'markup.bold'], ['italic', 'markup.italic'],
  ['invalid', 'invalid'], ['decorator', 'meta.decorator'], ['escape', 'constant.character.escape'], ['namespace', 'entity.name.namespace'],
];

/**
 * The style for each category of code, from a theme's token colours: the entry whose scope is the longest match
 * (the category itself, or a scope that starts it) wins, as in VS Code.
 * @param {{ scope?: string | string[], settings?: { foreground?: string, fontStyle?: string } }[]} tokenColors
 * @returns {Record<string, { color?: string, bold?: boolean, italic?: boolean, underline?: boolean }>}
 */
export function tokenStyles(tokenColors) {
  const out = {};
  if (!Array.isArray(tokenColors)) return out;
  const entries = [];
  for (const entry of tokenColors) {
    const scopes = [entry?.scope].flat().filter((s) => typeof s === 'string').flatMap((s) => s.split(',')).map((s) => s.trim()).filter(Boolean);
    const s = entry?.settings ?? {};
    for (const scope of scopes) entries.push({ scope, color: parseHex(s.foreground) ? s.foreground : undefined, fontStyle: typeof s.fontStyle === 'string' ? s.fontStyle : undefined });
  }
  for (const [name, canonical] of CATEGORIES) {
    let best = null;
    for (const e of entries) {
      // "keyword" covers "keyword.control", and a theme that styles "keyword.control" styles only that.
      if ((canonical === e.scope || canonical.startsWith(`${e.scope}.`)) && (!best || e.scope.length >= best.scope.length)) best = e;
    }
    if (!best) continue;
    const style = {};
    if (best.color) style.color = best.color;
    if (best.fontStyle !== undefined) {
      const words = best.fontStyle.split(/\s+/);
      style.bold = words.includes('bold');
      style.italic = words.includes('italic');
      style.underline = words.includes('underline');
    }
    if (Object.keys(style).length) out[name] = style;
  }
  return out;
}

// ---- terminal ----

const ANSI = ['Black', 'Red', 'Green', 'Yellow', 'Blue', 'Magenta', 'Cyan', 'White'];
const ANSI_KEYS = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];

/** xterm's colours, from a theme's terminal.* colours; null when the theme has none (the defaults are used). */
export function terminalColors(colors = {}, type = 'dark') {
  const background = pick(colors, 'terminal.background', 'panel.background', 'editor.background');
  const foreground = pick(colors, 'terminal.foreground', 'editor.foreground', 'foreground');
  const hasAnsi = ANSI.some((n) => pick(colors, `terminal.ansi${n}`));
  if (!background && !foreground && !hasAnsi) return null;
  const out = {};
  if (background) out.background = background;
  if (foreground) { out.foreground = foreground; out.cursor = pick(colors, 'terminalCursor.foreground') ?? foreground; }
  const selection = pick(colors, 'terminal.selectionBackground', 'editor.selectionBackground');
  if (selection) out.selectionBackground = selection;
  ANSI.forEach((n, i) => {
    const normal = pick(colors, `terminal.ansi${n}`);
    const bright = pick(colors, `terminal.ansiBright${n}`);
    if (normal) out[ANSI_KEYS[i]] = normal;
    if (bright) out[`bright${n}`] = bright;
  });
  return { ...out, type };
}

// ---- reading a theme ----

/**
 * What a VS Code theme file says, checked. A theme with no colours at all is refused; things this app does not
 * read (an included theme, a .tmTheme path) are named.
 * @param {any} json
 * @param {string} fallbackName
 * @returns {{ theme: { id: string, label: string, type: string, colors: Record<string, string>, tokenColors: any[] } | null, problems: string[] }}
 */
export function readTheme(json, fallbackName = 'Theme') {
  const problems = [];
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { theme: null, problems: ['A theme file holds one object'] };
  const colors = {};
  if (json.colors && typeof json.colors === 'object') for (const [k, v] of Object.entries(json.colors)) if (typeof v === 'string' && parseHex(v)) colors[k] = v;
  if (typeof json.include === 'string') problems.push(`It includes ${json.include}, which is not read; only what is in this file counts`);
  let tokenColors = [];
  if (Array.isArray(json.tokenColors)) tokenColors = json.tokenColors.filter((t) => t && typeof t === 'object');
  else if (typeof json.tokenColors === 'string') problems.push('Its token colours are in another file (a .tmTheme), which is not read');
  if (!Object.keys(colors).length && !tokenColors.length) return { theme: null, problems: [...problems, 'It has no colors and no tokenColors'] };
  const rawType = String(json.type ?? '').toLowerCase();
  const bg = colors['editor.background'];
  // A theme without a type is judged by its background.
  const light = rawType === 'light' || rawType === 'hc-light' || (!rawType && bg && luminance(parseHex(bg)) > 0.4);
  const hc = rawType.startsWith('hc') || rawType === 'hcdark' || rawType === 'hclight';
  const type = hc ? (light ? 'hc-light' : 'hc-dark') : light ? 'light' : 'dark';
  const label = typeof json.name === 'string' && json.name.trim() ? json.name.trim().slice(0, 60) : fallbackName;
  return { theme: { id: `user:${label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`, label, type, colors, tokenColors }, problems };
}

// ---- built-in themes ----

const T = (id, label, type, bg, fg, c, tokens) => ({
  id, label, type,
  colors: {
    'editor.background': bg, 'editor.foreground': fg, foreground: fg,
    'sideBar.background': c.side, 'activityBar.background': c.side, 'titleBar.activeBackground': c.side,
    'panel.border': c.border, 'sideBar.border': c.border, 'input.background': c.input, 'input.border': c.border,
    'list.hoverBackground': c.hover, 'list.inactiveSelectionBackground': c.select, 'list.activeSelectionBackground': c.active ?? c.select,
    focusBorder: c.accent, 'button.background': c.accent, 'textLink.foreground': c.link ?? c.accent, descriptionForeground: c.muted,
    'editor.selectionBackground': c.selection, 'editor.lineHighlightBackground': c.line, 'editorCursor.foreground': c.cursor ?? fg,
    'editorLineNumber.foreground': c.number, 'editorLineNumber.activeForeground': fg, 'editorWidget.background': c.widget ?? c.side,
    'terminal.background': bg, 'terminal.foreground': fg,
    ...(c.ansi ?? {}),
  },
  tokenColors: [
    { scope: 'comment', settings: { foreground: tokens.comment, fontStyle: tokens.commentStyle ?? 'italic' } },
    { scope: 'string', settings: { foreground: tokens.string } },
    { scope: 'string.regexp', settings: { foreground: tokens.regexp ?? tokens.string } },
    { scope: 'constant.numeric', settings: { foreground: tokens.number } },
    { scope: 'constant', settings: { foreground: tokens.constant ?? tokens.number } },
    { scope: 'keyword', settings: { foreground: tokens.keyword } },
    { scope: 'keyword.operator', settings: { foreground: tokens.operator ?? tokens.keyword } },
    { scope: 'storage', settings: { foreground: tokens.storage ?? tokens.keyword } },
    { scope: 'entity.name.function', settings: { foreground: tokens.function } },
    { scope: 'entity.name.type', settings: { foreground: tokens.type } },
    { scope: 'entity.name.class', settings: { foreground: tokens.type } },
    { scope: 'variable', settings: { foreground: tokens.variable ?? fg } },
    { scope: 'variable.other.property', settings: { foreground: tokens.property ?? tokens.variable ?? fg } },
    { scope: 'entity.name.tag', settings: { foreground: tokens.tag ?? tokens.keyword } },
    { scope: 'entity.other.attribute-name', settings: { foreground: tokens.attribute ?? tokens.function } },
    { scope: 'punctuation', settings: { foreground: tokens.punctuation ?? fg } },
    { scope: 'markup.heading', settings: { foreground: tokens.function, fontStyle: 'bold' } },
    { scope: 'markup.underline.link', settings: { foreground: tokens.string } },
    { scope: 'invalid', settings: { foreground: '#ff5555' } },
  ],
});

export const BUILTIN = [
  // The two the interface was made in; they use the editor and terminal colours from before.
  { id: 'dark-modern', label: 'Dark Modern', type: 'dark', colors: {}, tokenColors: [], default: true },
  { id: 'light-modern', label: 'Light Modern', type: 'light', colors: {}, tokenColors: [], default: true },
  T('monokai', 'Monokai', 'dark', '#272822', '#f8f8f2', { side: '#1e1f1c', border: '#3e3d32', input: '#3e3d32', hover: '#3e3d32', select: '#49483e', accent: '#a6e22e', muted: '#a59f85', selection: '#49483e', line: '#3e3d32', cursor: '#f8f8f0', number: '#90908a' },
    { comment: '#88846f', string: '#e6db74', number: '#ae81ff', keyword: '#f92672', function: '#a6e22e', type: '#66d9ef', attribute: '#a6e22e', tag: '#f92672' }),
  T('solarized-dark', 'Solarized Dark', 'dark', '#002b36', '#a4b2b2', { side: '#00212b', border: '#003847', input: '#003847', hover: '#073642', select: '#0a4150', accent: '#268bd2', muted: '#657b83', selection: '#073642', line: '#073642', number: '#586e75' },
    { comment: '#586e75', string: '#2aa198', number: '#d33682', keyword: '#859900', function: '#268bd2', type: '#b58900', tag: '#268bd2', attribute: '#93a1a1' }),
  T('solarized-light', 'Solarized Light', 'light', '#fdf6e3', '#475c63', { side: '#eee8d5', border: '#ddd6c1', input: '#f5eedb', hover: '#eee8d5', select: '#e4ddc8', accent: '#268bd2', muted: '#657b83', selection: '#eee8d5', line: '#eee8d5', number: '#93a1a1' },
    { comment: '#93a1a1', string: '#2aa198', number: '#d33682', keyword: '#859900', function: '#268bd2', type: '#b58900', tag: '#268bd2', attribute: '#586e75' }),
  T('dracula', 'Dracula', 'dark', '#282a36', '#f8f8f2', { side: '#21222c', border: '#191a21', input: '#343746', hover: '#2d2f3d', select: '#44475a', accent: '#bd93f9', muted: '#9ea1b7', selection: '#44475a', line: '#2f3240', number: '#6272a4' },
    { comment: '#6272a4', string: '#f1fa8c', number: '#bd93f9', keyword: '#ff79c6', function: '#50fa7b', type: '#8be9fd', attribute: '#50fa7b', tag: '#ff79c6' }),
  T('one-dark', 'One Dark', 'dark', '#282c34', '#abb2bf', { side: '#21252b', border: '#181a1f', input: '#1d1f23', hover: '#2c313a', select: '#2c313a', active: '#37404c', accent: '#528bff', muted: '#8b929e', selection: '#3e4451', line: '#2c313c', number: '#636d83' },
    { comment: '#7f848e', string: '#98c379', number: '#d19a66', keyword: '#c678dd', function: '#61afef', type: '#e5c07b', variable: '#e06c75', tag: '#e06c75', attribute: '#d19a66' }),
  T('github-dark', 'GitHub Dark', 'dark', '#0d1117', '#c9d1d9', { side: '#010409', border: '#30363d', input: '#0d1117', hover: '#161b22', select: '#1f2937', accent: '#1f6feb', link: '#58a6ff', muted: '#8b949e', selection: '#264f78', line: '#161b22', number: '#6e7681' },
    { comment: '#8b949e', string: '#a5d6ff', number: '#79c0ff', keyword: '#ff7b72', function: '#d2a8ff', type: '#ffa657', variable: '#ffa657', tag: '#7ee787', attribute: '#79c0ff' }),
  T('github-light', 'GitHub Light', 'light', '#ffffff', '#24292f', { side: '#f6f8fa', border: '#d0d7de', input: '#ffffff', hover: '#eaeef2', select: '#ddf4ff', accent: '#0969da', muted: '#57606a', selection: '#b6e3ff', line: '#f6f8fa', number: '#8c959f' },
    { comment: '#6e7781', string: '#0a3069', number: '#0550ae', keyword: '#cf222e', function: '#8250df', type: '#953800', variable: '#953800', tag: '#116329', attribute: '#0550ae' }),
  T('nord', 'Nord', 'dark', '#2e3440', '#d8dee9', { side: '#3b4252', border: '#2b303b', input: '#3b4252', hover: '#3b4252', select: '#434c5e', accent: '#5e81ac', link: '#88c0d0', muted: '#9aa5b8', selection: '#434c5e', line: '#3b4252', number: '#616e88' },
    { comment: '#616e88', string: '#a3be8c', number: '#b48ead', keyword: '#81a1c1', function: '#88c0d0', type: '#8fbcbb', tag: '#81a1c1', attribute: '#8fbcbb' }),
  T('hc-dark', 'High Contrast Dark', 'hc-dark', '#000000', '#ffffff', { side: '#000000', border: '#6fc3df', input: '#000000', hover: '#1a1a1a', select: '#0f4a85', accent: '#6fc3df', link: '#3794ff', muted: '#ffffff', selection: '#ffffff40', line: '#1a1a1a', number: '#ffffff', widget: '#0c141f' },
    { comment: '#7ca668', commentStyle: '', string: '#ce9178', number: '#b5cea8', keyword: '#569cd6', function: '#dcdcaa', type: '#4ec9b0', variable: '#9cdcfe', tag: '#569cd6', attribute: '#9cdcfe' }),
  T('hc-light', 'High Contrast Light', 'hc-light', '#ffffff', '#292929', { side: '#ffffff', border: '#0f4a85', input: '#ffffff', hover: '#e6eefa', select: '#cfe3fb', accent: '#0f4a85', muted: '#292929', selection: '#0f4a8540', line: '#eef3fb', number: '#292929', widget: '#f2f2f2' },
    { comment: '#515151', commentStyle: '', string: '#0f4a85', number: '#096d48', keyword: '#0f4a85', function: '#5e2cbc', type: '#185e73', variable: '#001080', tag: '#0f4a85', attribute: '#264f78' }),
];

/** Every theme the person can choose: the built-in ones, then their own. */
export const allThemes = (user = []) => [...BUILTIN, ...user];
export const themeById = (id, user = []) => allThemes(user).find((t) => t.id === id) ?? null;
