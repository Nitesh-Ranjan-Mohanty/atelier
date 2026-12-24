// The text commands of VS Code's Edit and Selection menus: change case, sort and join lines, trim,
// transpose, change indentation, add cursors, expand the selection and fold by level. Each takes an
// editor state and gives back a transaction (or null when there is nothing to do), so they can be
// tested without a page; run() applies one to a view.
import { EditorSelection } from '@codemirror/state';
import { foldEffect, foldable, foldedRanges, unfoldEffect, foldService } from '@codemirror/language';
import { selectParentSyntax } from '@codemirror/commands';

// ---- case ----

/** The words in a name: "fooBar_baz-qux" is foo, Bar, baz, qux. */
export function wordsOf(text) {
  return text.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

const capital = (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();

export const CASES = {
  upper: (t) => t.toUpperCase(),
  lower: (t) => t.toLowerCase(),
  // Each word starts with a capital; spacing and punctuation stay as they were.
  title: (t) => t.toLowerCase().replace(/(^|[^\p{L}\p{N}'])(\p{L})/gu, (_m, before, letter) => before + letter.toUpperCase()),
  snake: (t) => wordsOf(t).map((w) => w.toLowerCase()).join('_'),
  kebab: (t) => wordsOf(t).map((w) => w.toLowerCase()).join('-'),
  camel: (t) => wordsOf(t).map((w, i) => (i ? capital(w) : w.toLowerCase())).join(''),
  pascal: (t) => wordsOf(t).map(capital).join(''),
};

/** Changes the case of every selection; a cursor on its own changes the word it is in. */
export function transformCase(state, kind) {
  const change = CASES[kind];
  const changes = [];
  const ranges = state.selection.ranges.map((r) => {
    let { from, to } = r;
    if (from === to) {
      const word = state.wordAt(from);
      if (!word) return r;
      ({ from, to } = word);
    }
    const old = state.sliceDoc(from, to);
    const next = change(old);
    if (next !== old) changes.push({ from, to, insert: next });
    return r;
  });
  return changes.length ? { changes, selection: EditorSelection.create(ranges, state.selection.mainIndex), scrollIntoView: true, userEvent: 'input' } : null;
}

// ---- lines ----

// The whole lines a range touches. A range that ends at the very start of a line leaves that line out.
function blockOf(state, r) {
  const first = state.doc.lineAt(r.from);
  let last = state.doc.lineAt(r.to);
  if (r.to > r.from && r.to === last.from && last.number > first.number) last = state.doc.line(last.number - 1);
  return { from: first.from, to: last.to, first: first.number, last: last.number };
}

// Blocks to work on: one for each selection (joined where they touch). A lone cursor means the file.
function blocks(state, whole = true) {
  const { ranges } = state.selection;
  if (whole && ranges.length === 1 && ranges[0].empty) {
    // A final empty line is only the file's last line break, not a line to sort.
    let last = state.doc.lines;
    if (last > 1 && state.doc.line(last).length === 0) last--;
    return [{ from: 0, to: state.doc.line(last).to, first: 1, last }];
  }
  const sorted = ranges.map((r) => blockOf(state, r)).sort((a, b) => a.first - b.first);
  const out = [];
  for (const b of sorted) {
    const prev = out.at(-1);
    if (prev && b.first <= prev.last) {
      prev.to = Math.max(prev.to, b.to);
      prev.last = Math.max(prev.last, b.last);
    } else out.push({ ...b });
  }
  return out;
}

const linesOf = (state, b) => state.sliceDoc(b.from, b.to).split('\n');

function mapLines(state, change) {
  const changes = [];
  for (const b of blocks(state)) {
    const old = linesOf(state, b);
    const next = change(old);
    if (next.join('\n') !== old.join('\n')) changes.push({ from: b.from, to: b.to, insert: next.join('\n') });
  }
  return changes.length ? { changes, scrollIntoView: true, userEvent: 'input' } : null;
}

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export const sortLines = (state, { descending = false, caseInsensitive = false } = {}) => mapLines(state, (lines) => {
  const key = (l) => (caseInsensitive ? l.toLowerCase() : l);
  // Numbers inside a line sort as numbers: "a2" before "a10".
  const order = [...lines].sort((a, b) => key(a).localeCompare(key(b), undefined, { numeric: true, sensitivity: caseInsensitive ? 'base' : 'variant' }) || compare(a, b));
  return descending ? order.reverse() : order;
});

export const reverseLines = (state) => mapLines(state, (lines) => [...lines].reverse());

export const deleteDuplicateLines = (state) => mapLines(state, (lines) => {
  const seen = new Set();
  return lines.filter((l) => (seen.has(l) ? false : seen.add(l)));
});

/** Joins the lines of each selection; a cursor joins its line with the next. */
export function joinLines(state) {
  const changes = [];
  for (const b of blocks(state, false)) {
    const last = b.first === b.last ? Math.min(b.last + 1, state.doc.lines) : b.last;
    if (last === b.first) continue;
    let joined = state.doc.line(b.first).text;
    let tail = '';
    for (let n = b.first + 1; n <= last; n++) {
      const next = state.doc.line(n).text.replace(/^\s+/, '');
      if (!next) continue;
      const space = joined.trim() && !/\s$/.test(joined) ? ' ' : '';
      joined += space + next;
      tail += space + next;
    }
    changes.push({ from: state.doc.line(b.first).to, to: state.doc.line(last).to, insert: tail });
  }
  return changes.length ? { changes, userEvent: 'delete.join' } : null;
}

/** Removes spaces and tabs from the end of every line. */
export function trimTrailingWhitespace(state) {
  const changes = [];
  for (let n = 1; n <= state.doc.lines; n++) {
    const line = state.doc.line(n);
    const kept = line.text.replace(/[ \t]+$/, '');
    if (kept.length < line.text.length) changes.push({ from: line.from + kept.length, to: line.to });
  }
  return changes.length ? { changes, userEvent: 'delete' } : null;
}

/** Makes the text end with one line break (insert), or with none or one after dropping blank lines (trim). */
export function finalNewline(state, { insert = false, trim = false } = {}) {
  const text = state.doc.toString();
  if (trim) {
    let end = text.length;
    while (end > 0 && (text[end - 1] === '\n' || text[end - 1] === '\r')) end--;
    const wanted = insert && end > 0 ? '\n' : '';
    return text.slice(end) === wanted ? null : { changes: { from: end, to: text.length, insert: wanted } };
  }
  return insert && text.length && !text.endsWith('\n') ? { changes: { from: text.length, insert: '\n' } } : null;
}

/** A new line above each cursor's line, indented like it, with the cursor in it. */
export function insertLineAbove(state) {
  const changes = [];
  const done = new Set();
  const ranges = [];
  for (const r of state.selection.ranges) {
    const line = state.doc.lineAt(r.from);
    if (done.has(line.number)) continue;
    done.add(line.number);
    const indent = /^\s*/.exec(line.text)[0];
    changes.push({ from: line.from, insert: `${indent}\n` });
    ranges.push({ at: line.from, indent: indent.length });
  }
  const mapped = state.changes(changes);
  // The new text goes in before the old line, so a cursor in it is where the insertion starts plus its indent.
  return { changes, selection: EditorSelection.create(ranges.map((r) => EditorSelection.cursor(mapped.mapPos(r.at, -1) + r.indent))), scrollIntoView: true, userEvent: 'input' };
}

/** Swaps the two characters around each cursor (the last two when it is at the end of a line). */
export function transposeLetters(state) {
  const changes = [];
  for (const r of state.selection.ranges) {
    if (!r.empty) continue;
    const line = state.doc.lineAt(r.head);
    let at = r.head;
    if (at === line.to) at--;
    if (at <= line.from) continue;
    const pair = state.sliceDoc(at - 1, at + 1);
    changes.push({ from: at - 1, to: at + 1, insert: pair[1] + pair[0] });
  }
  return changes.length ? { changes, userEvent: 'input' } : null;
}

// ---- indentation ----

/** Rewrites the leading whitespace of every line with tabs or with spaces. */
export function convertIndentation(state, to, size = 4) {
  const changes = [];
  for (let n = 1; n <= state.doc.lines; n++) {
    const line = state.doc.line(n);
    const lead = /^[ \t]+/.exec(line.text)?.[0];
    if (!lead) continue;
    let columns = 0;
    for (const c of lead) columns += c === '\t' ? size - (columns % size) : 1;
    const next = to === 'tabs' ? '\t'.repeat(Math.floor(columns / size)) + ' '.repeat(columns % size) : ' '.repeat(columns);
    if (next !== lead) changes.push({ from: line.from, to: line.from + lead.length, insert: next });
  }
  return changes.length ? { changes, userEvent: 'input.indent' } : null;
}

/** The indentation a file uses, as VS Code would guess it. */
export function detectIndentation(path, text) {
  if (/^\t/m.test(text) || (path.endsWith('.go') && !/^ {2,}\S/m.test(text))) return { insertSpaces: false, size: 4 };
  const widths = [...text.matchAll(/^( +)[^ \n*]/gm)].map((m) => m[1].length).filter((n) => n > 1);
  // The most common step between one level and the next, not the smallest indent anywhere.
  if (widths.length) {
    const votes = new Map();
    let previous = 0;
    for (const w of widths) {
      const step = Math.abs(w - previous);
      if (step >= 2 && step <= 8) votes.set(step, (votes.get(step) ?? 0) + 1);
      previous = w;
    }
    const best = [...votes].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0];
    return { insertSpaces: true, size: best ?? Math.min(8, Math.min(...widths)) };
  }
  return { insertSpaces: true, size: path.endsWith('.py') ? 4 : 2 };
}

// ---- cursors ----

/** A cursor at the end of every line the selection covers. */
export function cursorsAtLineEnds(state) {
  const ranges = [];
  for (const r of state.selection.ranges) {
    const b = blockOf(state, r);
    for (let n = b.first; n <= b.last; n++) ranges.push(EditorSelection.cursor(state.doc.line(n).to));
  }
  return { selection: EditorSelection.create(ranges, ranges.length - 1), scrollIntoView: true };
}

// ---- selection ----

const stacks = new WeakMap(); // view -> { shown: selection last made here, before: [selections] }

/** Selects the next larger piece: the syntax node around it, then the line, then the file. */
export function expandSelection(view, chain = null) {
  const { state } = view;
  let entry = stacks.get(view);
  if (!entry || entry.shown !== state.selection) entry = { before: [], shown: null };
  const before = state.selection;
  let next = null;
  const main = state.selection.main;
  // A language server's ranges, smallest first, are better than the syntax tree when there are some.
  const bigger = chain?.find((r) => r.from <= main.from && r.to >= main.to && (r.from < main.from || r.to > main.to));
  if (bigger) next = EditorSelection.single(bigger.from, bigger.to);
  else selectParentSyntax({ state, dispatch: (tr) => { next = tr.selection; } });
  const same = (s) => s && s.main.from === main.from && s.main.to === main.to;
  if (!next || same(next)) {
    const line = state.doc.lineAt(main.from);
    const last = state.doc.lineAt(main.to);
    if (main.from > line.from || main.to < last.to) next = EditorSelection.single(line.from, last.to);
    else if (main.from > 0 || main.to < state.doc.length) next = EditorSelection.single(0, state.doc.length);
  }
  if (!next || same(next)) return false;
  entry.before.push(before);
  view.dispatch({ selection: next, scrollIntoView: true });
  entry.shown = view.state.selection;
  stacks.set(view, entry);
  return true;
}

/** Goes back to the selection from before the last expansion. */
export function shrinkSelection(view) {
  const entry = stacks.get(view);
  if (!entry || entry.shown !== view.state.selection || !entry.before.length) return false;
  view.dispatch({ selection: entry.before.pop(), scrollIntoView: true });
  entry.shown = view.state.selection;
  return true;
}

// ---- folding ----

// Every range that can be folded, with how deeply it is nested, in the order the lines come.
function foldRanges(state) {
  const found = [];
  const stack = [];
  for (let n = 1; n <= state.doc.lines; n++) {
    const line = state.doc.line(n);
    while (stack.length && stack.at(-1) < line.from) stack.pop();
    const range = foldable(state, line.from, line.to);
    if (range && range.to > range.from) {
      found.push({ ...range, depth: stack.length });
      stack.push(range.to);
    }
  }
  return found;
}

const isFolded = (state, from, to) => {
  let folded = false;
  foldedRanges(state).between(from, to, (a, b) => { if (a === from && b === to) folded = true; });
  return folded;
};

/** Folds the regions at one nesting level (1 is the outermost) and leaves the others as they are. */
export function foldLevel(view, level) {
  const { state } = view;
  const effects = foldRanges(state).filter((r) => r.depth === level - 1 && !isFolded(state, r.from, r.to)).map((r) => foldEffect.of({ from: r.from, to: r.to }));
  if (!effects.length) return false;
  view.dispatch({ effects });
  return true;
}

/** Folds the region at the cursor and everything inside it. */
export function foldRecursively(view, unfold = false) {
  const { state } = view;
  const line = state.doc.lineAt(state.selection.main.head);
  const outer = foldable(state, line.from, line.to);
  if (!outer) return false;
  const inside = foldRanges(state).filter((r) => r.from >= outer.from && r.to <= outer.to && !(r.from === outer.from && r.to === outer.to));
  const all = [{ from: outer.from, to: outer.to }, ...inside];
  const effects = unfold ? all.map((r) => unfoldEffect.of(r)) : all.filter((r) => !isFolded(state, r.from, r.to)).map((r) => foldEffect.of(r));
  if (!effects.length) return false;
  view.dispatch({ effects });
  return true;
}

// "#region" … "#endregion" blocks fold, whatever the language writes them after.
const REGION = /^\s*(?:\/\/|\/\*|#|--|;|<!--|%|')\s*#?region\b/i;
const END_REGION = /^\s*(?:\/\/|\/\*|#|--|;|<!--|%|')\s*#?end\s?region\b/i;
export const regionFolding = foldService.of((state, from) => {
  const line = state.doc.lineAt(from);
  if (!REGION.test(line.text)) return null;
  let depth = 1;
  for (let n = line.number + 1; n <= state.doc.lines; n++) {
    const next = state.doc.line(n);
    if (REGION.test(next.text)) depth++;
    else if (END_REGION.test(next.text) && --depth === 0) return { from: line.to, to: next.to };
  }
  return null;
});

// ---- registry ----

/** Applies one of the functions above to a view. Returns whether it changed anything. */
export function run(view, fn, ...args) {
  const spec = fn(view.state, ...args);
  if (!spec) return false;
  view.dispatch(spec);
  return true;
}

