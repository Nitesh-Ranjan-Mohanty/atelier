// Live tests in the window: marks in each editor's margin, messages and values beside the lines,
// the list in the sidebar and the count in the status bar.
import { Decoration, EditorView, gutter, GutterMarker, WidgetType } from '@codemirror/view';
import { RangeSet, StateEffect, StateField } from '@codemirror/state';
import { codicon } from './icons.mjs';
import { confirmBox } from './ask.mjs';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);
const tierText = (tiers) => ['unit', 'integration'].map((t) => `${t} ${tiers?.[t]?.ran && tiers[t].lines ? `${Math.floor((tiers[t].hit / tiers[t].lines) * 100)}%` : 'not run'}`).join(', ');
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

// The lines under the buttons: counts, coverage, what is waiting.
export function summaryNotes(state) {
  const s = state.summary;
  if (!state.on) return ['Runs this project’s tests as you type. They execute the project’s code.'];
  const counts = `${s.pass} passed, ${s.fail} failed${s.skip ? `, ${s.skip} skipped` : ''}${s.errors ? `, ${s.errors} could not run` : ''}${s.quarantined ? `, ${s.quarantined} set aside` : ''}`;
  const stopped = state.units.filter((u) => u.stopped).length;
  return [
    state.message || (!state.units.length ? 'No node:test, Vitest, Jest, pytest or Go tests found here' : counts),
    state.total?.lines ? `Coverage ${Math.floor((state.total.hit / state.total.lines) * 100)}% of lines${state.integration ? ` (${tierText(state.tiers)})` : ''}` : '',
    state.integration ? (state.units.some((u) => !u.auto && u.ran) ? `${state.integration} integration test group${state.integration === 1 ? '' : 's'}${state.stale?.length ? `, ${state.stale.length} out of date` : ''}` : `${state.integration} integration test group${state.integration === 1 ? '' : 's'} found. They only run when you ask.`) : '',
    state.paused ? 'Paused' : state.busy ? 'Running…' : '',
    stopped ? `${stopped} test file${stopped === 1 ? ' was' : 's were'} stopped and show${stopped === 1 ? 's' : ''} earlier results` : '',
    ...state.waiting.map((w) => `${w.file}:${w.line} does not parse yet: ${w.message}`),
    ...state.unsupported,
  ].filter(Boolean);
}

export function createLiveTests({ api, cards, root, trusted, settings, onPick, onCoverage, onOpen, report }) {
  let state = { on: false };
  let failuresOnly = false;
  const listeners = new Set(); // windows showing the same results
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

  function draw() {
    const on = state.on;
    const s = state.summary;
    const failing = on ? s.fail + s.errors : 0;
    const bar = $('tests-status');
    bar.hidden = !on;
    bar.className = failing ? 'fail' : 'pass';
    if (on) bar.replaceChildren(codicon(state.busy ? 'sync' : failing ? 'error' : 'pass'), ` ${s.pass} passed${failing ? `, ${failing} failed` : ''}`);
    for (const card of editors()) paint(card);
    onCoverage(state.files ?? {});
    for (const fn of listeners) fn(state, { failuresOnly });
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


  const clean = (err) => err.message.replace(/^.*?Error: /, '');
  // Integration tests can start containers or use databases, so each run is a decision.
  const confirmHeavy = (groups) => {
    const needs = [...new Set(groups.flatMap((u) => u.needs ?? []))];
    return confirmBox(
      `Run ${groups.length} integration test group${groups.length === 1 ? '' : 's'}? They run this project’s code${needs.length ? ` and seem to ${needs.join(', ')}` : ''}, and may start containers, use a database or call services your environment points to. Kubernetes settings are hidden from them. They do not run again by themselves.`,
      { ok: 'Run integration tests' },
    );
  };
  async function runIntegration() {
    if (!state.on) return report('Start live tests first');
    const groups = state.units.filter((u) => !u.auto);
    if (!groups.length) return report('No integration tests found');
    if (state.integrationRunning) return report('Integration tests are already running');
    if (!(await confirmHeavy(groups))) return null;
    return api.testsRunIntegration().catch((err) => report(clean(err)));
  }

  // Chosen files, or the ones that failed. Integration files wait for a person to say yes.
  async function run(request) {
    if (!state.on) return report('Start live tests first');
    const wanted = request.failed ? state.units.filter((u) => u.counts?.fail || u.error) : state.units.filter((u) => request.ids.includes(u.id));
    if (!wanted.length) return request.failed ? report('Nothing failed') : null;
    const heavy = wanted.filter((u) => !u.auto);
    if (heavy.length && !(await confirmHeavy(heavy))) return null;
    return api.testsRun(request.failed ? { failed: true } : { ids: request.ids }).catch((err) => report(clean(err)));
  }
  $('tests-status').addEventListener('click', () => onOpen());
  draw();

  const setFailuresOnly = (on) => {
    failuresOnly = on;
    draw();
  };

  return {
    attach,
    toggle,
    // For the window: it hears about every change and drives the same controls.
    subscribe: (fn) => { listeners.add(fn); fn(state, { failuresOnly }); return () => listeners.delete(fn); },
    pause: () => api.testsPause(!state.paused),
    setFailuresOnly,
    pick: onPick,
    // For opening a folder: only when asked for, trusted and not already running.
    auto: () => settings()['tests.enabled'] && settings()['tests.autoStart'] && trusted() && !state.on && toggle(),
    runAll: () => (state.on ? api.testsRunAll() : toggle()),
    runIntegration,
    run,
    cancel: (ids) => api.testsCancel(ids).catch((err) => report(clean(err))),
    // The window asks for the tests a page at a time, and for one result in full.
    query: (params) => api.testsQuery(params),
    inspect: (key, source) => api.testsInspect(key, source),
    ci: (force) => api.testsCi(force),
    quarantine: (items) => api.testsQuarantine(items).catch((err) => { report(clean(err)); return 0; }),
    release: (keys) => api.testsRelease(keys).catch((err) => { report(clean(err)); return 0; }),
    exportJunit: () => api.testsJunit().then((file) => report(`Report saved to ${file}`), (err) => report(clean(err))),
    copy: (text) => api.copyText(text).then(() => report('Copied')),
    current: () => state,
    reset: () => { state = { on: false }; sent.clear(); draw(); },
  };
}
