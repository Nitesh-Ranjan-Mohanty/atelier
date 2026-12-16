// Live tests in the window: marks in each editor's margin, messages and values beside the lines,
// the list in the sidebar and the count in the status bar.
import { Decoration, EditorView, gutter, GutterMarker, WidgetType } from '@codemirror/view';
import { RangeSet, StateEffect, StateField } from '@codemirror/state';
import { codicon } from './icons.mjs';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);
const first = (text) => text.split('\n').find((l) => l.trim()) ?? text;

const MEANING = {
  pass: 'Run by passing tests', fail: 'Run by a failing test file', partial: 'Only partly run', uncovered: 'Not run by any test',
  'test-pass': 'Test passed', 'test-fail': 'Test failed', 'test-skip': 'Test skipped', error: 'Failed here',
};

class Mark extends GutterMarker {
  constructor(kind) { super(); this.kind = kind; }
  eq(other) { return other.kind === this.kind; }
  toDOM() { return el('span', { className: `lt-mark lt-${this.kind}`, title: MEANING[this.kind] }); }
}
const MARKS = Object.fromEntries(Object.keys(MEANING).map((k) => [k, new Mark(k)]));

class Note extends WidgetType {
  constructor(kind, text, full) { super(); Object.assign(this, { kind, text, full }); }
  eq(other) { return other.kind === this.kind && other.text === this.text && other.full === this.full; }
  toDOM() { return el('span', { className: `lt-note lt-note-${this.kind}`, textContent: this.text, title: this.full }); }
}

const show = StateEffect.define();
const none = { marks: RangeSet.empty, notes: Decoration.none };
// Held in the editor's state, so marks move with the text until the next results arrive.
const field = StateField.define({
  create: () => none,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(show)) return effect.value;
    return tr.docChanged ? { marks: value.marks.map(tr.changes), notes: value.notes.map(tr.changes) } : value;
  },
  provide: (f) => EditorView.decorations.from(f, (value) => value.notes),
});

function build(doc, file) {
  if (!file) return none;
  const marks = new Map(Object.entries(file.lines).map(([n, kind]) => [Number(n), kind]));
  for (const [n, status] of Object.entries(file.tests)) marks.set(Number(n), `test-${status}`);
  for (const n of Object.keys(file.errors)) marks.set(Number(n), 'error');
  const notes = new Map();
  for (const [n, texts] of Object.entries(file.values)) notes.set(Number(n), new Note('value', first(texts.join(', ')), texts.join('\n')));
  for (const [n, texts] of Object.entries(file.errors)) notes.set(Number(n), new Note('error', first(texts[0]).slice(0, 200), texts.join('\n\n')));
  const inside = (map) => [...map].filter(([n]) => n >= 1 && n <= doc.lines).sort((a, b) => a[0] - b[0]);
  return {
    marks: RangeSet.of(inside(marks).map(([n, kind]) => MARKS[kind].range(doc.line(n).from))),
    notes: Decoration.set(inside(notes).map(([n, widget]) => Decoration.widget({ widget, side: 1 }).range(doc.line(n).to))),
  };
}

