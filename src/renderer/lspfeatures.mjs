// What a language server's answers look like inside an editor, beyond errors and completion: other uses of the
// name under the cursor, folding from the server, names coloured by what they are, notes above functions, and the
// peek that shows a definition or the references to a name without leaving the line. The page-free parts are
// functions of their input, so they can be tested.
import { Decoration, EditorView, WidgetType } from '@codemirror/view';
import { StateEffect, StateField } from '@codemirror/state';
import { foldService } from '@codemirror/language';

const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);

// A position as the protocol writes it, in an offset of the document.
const at = (doc, { line, character }) => (line >= doc.lines ? doc.length : Math.min(doc.line(Math.max(line, 0) + 1).from + Math.max(character, 0), doc.line(Math.max(line, 0) + 1).to));

// ---- other uses of the name under the cursor ----

const setOccurrences = StateEffect.define();
const occurrenceField = StateField.define({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes);
    for (const e of tr.effects) if (e.is(setOccurrences)) value = e.value;
    return value;
  },
  provide: (f) => EditorView.decorations.from(f),
});
const read = Decoration.mark({ class: 'cm-occurrence' });
const write = Decoration.mark({ class: 'cm-occurrence cm-occurrence-write' });

/** The marks for a server's list of places: [{ range, write }]. */
export function occurrenceMarks(doc, highlights) {
  const marks = highlights.map((h) => ({ from: at(doc, h.range.start), to: at(doc, h.range.end), write: h.write })).filter((m) => m.to > m.from);
  return Decoration.set(marks.map((m) => (m.write ? write : read).range(m.from, m.to)), true);
}
export const occurrences = [occurrenceField];
export const showOccurrences = (view, highlights) => view.dispatch({ effects: setOccurrences.of(occurrenceMarks(view.state.doc, highlights)) });

// ---- folding from the server ----

const setFolds = StateEffect.define();
const foldField = StateField.define({
  create: () => [],
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setFolds)) return e.value;
    return value;
  },
});

/**
 * The part of the text to fold for a line, from the server's ranges ([{ start, end }], lines from 0): from the end of
 * the first line to the end of the last, or null when no range starts on this line.
 */
export function foldRangeFor(ranges, doc, lineNumber) {
  const r = ranges.find((x) => x.start === lineNumber - 1 && x.end > x.start);
  if (!r) return null;
  const first = doc.line(lineNumber);
  const last = doc.line(Math.min(r.end + 1, doc.lines));
  return last.to > first.to ? { from: first.to, to: last.to } : null;
}

export const serverFolding = [foldField, foldService.of((state, from) => {
  const ranges = state.field(foldField, false);
  return ranges?.length ? foldRangeFor(ranges, state.doc, state.doc.lineAt(from).number) : null;
})];
export const showFolds = (view, ranges) => view.dispatch({ effects: setFolds.of(ranges) });

// ---- names coloured by what they are ----

const setSemantic = StateEffect.define();
const semanticField = StateField.define({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes);
    for (const e of tr.effects) if (e.is(setSemantic)) value = e.value;
    return value;
  },
  provide: (f) => EditorView.decorations.from(f),
});
const decoCache = new Map();
const semanticMark = (cls) => { if (!decoCache.has(cls)) decoCache.set(cls, Decoration.mark({ class: cls })); return decoCache.get(cls); };

/** Marks for coloured names: tokens are [line, start, length, type, modifiers], with the server's own names for each. */
export function semanticMarks(doc, { tokens, types, modifiers }) {
  const out = [];
  for (const [line, start, length, type, mods] of tokens) {
    if (line >= doc.lines) break;
    const l = doc.line(line + 1);
    const from = l.from + start;
    const to = Math.min(from + length, l.to);
    if (to <= from || !types[type]) continue;
    const classes = [`cm-sem-${types[type]}`];
    modifiers.forEach((name, i) => { if (mods & (1 << i)) classes.push(`cm-sem-m-${name}`); });
    out.push(semanticMark(classes.join(' ')).range(from, to));
  }
  return Decoration.set(out, true);
}
export const semantic = [semanticField];
export const showSemantic = (view, found) => view.dispatch({ effects: setSemantic.of(semanticMarks(view.state.doc, found)) });

// ---- notes above functions ----

const setLenses = StateEffect.define();
class Lens extends WidgetType {
  constructor(items, run) { super(); this.items = items; this.run = run; }

  eq(other) { return other.items.map((i) => i.title).join('|') === this.items.map((i) => i.title).join('|'); }

  toDOM() {
    const box = el('div', { className: 'cm-lens' });
    this.items.forEach((item, i) => {
      if (i) box.append(' | ');
      const a = el('a', { textContent: item.title, href: '#', title: item.kind === 'other' ? item.title : `Show ${item.title}` });
      a.addEventListener('mousedown', (e) => { e.preventDefault(); this.run(item); });
      box.append(a);
    });
    return box;
  }

