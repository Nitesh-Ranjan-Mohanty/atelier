// Quick diff: what you changed, in the margin. A green bar is a line that is new, blue a line that
// changed, and a red mark is where lines were taken out. Click a bar to see what the lines were and
// to put them back. The text is compared with what git has staged, as VS Code does, so staging a change
// clears its bar.
import { Chunk } from '@codemirror/merge';
import { Decoration, EditorView, GutterMarker, ViewPlugin, WidgetType, gutter } from '@codemirror/view';
import { EditorSelection, StateEffect, StateField, Text } from '@codemirror/state';

const MAX_LINES = 40_000; // past this, comparing costs more than the margin is worth

/**
 * The changes from a base text to a current one, as lines of the current text.
 * @param {string} base
 * @param {string | Text} current
 * @returns {{ kind: 'added' | 'modified' | 'deleted', from: number, to: number, baseText: string }[]}
 *   from and to are line numbers (1-based) in the current text; a deletion has to = from - 1 and sits before `from`
 */
export function changesBetween(base, current) {
  const a = Text.of(base.split('\n'));
  const b = typeof current === 'string' ? Text.of(current.split('\n')) : current;
  if (a.lines > MAX_LINES || b.lines > MAX_LINES) return [];
  // Nothing to compare with: every line is new.
  if (base === '') return b.length ? [{ kind: 'added', from: 1, to: b.lines - (b.lines > 1 && b.line(b.lines).length === 0 ? 1 : 0), baseText: '' }] : [];
  return Chunk.build(a, b).map((c) => {
    const kind = c.fromA === c.toA ? 'added' : c.fromB === c.toB ? 'deleted' : 'modified';
    const from = b.lineAt(c.fromB).number;
    const to = kind === 'deleted' ? from - 1 : b.lineAt(Math.max(c.fromB, c.endB)).number;
    return { kind, from, to, baseText: base.slice(c.fromA, kind === 'added' ? c.fromA : Math.min(c.toA, base.length)).replace(/\n$/, '') };
  });
}

/** The changes a range of lines touches (a selection, or the line the cursor is on). A deletion belongs to the line it sits before. */
export const changesIn = (changes, fromLine, toLine) => changes.filter((c) => (c.kind === 'deleted' ? c.from >= fromLine && c.from <= toLine : c.to >= fromLine && c.from <= toLine));

/**
 * The changed lines of git's hunks (a file against what is staged) that fall in a range of lines of the file, in the form
 * the staging asks for: [[hunk, line], ...]. A removed line counts as being at the line that follows it.
 * @param {{ newStart: number, newLines: number, lines: { type: string }[] }[]} hunks
 */
export function linesToStage(hunks, fromLine, toLine) {
  const picked = [];
  hunks.forEach((hunk, h) => {
    let at = hunk.newLines === 0 ? hunk.newStart + 1 : hunk.newStart;
    hunk.lines.forEach((line, i) => {
      if (line.type !== ' ' && at >= fromLine && at <= toLine) picked.push([h, i]);
      if (line.type !== '-') at++;
    });
  });
  return picked;
}

/** The next change after a line (or before it, when going back), wrapping round. */
export function nextChange(changes, line, direction = 1) {
  if (!changes.length) return null;
  if (direction > 0) return changes.find((c) => c.from > line) ?? changes[0];
  return [...changes].reverse().find((c) => c.from < line) ?? changes.at(-1);
}

/** What putting a change back means: the range of the current text to replace, and with what. */
export function revertOf(state, change) {
  const { doc } = state;
  if (change.kind === 'deleted') {
    const at = change.from > doc.lines ? doc.length : doc.line(change.from).from;
    return { from: at, to: at, insert: change.baseText + (change.from > doc.lines ? '' : '\n') };
  }
  const from = doc.line(change.from).from;
  const to = doc.line(change.to).to;
  if (change.kind === 'added') {
    // The new lines go, and the line break that came with them.
    const end = to < doc.length ? to + 1 : to;
    const start = to < doc.length ? from : Math.max(0, from - 1);
    return { from: start, to: end, insert: '' };
  }
  return { from, to, insert: change.baseText };
}

const setBase = StateEffect.define();
const setChanges = StateEffect.define();
const togglePeek = StateEffect.define();

class Bar extends GutterMarker {
  constructor(kind) { super(); this.kind = kind; }

  eq(other) { return other.kind === this.kind; }

  toDOM() { const s = document.createElement('div'); s.className = `cm-quickdiff-${this.kind}`; return s; }
}
const bars = { added: new Bar('added'), modified: new Bar('modified'), deleted: new Bar('deleted') };

class Peek extends WidgetType {
  constructor(change, revert) { super(); this.change = change; this.revert = revert; }

  eq(other) { return other.change === this.change; }

