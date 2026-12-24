// Keyboard shortcuts as data: how a key is named, what the defaults are, how the person's own file
// (keybindings.json, VS Code's format) and the older `keybindings` setting change them, and which
// shortcuts clash. A binding is { id, key, when, source }.

const MODIFIERS = ['Ctrl', 'Alt', 'Shift', 'Meta'];
const ALIASES = {
  control: 'Ctrl', ctrl: 'Ctrl', alt: 'Alt', option: 'Alt', opt: 'Alt', shift: 'Shift', meta: 'Meta', cmd: 'Meta', command: 'Meta', win: 'Meta', windows: 'Meta', super: 'Meta',
};
const NAMES = {
  left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown', arrowleft: 'ArrowLeft', arrowright: 'ArrowRight', arrowup: 'ArrowUp', arrowdown: 'ArrowDown', esc: 'Escape', escape: 'Escape', return: 'Enter', enter: 'Enter', del: 'Delete', delete: 'Delete',
  pgup: 'PageUp', pageup: 'PageUp', pgdn: 'PageDown', pagedown: 'PageDown', ins: 'Insert', insert: 'Insert', home: 'Home', end: 'End', tab: 'Tab', backspace: 'Backspace',
  space: 'Space', spacebar: 'Space', backtick: '`', minus: '-', equal: '=', plus: '+', comma: ',', period: '.', slash: '/', backslash: '\\',
};
const PUNCTUATION = new Set(['`', '-', '=', '[', ']', '\\', ';', "'", ',', '.', '/', '+']);

/** One key's name as the app writes it: letters upper case, F-keys as F5, named keys as ArrowUp. */
function nameOf(part) {
  const lower = part.toLowerCase();
  if (NAMES[lower]) return NAMES[lower];
  if (/^f([1-9]|1\d|2[0-4])$/.test(lower)) return lower.toUpperCase();
  if (/^[a-z]$/.test(lower)) return lower.toUpperCase();
  if (/^\d$/.test(lower)) return lower;
  if (PUNCTUATION.has(part)) return part;
  return null;
}

/**
 * A shortcut as one canonical string: "ctrl+shift+p", "Ctrl-Shift-P" and "Shift+Control+P" are all "Ctrl+Shift+P".
 * Returns null for text that is not a single shortcut. Chords (two keys in a row) are not supported.
 * @param {string} text
 */
export function normalizeKey(text) {
  let raw = String(text ?? '').trim();
  if (!raw) return null;
  // ctrl-shift-p is allowed, as long as it is not Ctrl and the minus key.
  if (!raw.includes('+') && raw.length > 1 && raw.includes('-') && !raw.endsWith('-')) raw = raw.replace(/-/g, '+');
  const tokens = (raw === '+' ? ['+'] : raw.endsWith('++') ? [...raw.slice(0, -2).split('+'), '+'] : raw.split('+')).map((t) => t.trim());
  if (!tokens.length || tokens.some((t) => t === '')) return null;
  const mods = new Set();
  let key = null;
  for (const [i, part] of tokens.entries()) {
    const alias = ALIASES[part.toLowerCase()];
    if (i === tokens.length - 1) key = nameOf(part);
    else if (alias) mods.add(alias);
    else return null;
  }
  if (!key) return null;
  return [...MODIFIERS.filter((m) => mods.has(m)), key].join('+');
}

