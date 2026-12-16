// Inline blame: who last changed the line the cursor is on.
import { Decoration, GutterMarker, ViewPlugin, WidgetType, gutter } from '@codemirror/view';
import { StateEffect, StateField } from '@codemirror/state';
import { ago } from './gitui.mjs';

const loaded = StateEffect.define();

class Note extends WidgetType {
  constructor(text, title, open) {
    super();
    Object.assign(this, { text, title, open });
  }
  eq(other) { return other.text === this.text; }
  toDOM() {
    const span = Object.assign(document.createElement('span'), { className: 'cm-blame', textContent: this.text, title: this.title });
    if (this.open) span.addEventListener('mousedown', (e) => { e.preventDefault(); this.open(); });
    return span;
  }
}

// load(text) resolves { commits, lines }; onOpen(hash) shows that commit's change.
export function blameExtension({ load, onOpen }) {
  return ViewPlugin.fromClass(class {
    constructor(view) {
      this.view = view;
      this.data = null;
      this.decorations = Decoration.none;
      this.version = 0;
      this.schedule(50);
    }
    schedule(delay) {
      clearTimeout(this.timer);
      const version = ++this.version;
      this.timer = setTimeout(async () => {
        const data = await load(this.view.state.sliceDoc()).catch(() => null);
        if (version !== this.version) return;
        this.data = data;
        this.view.dispatch({ effects: loaded.of(null) });
      }, delay);
    }
    update(u) {
      if (u.docChanged) {
        this.data = null;
        this.schedule(700);
      }
      if (u.docChanged || u.selectionSet || u.transactions.some((t) => t.effects.some((e) => e.is(loaded)))) this.decorations = this.note(u.state);
    }
    note(state) {
      const line = state.doc.lineAt(state.selection.main.head);
      const id = this.data?.lines[line.number - 1];
      if (!id) return Decoration.none;
      const commit = this.data.commits[id];
      const mine = !/[1-9a-f]/.test(id);
      const text = mine ? 'You • Not committed yet' : `${commit.author}, ${ago(commit.time)} • ${commit.subject}`;
      const title = mine ? '' : `${id.slice(0, 7)}\n${commit.subject}\nClick to see the change`;
      return Decoration.set([Decoration.widget({ widget: new Note(text, title, mine ? null : () => onOpen(id)), side: 1 }).range(line.to)]);
    }
    destroy() {
      clearTimeout(this.timer);
      this.version++;
    }
  }, { decorations: (p) => p.decorations });
}

// Blame for every line, beside the code, with a bar that is brighter the newer the line is.
const setAll = StateEffect.define();
const all = StateField.define({
  create: () => null,
  update: (value, tr) => {
    for (const e of tr.effects) if (e.is(setAll)) return e.value;
    return tr.docChanged ? null : value; // line numbers moved; it is read again shortly
  },
});

class LineNote extends GutterMarker {
  constructor(id, commit, heat, first) {
    super();
    Object.assign(this, { id, commit, heat, first });
  }
  eq(other) { return other.id === this.id && other.first === this.first && other.heat === this.heat; }
  toDOM() {
    const node = document.createElement('div');
    node.className = 'blame-line';
    node.style.borderLeftColor = `color-mix(in oklab, #f9826c ${this.heat}%, #30363d)`;
    if (this.first) {
      const mine = !/[1-9a-f]/.test(this.id);
      const who = document.createElement('span');
      who.textContent = mine ? 'Not committed' : this.commit.author;
      const when = document.createElement('small');
      when.textContent = mine ? '' : ago(this.commit.time);
      node.append(who, when);
      node.title = mine ? '' : `${this.id.slice(0, 7)} ${this.commit.subject}`;
    }
    return node;
  }
}

export function annotateExtension({ load, onOpen }) {
  const reader = ViewPlugin.fromClass(class {
    constructor(view) { this.view = view; this.turn = 0; this.schedule(0); }
    schedule(delay) {
      clearTimeout(this.timer);
      const turn = ++this.turn;
      this.timer = setTimeout(async () => {
        const data = await load(this.view.state.sliceDoc()).catch(() => null);
        if (turn !== this.turn || !data) return;
        const times = [...new Set(data.lines)].map((id) => data.commits[id]?.time).filter(Boolean);
        const [min, max] = [Math.min(...times), Math.max(...times)];
        this.view.dispatch({ effects: setAll.of({ ...data, heat: (t) => Math.round(max === min ? 100 : ((t - min) / (max - min)) * 100) }) });
      }, delay);
    }
    update(u) { if (u.docChanged) this.schedule(700); }
    destroy() { clearTimeout(this.timer); this.turn++; }
  });
  const lineId = (state, pos) => state.field(all)?.lines[state.doc.lineAt(pos).number - 1];
  return [all, reader, gutter({
    class: 'cm-blameGutter',
    lineMarker: (view, line) => {
      const data = view.state.field(all);
      const n = view.state.doc.lineAt(line.from).number;
      const id = data?.lines[n - 1];
      return id ? new LineNote(id, data.commits[id], data.heat(data.commits[id].time), data.lines[n - 2] !== id) : null;
    },
    lineMarkerChange: (u) => u.startState.field(all, false) !== u.state.field(all),
    domEventHandlers: { mousedown: (view, line) => {
      const id = lineId(view.state, line.from);
      if (id && /[1-9a-f]/.test(id)) onOpen(id);
      return true;
    } },
  })];
}
