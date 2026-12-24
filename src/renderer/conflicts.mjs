// Merge conflicts in an editor: the two sides are coloured, and each conflict gets "Accept Current",
// "Accept Incoming", "Accept Both" and "Use Base" above it. Git leaves the markers in the file; this only
// edits the text, so saving and staging stay the person's own step.
import { Decoration, EditorView, WidgetType, keymap } from '@codemirror/view';
import { StateField, Prec } from '@codemirror/state';

const START = /^<{7}(?: (.*))?$/;
const BASE = /^\|{7}(?: (.*))?$/;
const MIDDLE = /^={7}$/;
const END = /^>{7}(?: (.*))?$/;
const MAX = 2_000_000; // a huge file is not a conflicted text file

/**
 * The conflicts in a list of lines. Lines are numbered from 0. A block that is not closed, or that
 * has its markers out of order, is not a conflict.
 * @param {string[]} lines
 * @returns {{ start: number, base: number | null, middle: number, end: number, current: string, incoming: string }[]}
 */
export function findConflicts(lines) {
  const found = [];
  let open = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/^[<|=>]/.test(line)) continue;
    let m;
    if ((m = START.exec(line))) open = { start: i, base: null, middle: null, current: m[1] ?? '' };
    else if (open && !open.middle && open.base === null && (m = BASE.exec(line))) open.base = i;
    else if (open && open.middle === null && MIDDLE.test(line)) open.middle = i;
    else if (open && open.middle !== null && (m = END.exec(line))) {
      found.push({ ...open, end: i, incoming: m[1] ?? '' });
      open = null;
    }
  }
  return found;
}

/** What replaces the whole conflict, lines markers included, for a choice: current, incoming, both or base. */
export function resolution(lines, conflict, choice) {
  const { start, base, middle, end } = conflict;
  const current = lines.slice(start + 1, base ?? middle);
  const incoming = lines.slice(middle + 1, end);
  if (choice === 'current') return current;
  if (choice === 'incoming') return incoming;
  if (choice === 'both') return [...current, ...incoming];
  if (choice === 'base') return base === null ? [] : lines.slice(base + 1, middle);
  throw new Error('Unknown choice');
}

class Actions extends WidgetType {
  constructor(conflict, lines) { super(); this.conflict = conflict; this.hasBase = conflict.base !== null; this.key = `${conflict.start}:${conflict.end}:${conflict.current}:${conflict.incoming}`; this.lines = lines; }
  eq(other) { return other.key === this.key; }
  toDOM(view) {
    const bar = document.createElement('div');
    bar.className = 'cm-conflict-actions';
    const add = (text, choice, title) => {
      const b = document.createElement('button');
      b.textContent = text;
      b.title = title;
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => resolve(view, this.conflict.start, choice));
      bar.append(b);
    };
    add('Accept Current', 'current', `Keep ${this.conflict.current || 'the current'} side`);
    add('Accept Incoming', 'incoming', `Keep ${this.conflict.incoming || 'the incoming'} side`);
    add('Accept Both', 'both', 'Keep both sides, current first');
    if (this.hasBase) add('Use Base', 'base', 'Go back to the common ancestor');
    return bar;
  }
  ignoreEvent() { return true; }
}

function linesOf(doc) {
  const out = [];
  for (let i = 1; i <= doc.lines; i++) out.push(doc.line(i).text);
  return out;
}

function decorate(state) {
  const { doc } = state;
  if (doc.length > MAX) return Decoration.none;
  // Only look closely when a marker could be there.
  let any = false;
  for (let i = 1; i <= doc.lines && !any; i++) any = doc.line(i).text.startsWith('<<<<<<<');
  if (!any) return Decoration.none;
  const lines = linesOf(doc);
  const ranges = [];
  for (const c of findConflicts(lines)) {
    const at = (n) => doc.line(n + 1);
    ranges.push(Decoration.widget({ widget: new Actions(c, lines), block: true, side: -1 }).range(at(c.start).from));
    for (let n = c.start; n <= c.end; n++) {
      const kind = n === c.start || n === c.base || n === c.middle || n === c.end ? 'marker'
        : n < (c.base ?? c.middle) ? 'current' : c.base !== null && n < c.middle ? 'base' : 'incoming';
      ranges.push(Decoration.line({ class: `cm-conflict-${kind}` }).range(at(n).from));
    }
  }
  return Decoration.set(ranges, true);
}

export const conflictMarkers = StateField.define({
  create: (state) => decorate(state),
  update: (value, tr) => (tr.docChanged ? decorate(tr.state) : value),
  provide: (field) => EditorView.decorations.from(field),
});

/** Resolves the conflict that starts on line `start` (0-based) in the editor. */
export function resolve(view, start, choice) {
  const lines = linesOf(view.state.doc);
  const conflict = findConflicts(lines).find((c) => c.start === start);
  if (!conflict) return false;
  const from = view.state.doc.line(conflict.start + 1).from;
  const last = view.state.doc.line(conflict.end + 1);
  const text = resolution(lines, conflict, choice);
  // The region ends with its last line's break, so the replacement does too.
  const to = Math.min(last.to + 1, view.state.doc.length);
  const insert = text.length ? `${text.join('\n')}${to > last.to ? '\n' : ''}` : '';
  view.dispatch({ changes: { from, to: text.length || to > last.to ? to : last.to, insert }, userEvent: 'input.merge', scrollIntoView: true });
  return true;
}

/** How many conflicts are left in the editor. */
export const conflictCount = (view) => findConflicts(linesOf(view.state.doc)).length;

/** Moves to the next (or previous) conflict, wrapping round. Returns false when there is none. */
export function goToConflict(view, direction = 1) {
  const lines = linesOf(view.state.doc);
  const found = findConflicts(lines);
  if (!found.length) return false;
  const here = view.state.doc.lineAt(view.state.selection.main.head).number - 1;
  const target = direction > 0 ? found.find((c) => c.start > here) ?? found[0] : [...found].reverse().find((c) => c.end < here || c.start < here) ?? found.at(-1);
  const line = view.state.doc.line(target.start + 1);
  view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: 'center' }) });
  return true;
}

// Ahead of the default keys that move a line: in a file with no conflicts these do nothing and the line moves.
export const conflictKeys = Prec.high(keymap.of([
  { key: 'Alt-ArrowDown', run: (view) => goToConflict(view, 1) },
  { key: 'Alt-ArrowUp', run: (view) => goToConflict(view, -1) },
]));