/** The shortcut a keyboard event makes, in the same form. */
export function eventKey(e) {
  const code = e.code ?? '';
  const name = code.startsWith('Key') ? code.slice(3) : code.startsWith('Digit') ? code.slice(5)
    : { Backquote: '`', Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Quote: "'", Semicolon: ';', Space: 'Space' }[code] ?? e.key;
  return [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Meta', name].filter(Boolean).join('+');
}

/** Whether a key is only a modifier, which cannot be a shortcut by itself. */
export const isModifierOnly = (e) => ['Control', 'Alt', 'Shift', 'Meta', 'OS', 'AltGraph'].includes(e.key);

const WHEN = new Set(['', 'editor', '!editor', 'debugging', '!debugging']);
/** The conditions a binding can have; anything else is read as no condition and reported. */
export const normalizeWhen = (text) => {
  const w = String(text ?? '').trim().replace(/^editorTextFocus$|^editorFocus$/, 'editor').replace(/^!editorTextFocus$|^!editorFocus$/, '!editor').replace(/^inDebugMode$/, 'debugging').replace(/^!inDebugMode$/, '!debugging');
  return WHEN.has(w) ? w : null;
};

/**
 * @param {{ id: string, key?: string, when?: string }[]} commands what the app registers, with the default keys
 * @param {Record<string, string>} legacy the older `keybindings` setting: a command id and the key that replaces its default
 * @param {unknown} entries keybindings.json: [{ key, command, when }], where a command starting with "-" takes that key away
 * @returns {{ bindings: { id: string, key: string, when: string, source: 'default' | 'setting' | 'user' }[], problems: string[] }}
 */
export function resolveBindings(commands, legacy = {}, entries = []) {
  const ids = new Set(commands.map((c) => c.id));
  const problems = [];
  /** @type {{ id: string, key: string, when: string, source: 'default' | 'setting' | 'user' }[]} */
  let bindings = [];
  for (const c of commands) {
    const replaced = Object.hasOwn(legacy, c.id);
    const key = normalizeKey(replaced ? legacy[c.id] : c.key);
    if (key) bindings.push({ id: c.id, key, when: c.when ?? '', source: replaced ? 'setting' : 'default' });
    else if (replaced && legacy[c.id]) problems.push(`"${legacy[c.id]}" is not a shortcut (for ${c.id})`);
  }
  if (!Array.isArray(entries)) {
    if (entries) problems.push('keybindings.json should hold a list');
    return { bindings, problems };
  }
  for (const [i, entry] of entries.entries()) {
    const where = `keybindings.json entry ${i + 1}`;
    if (!entry || typeof entry !== 'object' || typeof entry.command !== 'string') { problems.push(`${where} has no command`); continue; }
    const removing = entry.command.startsWith('-');
    const id = removing ? entry.command.slice(1) : entry.command;
    if (!ids.has(id)) { problems.push(`${where}: there is no command ${id}`); continue; }
    const key = normalizeKey(entry.key);
    if (!key) { problems.push(`${where}: "${entry.key}" is not a shortcut`); continue; }
    const when = normalizeWhen(entry.when);
    if (when === null) { problems.push(`${where}: the condition "${entry.when}" is not known (use editor or !editor)`); continue; }
    if (removing) bindings = bindings.filter((b) => !(b.id === id && b.key === key));
    else if (!bindings.some((b) => b.id === id && b.key === key && b.when === when)) bindings.push({ id, key, when, source: 'user' });
  }
  return { bindings, problems };
}

const overlap = (a, b) => a === b || a === '' || b === '';

/** Shortcuts that two commands both want in the same place: Map of key -> commands that clash. */
export function conflictsOf(bindings) {
  const byKey = new Map();
  for (const b of bindings) byKey.set(b.key, [...(byKey.get(b.key) ?? []), b]);
  const out = new Map();
  for (const [key, list] of byKey) {
    const clash = list.filter((a, i) => list.some((b, j) => j !== i && a.id !== b.id && overlap(a.when, b.when)));
    if (clash.length) out.set(key, [...new Set(clash.map((b) => b.id))]);
  }
  return out;
}

/** The keybindings.json entries that give `bindings` from the defaults: removals for what went, additions for what is new. */
export function entriesFor(commands, bindings) {
  const defaults = commands.flatMap((c) => { const key = normalizeKey(c.key); return key ? [{ id: c.id, key, when: c.when ?? '' }] : []; });
  const same = (a, b) => a.id === b.id && a.key === b.key && a.when === b.when;
  const out = [];
  for (const d of defaults) if (!bindings.some((b) => same(b, d))) out.push({ key: d.key, command: `-${d.id}` });
  for (const b of bindings) if (!defaults.some((d) => same(b, d))) out.push({ key: b.key, command: b.id, ...(b.when ? { when: b.when } : {}) });
  return out;
}