  toDOM(view) {
    const box = document.createElement('div');
    box.className = 'cm-quickdiff-peek';
    const head = document.createElement('div');
    head.className = 'cm-quickdiff-head';
    head.append(Object.assign(document.createElement('span'), { textContent: this.change.kind === 'added' ? 'Added lines' : this.change.kind === 'deleted' ? 'Removed lines' : 'Changed lines' }));
    const undo = Object.assign(document.createElement('button'), { textContent: 'Revert', title: 'Put the original text back' });
    undo.addEventListener('mousedown', (e) => { e.preventDefault(); this.revert(view, this.change); });
    const close = Object.assign(document.createElement('button'), { textContent: 'Close', title: 'Close' });
    close.addEventListener('mousedown', (e) => { e.preventDefault(); view.dispatch({ effects: togglePeek.of(null) }); });
    head.append(undo, close);
    box.append(head);
    if (this.change.kind !== 'added') {
      const old = document.createElement('pre');
      old.className = 'cm-quickdiff-old';
      old.textContent = this.change.baseText;
      box.append(old);
    }
    return box;
  }

  ignoreEvent() { return true; }
}

/**
 * The extension for one editor.
 * @param {{ load: () => Promise<{ tracked: boolean, text: string } | null> }} options load gives the staged text of the file
 * @returns {{ extension: import('@codemirror/state').Extension, refresh: (view: EditorView) => void, changes: (view: EditorView) => ReturnType<typeof changesBetween> }}
 */
export function quickDiff({ load }) {
  const field = StateField.define({
    create: () => ({ base: null, changes: [], peek: null }),
    update(value, tr) {
      let next = value;
      for (const e of tr.effects) {
        if (e.is(setBase)) next = { ...next, base: e.value, changes: e.value === null ? [] : changesBetween(e.value, tr.newDoc), peek: null };
        else if (e.is(setChanges)) next = { ...next, changes: e.value };
        else if (e.is(togglePeek)) next = { ...next, peek: e.value };
      }
      // Keep the bars in step with typing at once when that is cheap; a big file waits for the watcher.
      if (tr.docChanged && next.base !== null && !tr.effects.some((e) => e.is(setBase) || e.is(setChanges))) {
        next = tr.newDoc.lines <= 3000 ? { ...next, changes: changesBetween(next.base, tr.newDoc), peek: null } : { ...next, peek: null };
      }
      return next;
    },
    provide: (f) => EditorView.decorations.compute([f], (state) => {
      const { peek, changes } = state.field(f);
      if (!peek || !changes.includes(peek)) return Decoration.none;
      const line = peek.kind === 'deleted' ? Math.min(Math.max(peek.from - 1, 1), state.doc.lines) : peek.to;
      const widget = Decoration.widget({
        widget: new Peek(peek, (view, change) => {
          const spec = revertOf(view.state, change);
          view.dispatch({ changes: spec, selection: EditorSelection.cursor(spec.from), effects: togglePeek.of(null), scrollIntoView: true });
        }),
        block: true,
        side: 1,
      });
      return Decoration.set([widget.range(state.doc.line(Math.min(line, state.doc.lines)).to)]);
    }),
  });

  const margin = gutter({
    class: 'cm-quickdiff',
    lineMarker(view, line) {
      const n = view.state.doc.lineAt(line.from).number;
      for (const c of view.state.field(field).changes) {
        if (c.kind === 'deleted') { if (c.from === n) return bars.deleted; } else if (n >= c.from && n <= c.to) return bars[c.kind];
      }
      return null;
    },
    lineMarkerChange: (u) => u.startState.field(field) !== u.state.field(field) || u.docChanged,
    domEventHandlers: {
      mousedown(view, line) {
        const n = view.state.doc.lineAt(line.from).number;
        const found = view.state.field(field).changes.find((c) => (c.kind === 'deleted' ? c.from === n : n >= c.from && n <= c.to));
        if (!found) return false;
        view.dispatch({ effects: togglePeek.of(view.state.field(field).peek === found ? null : found) });
        return true;
      },
    },
  });

  // The staged text is read when the editor opens, and again when asked (after git changed something).
  const watcher = ViewPlugin.fromClass(class {
    constructor(view) { this.view = view; this.turn = 0; this.timer = null; this.load(); }

    async load() {
      const turn = ++this.turn;
      const found = await load().catch(() => null);
      if (turn !== this.turn || !this.view.dom.isConnected) return;
      // A file git does not know yet is all new; one it cannot read has nothing to compare with.
      this.view.dispatch({ effects: setBase.of(found ? (found.tracked ? found.text : '') : null) });
    }

    update(u) {
      if (!u.docChanged) return;
      const { base } = u.state.field(field);
      if (base === null || u.state.doc.lines <= 3000) return;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.view.dispatch({ effects: setChanges.of(changesBetween(base, this.view.state.doc)) }), 400);
    }

    destroy() { clearTimeout(this.timer); this.turn++; }
  });

  return {
    extension: [field, margin, watcher],
    refresh: (view) => view.plugin(watcher)?.load(),
    changes: (view) => view.state.field(field, false)?.changes ?? [],
  };
}

/** Moves the cursor to the next (or previous) change. Returns false when there are none. */
export function goToChange(view, changes, direction = 1) {
  const line = view.state.doc.lineAt(view.state.selection.main.head).number;
  const next = nextChange(changes, line, direction);
  if (!next) return false;
  const at = view.state.doc.line(Math.min(Math.max(next.from, 1), view.state.doc.lines)).from;
  view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: 'center' }) });
  return true;
}