  ignoreEvent() { return true; }
}

/** Lenses grouped by the line they sit above (from 0), in order: [{ line, items }]. */
export function lensGroups(lenses) {
  const by = new Map();
  for (const l of lenses) by.set(l.range.start.line, [...(by.get(l.range.start.line) ?? []), l]);
  return [...by].sort(([a], [b]) => a - b).map(([line, items]) => ({ line, items }));
}

const lensField = StateField.define({
  create: () => ({ decorations: Decoration.none }),
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setLenses)) return e.value;
    return tr.docChanged ? { ...value, decorations: value.decorations.map(tr.changes) } : value;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decorations),
});
export const lenses = [lensField];
export function showLenses(view, list, run) {
  const { doc } = view.state;
  const groups = lensGroups(list).filter((g) => g.line < doc.lines);
  const decorations = Decoration.set(groups.map((g) => Decoration.widget({ widget: new Lens(g.items, run), block: true, side: -1 }).range(doc.line(g.line + 1).from)), true);
  view.dispatch({ effects: setLenses.of({ decorations }) });
}

// ---- peek: a definition or some references, shown under the line ----

const setPeek = StateEffect.define();

/** A few lines of text around a line (from 1), as [{ number, text, here }]. */
export function previewLines(text, line, context = 4) {
  const lines = text.split(/\r?\n/);
  const from = Math.max(1, line - context);
  const to = Math.min(lines.length, line + context);
  const out = [];
  for (let n = from; n <= to; n++) out.push({ number: n, text: lines[n - 1], here: n === line });
  return out;
}

class PeekWidget extends WidgetType {
  constructor(peek) { super(); this.peek = peek; }

  eq(other) { return other.peek === this.peek; }

  toDOM(view) {
    const { title, entries, onOpen } = this.peek;
    let index = 0;
    const box = el('div', { className: 'cm-peek' });
    const head = el('div', { className: 'cm-peek-head' });
    head.append(el('span', { className: 'cm-peek-title', textContent: title }));
    const open = el('button', { type: 'button', textContent: 'Open', title: 'Go there (Enter)' });
    const close = el('button', { type: 'button', textContent: 'Close', title: 'Close (Escape)' });
    open.addEventListener('mousedown', (e) => { e.preventDefault(); onOpen(entries[index]); });
    close.addEventListener('mousedown', (e) => { e.preventDefault(); view.dispatch({ effects: setPeek.of(null) }); view.focus(); });
    head.append(open, close);
    const body = el('div', { className: 'cm-peek-body' });
    const list = el('ul', { className: 'cm-peek-list' });
    const preview = el('pre', { className: 'cm-peek-preview' });
    const show = (i) => {
      index = i;
      [...list.children].forEach((li, n) => li.classList.toggle('selected', n === i));
      const entry = entries[i];
      this.peek.current = entry;
      preview.replaceChildren(...entry.lines.map((l) => {
        const row = el('div', { className: l.here ? 'here' : '' });
        row.append(el('span', { className: 'n', textContent: String(l.number) }), l.text);
        return row;
      }));
    };
    entries.forEach((entry, i) => {
      const li = el('li', { textContent: `${entry.path}:${entry.line}` });
      li.addEventListener('mousedown', (e) => { e.preventDefault(); show(i); });
      li.addEventListener('dblclick', () => onOpen(entry));
      list.append(li);
    });
    if (entries.length > 1) body.append(list);
    body.append(preview);
    box.append(head, body);
    show(0);
    return box;
  }

  ignoreEvent() { return true; }
}

const peekField = StateField.define({
  create: () => ({ peek: null, decorations: Decoration.none }),
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(setPeek)) {
        const peek = e.value;
        if (!peek) return { peek: null, decorations: Decoration.none };
        const line = tr.state.doc.line(Math.min(peek.line, tr.state.doc.lines));
        return { peek, decorations: Decoration.set([Decoration.widget({ widget: new PeekWidget(peek), block: true, side: 1 }).range(line.to)]) };
      }
    }
    // Typing closes it: it was about text that is changing.
    return tr.docChanged ? { peek: null, decorations: Decoration.none } : value;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decorations),
});
export const peek = [peekField];
/** Shows places under a line (from 1). entries: [{ path, line, lines }]; onOpen gets the chosen one. */
export const showPeek = (view, line, title, entries, onOpen) => view.dispatch({ effects: setPeek.of({ line, title, entries, onOpen }) });
export const closePeek = (view) => {
  if (!view.state.field(peekField, false)?.peek) return false;
  view.dispatch({ effects: setPeek.of(null) });
  return true;
};
/** The place the peek is on, for Enter to open. */
export const peekOf = (view) => view.state.field(peekField, false)?.peek ?? null;