export function createLiveTests({ api, cards, root, trusted, settings, onPick, onCoverage, report }) {
  let state = { on: false };
  let failuresOnly = false;
  const sent = new Map(); // path -> timer, for files whose unsaved text the engine may hold
  const editors = () => [...cards.values()].filter((c) => c.editor);

  const paint = (card) => {
    if (card.editor.state.field(field, false) === undefined) return;
    card.editor.dispatch({ effects: show.of(build(card.editor.state.doc, state.files?.[card.id])) });
  };

  function send(card) {
    clearTimeout(sent.get(card.id));
    const { id } = card;
    sent.set(id, setTimeout(() => {
      if (!state.on) return;
      // Saved text and disk text are the same to the engine.
      const text = card.dirty && settings()['tests.runOnType'] ? card.text() : null;
      if (card.dirty && !settings()['tests.runOnType']) return;
      api.testsUpdate(root(), id, text).catch((err) => report(err.message));
    }, 300));
  }

  function attach(card) {
    card.editor.dispatch({
      effects: StateEffect.appendConfig.of([
        field,
        gutter({ class: 'lt-gutter', markers: (view) => view.state.field(field).marks }),
        EditorView.updateListener.of((u) => { if (u.docChanged && state.on) send(card); }),
      ]),
    });
    // The card's text and dirty flag are set up after this call.
    queueMicrotask(() => state.on && card.editor && paint(card));
  }

  // A closed or renamed card no longer speaks for its file.
  setInterval(() => {
    if (!state.on) return;
    const open = new Set(editors().map((c) => c.id));
    for (const [path, timer] of sent) {
      if (open.has(path)) continue;
      clearTimeout(timer);
      sent.delete(path);
      api.testsUpdate(root(), path, null).catch(() => {});
    }
  }, 1000);

  function row(className, icon, text, title, pick) {
    const button = el('button', { className, title });
    button.append(codicon(icon), el('span', { textContent: text }));
    button.addEventListener('click', pick);
    const item = el('li');
    item.append(button);
    return item;
  }

  function unitItems(unit) {
    const failed = unit.tests.filter((t) => t.status === 'fail');
    const bad = failed.length || unit.error;
    if (failuresOnly && !bad) return [];
    const [icon, kind] = unit.running ? ['sync', 'running'] : bad ? ['error', 'fail'] : unit.ran ? ['pass', 'pass'] : ['circle-large-outline', 'queued'];
    const head = row(`lt-file ${kind}`, icon, unit.label, `${unit.runner}${unit.ms ? `, ${Math.round(unit.ms)} ms` : ''}${unit.noCoverage ? ', no coverage installed' : ''}`, () => onPick(unit.file, 1));
    const items = [head];
    if (unit.error) {
      const at = unit.at ?? { file: unit.file, line: 1 };
      items.push(row('lt-test fail lt-message', 'warning', first(unit.error), unit.error, () => onPick(at.file, at.line)));
    }
    for (const t of unit.tests) {
      if (failuresOnly && t.status !== 'fail') continue;
      const at = t.at ?? t;
      items.push(row(`lt-test ${t.status}`, { pass: 'pass', fail: 'error', skip: 'circle-slash' }[t.status], t.name,
        t.message ?? `${Math.round(t.ms)} ms`, () => onPick(t.file, t.line)));
      if (t.message) items.push(row('lt-test fail lt-message', 'arrow-small-right', first(t.message), t.message, () => onPick(at.file, at.line)));
    }
    return items;
  }

  function draw() {
    const on = state.on;
    const s = state.summary;
    const start = $('tests-start');
    start.lastElementChild.textContent = on ? 'Stop' : 'Start';
    start.firstElementChild.className = `codicon codicon-${on ? 'debug-stop' : 'play'}`;
    for (const id of ['tests-all', 'tests-pause', 'tests-failed']) $(id).hidden = !on;
    $('tests-pause').setAttribute('aria-pressed', !!state.paused);
    const counts = on ? `${s.pass} passed, ${s.fail} failed${s.skip ? `, ${s.skip} skipped` : ''}${s.errors ? `, ${s.errors} could not run` : ''}` : '';
    const notes = !on ? ['Runs this project’s tests as you type. They execute the project’s code.'] : [
      state.message || (!state.units.length ? 'No node:test, Vitest, Jest or Go tests found here' : counts),
      state.total?.lines ? `Coverage ${Math.floor((state.total.hit / state.total.lines) * 100)}% of lines` : '',
      state.paused ? 'Paused' : state.busy ? 'Running…' : '',
      ...state.waiting.map((w) => `${w.file}:${w.line} does not parse yet: ${w.message}`),
      ...state.unsupported,
    ];
    $('tests-summary').textContent = notes.filter(Boolean).join('\n');
    const list = $('tests-list');
    const scroll = list.scrollTop;
    list.replaceChildren(...(on ? state.units.flatMap(unitItems) : []));
    list.scrollTop = scroll;

    const failing = on ? s.fail + s.errors : 0;
    const badge = $('tests-badge');
    badge.hidden = !failing;
    badge.textContent = failing;
    const bar = $('tests-status');
    bar.hidden = !on;
    bar.className = failing ? 'fail' : 'pass';
    if (on) bar.replaceChildren(codicon(state.busy ? 'sync' : failing ? 'error' : 'pass'), ` ${s.pass} passed${failing ? `, ${failing} failed` : ''}`);
    for (const card of editors()) paint(card);
    onCoverage(state.files ?? {});
  }

  api.onTests((next) => {
    state = next;
    if (!next.on) sent.clear();
    draw();
  });

  async function toggle() {
    if (state.on) return api.testsStop();
    if (!trusted()) return report('Trust this folder to use this');
    state = { on: true, message: 'Preparing…', summary: { pass: 0, fail: 0, skip: 0, errors: 0 }, units: [], files: {}, waiting: [], unsupported: [], busy: 1 };
    draw();
    try {
      await api.testsStart();
      // Edits made before starting count too.
      for (const card of editors()) if (card.dirty) send(card);
    } catch (err) {
      state = { on: false };
      draw();
      report(err.message.replace(/^.*?Error: /, ''));
    }
  }

  $('tests-start').addEventListener('click', toggle);
  $('tests-all').addEventListener('click', () => api.testsRunAll());
  $('tests-pause').addEventListener('click', () => api.testsPause(!state.paused));
  $('tests-failed').addEventListener('click', () => {
    failuresOnly = !failuresOnly;
    $('tests-failed').setAttribute('aria-pressed', failuresOnly);
    draw();
  });
  $('tests-status').addEventListener('click', () => $('show-tests').click());
  draw();

  return {
    attach,
    toggle,
    runAll: () => (state.on ? api.testsRunAll() : toggle()),
    reset: () => { state = { on: false }; sent.clear(); draw(); },
  };
}
