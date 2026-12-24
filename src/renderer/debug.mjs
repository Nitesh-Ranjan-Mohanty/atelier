// Debugging Node programs: breakpoints in the gutter of every editor (plain, with a condition, a hit count or a
// message to log, or switched off), the line the program has stopped on, values shown when pointing at code, and a
// Debug window with the call stack, variables, watches, the breakpoints and a console.
import { EditorView, Decoration, gutter, GutterMarker, hoverTooltip } from '@codemirror/view';
import { RangeSet, StateEffect, StateField } from '@codemirror/state';
import { codicon } from './icons.mjs';
import { button, el } from './gitui.mjs';
import { HITS, clean, kindOf, describe, fromStored, listOf, change, setAllDisabled, expressionAt } from './debugspec.mjs';

export const debuggable = (path) => /\.(?:m?js|cjs|m?ts|cts|py|go)$/.test(path);

// ---- in the editor ----
class Dot extends GutterMarker {
  constructor(spec = {}) {
    super();
    this.spec = spec;
  }

  eq(other) {
    return JSON.stringify(other.spec) === JSON.stringify(this.spec);
  }

  toDOM() {
    const kind = kindOf(this.spec);
    return el('div', { className: `cm-bp${kind ? ` cm-bp-${kind}` : ''}`, title: describe(this.spec) });
  }
}
const plain = new Dot();
const toggleAt = StateEffect.define(); // the start of a line
const setAt = StateEffect.define(); // { from, spec } to put in (or null to take away)
const replaceAll = StateEffect.define(); // specs, with line numbers
const showLine = StateEffect.define(); // a line number, or null

const dotFor = (spec) => (Object.keys(spec).length <= 1 ? plain : new Dot(Object.fromEntries(Object.entries(spec).filter(([k]) => k !== 'line'))));

const breakpoints = StateField.define({
  create: () => RangeSet.empty,
  update(set, tr) {
    let next = set.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(replaceAll)) {
        const specs = e.value.filter((s) => s.line >= 1 && s.line <= tr.state.doc.lines).sort((a, b) => a.line - b.line);
        const seen = new Set();
        next = RangeSet.of(specs.filter((s) => !seen.has(s.line) && seen.add(s.line)).map((s) => dotFor(s).range(tr.state.doc.line(s.line).from)));
      } else if (e.is(toggleAt)) {
        let has = false;
        next.between(e.value, e.value, () => { has = true; });
        next = has ? next.update({ filter: (from) => from !== e.value }) : next.update({ add: [plain.range(e.value)] });
      } else if (e.is(setAt)) {
        next = next.update({ filter: (from) => from !== e.value.from });
        if (e.value.spec) next = next.update({ add: [dotFor(e.value.spec).range(e.value.from)] });
      }
    }
    return next;
  },
});

const current = StateField.define({
  create: () => Decoration.none,
  update(deco, tr) {
    let next = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(showLine)) continue;
      next = e.value === null ? Decoration.none
        : Decoration.set([Decoration.line({ class: 'cm-debug-line' }).range(tr.state.doc.line(Math.min(e.value, tr.state.doc.lines)).from)]);
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** The breakpoints of an editor, with their lines. */
const specsOf = (state) => {
  const out = [];
  state.field(breakpoints).between(0, state.doc.length, (from, _to, dot) => { out.push(clean({ ...dot.spec, line: state.doc.lineAt(from).number })); });
  const seen = new Set();
  return out.filter((s) => !seen.has(s.line) && seen.add(s.line));
};

const SCOPES = { local: 'Local', closure: 'Closure', block: 'Block', catch: 'Catch', script: 'Script', module: 'Module', with: 'With' };
const MODES = { none: 'Never', uncaught: 'Uncaught', all: 'All' };
const message = (err) => err.message.replace(/^.*?Error: /, '');

/**
 * The state of debugging, shared by the editors, the keys and the Debug window.
 * @param {{ api: any, cards: Map<string, any>, root: () => string, openMatch: Function, openTool: Function,
 *   currentFile: () => string | undefined, saved: (path: string) => Promise<void>, report: (text: string) => void,
 *   prompt: (title: string, items?: any[] | null, initial?: string) => Promise<any> }} deps
 */
export function createDebug({ api, cards, root, openMatch, openTool, currentFile, saved, report, prompt }) {
  const listeners = new Set();
  const marks = new Map(); // path -> breakpoints ({ line, condition?, log?, hits?, disabled? })
  const state = { status: 'idle', reason: '', message: '', file: '', attached: false, noDebug: false, frames: [], selected: 0, output: [], exceptions: 'uncaught', watches: [], configuration: '', configs: [], problems: [] };
  let shown = null; // the file whose editor shows the current line

  const key = (what) => `${what}:${root()}`;
  const keep = (what, value) => { try { localStorage.setItem(key(what), JSON.stringify(value)); } catch { /* storage may be full */ } };
  const recall = (what, fallback) => { try { return JSON.parse(localStorage.getItem(key(what))) ?? fallback; } catch { return fallback; } };
  const save = () => keep('breakpoints', [...marks]);
  const notify = () => { for (const fn of [...listeners]) fn(state); };

  function load() {
    marks.clear();
    for (const [path, specs] of fromStored(recall('breakpoints', []))) marks.set(path, specs);
    const mode = recall('debug-exceptions', 'uncaught');
    state.exceptions = MODES[mode] ? mode : 'uncaught';
    const watches = recall('debug-watches', []);
    state.watches = Array.isArray(watches) ? watches.filter((w) => typeof w === 'string').slice(0, 50) : [];
    const configuration = recall('debug-config', '');
    state.configuration = typeof configuration === 'string' ? configuration : '';
  }

  const editorOf = (path) => cards.get(path)?.editor ?? null;
  function highlight(path, line) {
    if (shown && shown !== path) editorOf(shown)?.dispatch({ effects: showLine.of(null) });
    shown = line === null ? null : path;
    editorOf(path)?.dispatch({ effects: showLine.of(line) });
  }
  const clearHighlight = () => { if (shown) highlight(shown, null); };

  async function selectFrame(index) {
    state.selected = index;
    const frame = state.frames[index];
    if (frame?.path) {
      await openMatch(frame.path, { line: frame.line, col: frame.col, length: 0 });
      highlight(frame.path, frame.line);
    } else clearHighlight();
    notify();
  }

  const say = (stream, text) => {
    state.output.push({ stream, text });
    if (state.output.length > 3000) state.output.splice(0, state.output.length - 3000);
  };

  api.onDebug(async (type, payload) => {
    if (type === 'started') {
      Object.assign(state, { status: 'running', reason: '', message: '', file: payload.file, attached: !!payload.attached, frames: [], selected: 0, output: [] });
      say('debug', payload.attached ? `Attached to the program on ${payload.file}\n` : `${state.noDebug ? 'Running' : 'Debugging'} ${payload.file}\n`);
    } else if (type === 'paused') {
      Object.assign(state, { status: 'paused', reason: payload.reason, message: payload.message, frames: payload.frames, selected: 0 });
      if (payload.reason === 'exception') say('err', `Stopped on an exception: ${payload.message}\n`);
      notify();
      const first = payload.frames.findIndex((f) => f.path);
      await selectFrame(Math.max(first, 0));
      return;
    } else if (type === 'resumed') {
      Object.assign(state, { status: 'running', frames: [], selected: 0 });
      clearHighlight();
    } else if (type === 'output') {
      say(payload.stream, payload.text);
    } else if (type === 'exited') {
      say('debug', payload.attached ? 'Let go of the program; it carries on without the debugger.\n' : `The program ended${payload.code === null ? '' : ` with exit code ${payload.code}`}.\n`);
      Object.assign(state, { status: 'idle', frames: [], selected: 0, noDebug: false });
      clearHighlight();
    }
    notify();
  });

  const run = (op, ...args) => api.debug(op, ...args).catch((err) => { report(message(err)); return null; });
  const paused = () => state.status === 'paused';
  // Breakpoints reach the program as they are set, unless it is running without debugging.
  const push = (path, specs) => (state.noDebug ? null : run('breakpoints', path, specs));

  /** Puts the breakpoints of a file in everywhere: the editor if it is open, what is saved, and the program. */
  function commit(path, specs) {
    if (specs.length) marks.set(path, specs);
    else marks.delete(path);
    save();
    editorOf(path)?.dispatch({ effects: replaceAll.of(specs) });
    push(path, specs);
    notify();
  }

  async function apply(path, line, how) {
    const spec = (marks.get(path) ?? []).find((s) => s.line === line) ?? { line };
    let patch;
    if (how === 'add') patch = {};
    else if (how === 'remove') patch = null;
    else if (how === 'toggle') patch = { disabled: spec.disabled ? undefined : true };
    else if (how.startsWith('clear-')) patch = { [how.slice(6)]: undefined };
    else {
      const [title, initial] = {
        condition: ['Break only when this expression is true', spec.condition],
        log: ['Message to log without stopping; write {expressions} for values', spec.log],
        hits: ['Break on this hit: a number, or like >= 3 or % 2', spec.hits],
      }[how];
      const text = await prompt(title, null, initial ?? '');
      if (text === null) return;
      if (how === 'hits' && !HITS.test(text)) return report('Write a number, optionally after >=, <=, ==, >, < or %');
      patch = { [how]: text };
    }
    commit(path, change(marks.get(path) ?? [], line, patch));
  }

  async function menuAt(path, line) {
    const spec = (marks.get(path) ?? []).find((s) => s.line === line);
    const items = spec
      ? [
        { label: 'Edit condition…', value: 'condition' }, { label: 'Edit message to log…', value: 'log' }, { label: 'Edit hit count…', value: 'hits' },
        spec.condition && { label: 'Remove condition', value: 'clear-condition' }, spec.log && { label: 'Remove message to log', value: 'clear-log' }, spec.hits && { label: 'Remove hit count', value: 'clear-hits' },
        { label: spec.disabled ? 'Enable breakpoint' : 'Disable breakpoint', value: 'toggle' }, { label: 'Remove breakpoint', value: 'remove' },
      ].filter(Boolean)
      : [{ label: 'Add breakpoint', value: 'add' }, { label: 'Add conditional breakpoint…', value: 'condition' }, { label: 'Add logpoint…', value: 'log' }, { label: 'Add breakpoint with a hit count…', value: 'hits' }];
    const how = await prompt(`Line ${line}${spec ? `: ${describe(spec)}` : ''}`, items);
    if (how) await apply(path, line, how);
  }

  const cursorLine = (view) => view.state.doc.lineAt(view.state.selection.main.head).number;

  async function start({ noDebug = false } = {}) {
    if (state.status !== 'idle') return paused() ? run('resume') : report('The program is running; pause it first');
    const file = currentFile();
    if (!state.configuration && (!file || !debuggable(file))) return report('Open a JavaScript, TypeScript, Python or Go file to debug it');
    if (file) await saved(file);
    openTool('debug');
    state.noDebug = noDebug;
    let failed = false;
    await api.debug('start', {
      file: file ?? '',
      ...(state.configuration ? { configuration: state.configuration } : {}),
      breakpoints: noDebug ? {} : Object.fromEntries(marks),
      exceptions: noDebug ? 'none' : state.exceptions,
    }).catch((err) => { failed = true; report(message(err)); });
    if (failed) state.noDebug = false;
  }

  async function loadConfigs() {
    try {
      const found = await api.debug('configurations');
      Object.assign(state, { configs: found.configurations, problems: found.problems });
    } catch (err) {
      Object.assign(state, { configs: [], problems: [message(err)] });
    }
    notify();
  }

  async function openLaunch() {
    const file = await run('createLaunch');
    if (file) await openMatch(file, { line: 1, col: 0, length: 0 });
  }

  /** What the program is, where it stopped, in the frame in front. `hover` refuses anything that would change it. */
  async function peek(expression, hover = false) {
    const frame = state.frames[state.selected];
    if (!frame) return null;
    return api.debug('evaluate', frame.id, expression, hover, true).catch((err) => ({ error: message(err) }));
  }

  load();
  return {
    state,
    load,
    marks,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    // Passed to each editor: the gutter, the markers, the line the program is stopped on, and values under the mouse.
    extensions: (path) => [
      breakpoints,
      current,
      gutter({
        class: 'cm-bp-gutter',
        markers: (view) => view.state.field(breakpoints),
        domEventHandlers: {
          mousedown: (view, line, event) => {
            if (event.button !== 0) return false;
            view.dispatch({ effects: toggleAt.of(line.from) });
            return true;
          },
          contextmenu: (view, line, event) => {
            event.preventDefault();
            menuAt(path, view.state.doc.lineAt(line.from).number);
            return true;
          },
        },
      }),
      EditorView.updateListener.of((u) => {
        if (!u.docChanged && !u.transactions.some((t) => t.effects.some((e) => e.is(toggleAt) || e.is(setAt) || e.is(replaceAll)))) return;
        const specs = specsOf(u.state);
        if (JSON.stringify(specs) === JSON.stringify(marks.get(path) ?? [])) return;
        if (specs.length) marks.set(path, specs);
        else marks.delete(path);
        save();
        push(path, specs);
        notify();
      }),
      hoverTooltip(async (view, pos) => {
        if (state.status !== 'paused' || !debuggable(path)) return null;
        const sel = view.state.selection.main;
        let found = null;
        if (!sel.empty && pos >= sel.from && pos <= sel.to && sel.to - sel.from <= 200 && !view.state.sliceDoc(sel.from, sel.to).includes('\n')) {
          found = { from: sel.from, to: sel.to, text: view.state.sliceDoc(sel.from, sel.to) };
        } else {
          const line = view.state.doc.lineAt(pos);
          const hit = expressionAt(line.text, pos - line.from);
          if (hit) found = { from: line.from + hit.from, to: line.from + hit.to, text: hit.text };
        }
        if (!found) return null;
        const result = await peek(found.text, true);
        if (!result || result.error) return null; // most words are not variables; say nothing
        return {
          pos: found.from,
          end: found.to,
          above: true,
          create: () => ({ dom: el('div', { className: 'cm-debug-hover' }, el('span', { className: 'name', textContent: found.text }), ' = ', el('span', { className: `val ${result.type}`, textContent: result.text })) }),
        };
      }, { hoverTime: 200 }),
    ],
    // A new editor gets the breakpoints that were saved for its file, and the stop if it is there.
    attach(path, view) {
      if (marks.has(path)) view.dispatch({ effects: replaceAll.of(marks.get(path)) });
      const frame = state.frames[state.selected];
      if (paused() && frame?.path === path) view.dispatch({ effects: showLine.of(frame.line) });
      if (shown === null && paused() && frame?.path === path) shown = path;
    },
    toggleBreakpoint(view) {
      view.dispatch({ effects: toggleAt.of(view.state.doc.lineAt(view.state.selection.main.head).from) });
    },
    /** The cursor line gets a breakpoint of this kind ('condition', 'log' or 'hits'), asking for its text. */
    addSpecial: (path, view, how) => apply(path, cursorLine(view), how),
    editBreakpoint: (path, view) => menuAt(path, cursorLine(view)),
    list: () => listOf(marks),
    toggle: (path, line) => apply(path, line, 'toggle'),
    remove: (path, line) => apply(path, line, 'remove'),
    removeAll() { for (const path of [...marks.keys()]) commit(path, []); },
    setAllDisabled(disabled) { for (const [path, specs] of [...marks]) commit(path, setAllDisabled(specs, disabled)); },
    goTo: (path, line) => openMatch(path, { line, col: 0, length: 0 }),
    start,
    runWithout: () => start({ noDebug: true }),
    async restart() {
      const noDebug = state.noDebug;
      await run('stop');
      await start({ noDebug });
    },
    resume: () => paused() && run('resume'),
    pause: () => state.status === 'running' && run('pause'),
    stepOver: () => paused() && run('stepOver'),
    stepInto: () => paused() && run('stepInto'),
    stepOut: () => paused() && run('stepOut'),
    stop: () => state.status !== 'idle' && run('stop'),
    selectFrame,
    scopes: (frame) => run('scopes', frame.id),
    properties: (id) => run('properties', id),
    peek,
    evaluate: async (expression) => {
      const frame = state.frames[state.selected];
      if (!frame) return { error: 'Stop the program at a breakpoint to evaluate' };
      say('debug', `> ${expression}\n`);
      const result = await api.debug('evaluate', frame.id, expression).catch((err) => ({ error: message(err) }));
      say(result.error ? 'err' : 'out', `${result.error ?? result.text}\n`);
      notify();
      return result;
    },
    /** A new value for a variable ({ scope }) or a property ({ objectId }) of what is stopped. */
    async setValue(target, name, expression) {
      const frame = state.frames[state.selected];
      if (!frame) return report('Stop the program at a breakpoint to change a value');
      const result = await run('setValue', { frameId: frame.id, ...target, name, expression });
      if (result?.error) report(result.error);
      return result;
    },
    async setExceptions(mode) {
      if (!MODES[mode]) return;
      state.exceptions = mode;
      keep('debug-exceptions', mode);
      if (state.status !== 'idle' && !state.noDebug) await run('exceptions', mode);
      notify();
    },
    async chooseExceptions() {
      const mode = await prompt('Stop on exceptions', Object.entries(MODES).map(([value, label]) => ({ label: `${label}`, detail: `${value === state.exceptions ? 'now: ' : ''}${{ none: 'never stop for an exception', uncaught: 'only when nothing catches it', all: 'every exception, even one that is caught' }[value]}`, value })));
      if (mode) await this.setExceptions(mode);
    },
    addWatch(expression) {
      const text = String(expression ?? '').trim();
      if (!text || state.watches.includes(text) || state.watches.length >= 50) return;
      state.watches.push(text);
      keep('debug-watches', state.watches);
      notify();
    },
    async askWatch(initial = '') {
      const text = await prompt('Watch an expression', null, initial);
      if (text) this.addWatch(text);
    },
    removeWatch(index) {
      state.watches.splice(index, 1);
      keep('debug-watches', state.watches);
      notify();
    },
    removeWatches() {
      state.watches.length = 0;
      keep('debug-watches', state.watches);
      notify();
    },
    loadConfigs,
    async selectConfig() {
      await loadConfigs();
      if (state.problems.length) report(state.problems[0]);
      const choice = await prompt('Select a debug configuration', [
        { label: 'Run the file in front', detail: 'no configuration', value: '' },
        ...state.configs.map((c) => ({ label: c.name, detail: c.request === 'attach' ? 'attach to a running program' : 'launch', value: c.name })),
        { label: 'Add or edit configurations…', detail: '.vscode/launch.json', value: '\0edit' },
      ]);
      if (choice === null) return null;
      if (choice === '\0edit') return openLaunch();
      state.configuration = choice;
      keep('debug-config', choice);
      notify();
      return choice;
    },
    /** Pick a configuration and start with it. */
    async startWith() {
      if (state.status !== 'idle') return report('Stop the program first');
      const chosen = await this.selectConfig();
      if (chosen !== null && chosen !== undefined && chosen !== '\0edit' && (chosen || debuggable(currentFile() ?? ''))) await start();
    },
    openLaunch,
    /** A program already running with --inspect on this computer. */
    async attachToPort() {
      if (state.status !== 'idle') return report('Stop the program first');
      const port = await prompt('Port of the program started with --inspect (on this computer)', null, '9229');
      if (!port) return;
      openTool('debug');
      state.noDebug = false;
      await run('start', { port: Number(port), breakpoints: Object.fromEntries(marks), exceptions: state.exceptions });
    },
  };
}

// ---- the Debug window ----
export function debugTool(body, ctx) {
  const { debug } = ctx;
  const bar = el('div', { className: 'tool-bar' });
  const status = el('span', { className: 'summary', role: 'status' });
  const stack = el('ul', { className: 'tool-list debug-stack', 'aria-label': 'Call stack' });
  const vars = el('ul', { className: 'tool-list debug-vars', 'aria-label': 'Variables' });
  const watch = el('ul', { className: 'tool-list debug-watch', 'aria-label': 'Watch' });
  const points = el('ul', { className: 'tool-list debug-points', 'aria-label': 'Breakpoints' });
  const out = el('pre', { className: 'debug-output', tabIndex: 0, 'aria-label': 'Debug console' });
  const input = el('input', { placeholder: 'Evaluate an expression, when stopped at a breakpoint', spellcheck: false });
  input.setAttribute('aria-label', 'Evaluate an expression');
  const modes = el('select', { className: 'debug-exceptions', title: 'When to stop for an exception' }, ...Object.entries(MODES).map(([value, label]) => el('option', { value, textContent: `Exceptions: ${label}` })));
  modes.setAttribute('aria-label', 'Stop on exceptions');
  modes.addEventListener('change', () => debug.setExceptions(modes.value));
  const config = el('button', { type: 'button', className: 'text debug-config', title: 'Choose what F5 starts (Debug: Select a configuration)' });
  config.addEventListener('click', () => debug.selectConfig());
  const pane = (title, tools, ...nodes) => el('section', { className: 'debug-pane' }, el('header', { className: 'pane-head' }, el('h2', { textContent: title }), ...tools), ...nodes);
  body.classList.add('debug-body');
  body.append(bar, el('div', { className: 'debug-grid' },
    pane('Call stack', [], stack),
    pane('Variables', [], vars),
    pane('Watch', [button({ icon: 'add', title: 'Add a watch expression', run: () => debug.askWatch() }), button({ icon: 'close-all', title: 'Remove all watch expressions', run: () => debug.removeWatches() })], watch),
    pane('Breakpoints', [modes, button({ icon: 'circle-slash', title: 'Turn all breakpoints off', run: () => debug.setAllDisabled(true) }), button({ icon: 'check-all', title: 'Turn all breakpoints on', run: () => debug.setAllDisabled(false) }), button({ icon: 'close-all', title: 'Remove all breakpoints', run: () => debug.removeAll() })], points)),
  pane('Console', [], out, input));

  const buttons = {
    start: button({ icon: 'debug-start', title: 'Start debugging, or continue (F5)', run: () => debug.start() }),
    pause: button({ icon: 'debug-pause', title: 'Pause', run: () => debug.pause() }),
    over: button({ icon: 'debug-step-over', title: 'Step over (F10)', run: () => debug.stepOver() }),
    into: button({ icon: 'debug-step-into', title: 'Step into (F11)', run: () => debug.stepInto() }),
    out: button({ icon: 'debug-step-out', title: 'Step out (Shift+F11)', run: () => debug.stepOut() }),
    restart: button({ icon: 'debug-restart', title: 'Restart', run: () => debug.restart() }),
    stop: button({ icon: 'debug-stop', title: 'Stop (Shift+F5)', run: () => debug.stop() }),
  };
  bar.append(...Object.values(buttons), config, status);

  let token = 0;
  let watchToken = 0;
  const failure = (text) => el('span', { className: 'val error', textContent: text, title: text });

  // The text of a value is an expression, so it can be changed by typing another.
  function edit(valueNode, name, owner, text) {
    const field = el('input', { className: 'var-edit', value: text, spellcheck: false });
    field.setAttribute('aria-label', `New value of ${name}`);
    valueNode.replaceWith(field);
    field.focus();
    field.select();
    let done = false;
    const finish = async (commit) => {
      if (done) return;
      done = true;
      field.replaceWith(valueNode);
      if (commit && field.value.trim() && field.value !== text) {
        await debug.setValue(owner, name, field.value);
        refresh();
      }
    };
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
    });
    field.addEventListener('blur', () => finish(false));
  }

  async function value(node, scope) {
    const rows = await debug.properties(scope.id);
    const owner = scope.index !== undefined ? { scope: scope.index } : { objectId: scope.id };
    node.replaceChildren(...(rows ?? []).map((p) => row(p.name, p.text, p.type, p.id, owner)));
  }
  function row(name, text, type, id, owner) {
    const li = el('li', { className: 'var' });
    const val = el('span', { className: `val ${type}`, textContent: text, title: `${text}\nDouble-click to change` });
    if (type !== 'accessor') val.addEventListener('dblclick', (e) => { e.stopPropagation(); edit(val, name, owner, text); });
    const head = el('div', { className: 'var-head' }, id ? codicon('chevron-right') : el('span', { className: 'gap' }), el('span', { className: 'name', textContent: name }), val);
    const children = el('ul', { hidden: true });
    li.append(head, children);
    if (id) {
      head.addEventListener('click', async () => {
        children.hidden = !children.hidden;
        head.firstChild.className = `codicon codicon-chevron-${children.hidden ? 'right' : 'down'}`;
        if (!children.hidden && !children.childElementCount) await value(children, { id });
      });
    }
    return li;
  }

  async function drawVariables(mine) {
    const frame = debug.state.frames[debug.state.selected];
    vars.replaceChildren();
    if (!frame) return;
    const scopes = (await debug.scopes(frame)) ?? [];
    if (mine !== token) return;
    const nodes = scopes.map((scope, i) => {
      const li = el('li', { className: 'var scope' });
      const children = el('ul');
      li.append(el('div', { className: 'var-head scope-name' }, codicon(i === 0 ? 'chevron-down' : 'chevron-right'), SCOPES[scope.type] ?? scope.type), children);
      children.hidden = i !== 0;
      li.firstChild.addEventListener('click', async () => {
        children.hidden = !children.hidden;
        li.firstChild.firstChild.className = `codicon codicon-chevron-${children.hidden ? 'right' : 'down'}`;
        if (!children.hidden && !children.childElementCount) await value(children, scope);
      });
      if (i === 0) value(children, scope);
      return li;
    });
    vars.replaceChildren(...nodes);
  }

  async function drawWatches(mine) {
    const names = [...debug.state.watches];
    const live = debug.state.status === 'paused';
    const results = [];
    for (const name of names) {
      results.push(live ? await debug.peek(name) : null);
      if (mine !== watchToken) return;
    }
    watch.replaceChildren(...(names.length ? names.map((name, i) => {
      const r = results[i];
      const val = !r ? el('span', { className: 'val undefined', textContent: live ? 'not available' : 'not available (the program is not stopped)' }) : r.error ? failure(r.error) : el('span', { className: `val ${r.type}`, textContent: r.text, title: r.text });
      const li = el('li', { className: 'row watch-row' }, el('span', { className: 'name', textContent: name }), val);
      li.append(button({ icon: 'close', title: `Stop watching ${name}`, run: () => debug.removeWatch(i) }));
      return li;
    }) : [el('li', { className: 'empty', textContent: 'No watch expressions. Add one with the + above.' })]));
  }

  let lastPoints = '';
  function drawPoints() {
    const list = debug.list();
    const signature = JSON.stringify(list);
    if (signature === lastPoints) return;
    lastPoints = signature;
    points.replaceChildren(...(list.length ? list.map(({ path, line, spec }) => {
      const check = el('button', { type: 'button', className: 'bp-check', title: spec.disabled ? 'Turn this breakpoint on' : 'Turn this breakpoint off' }, el('span', { className: `cm-bp cm-bp-${kindOf(spec) || 'plain'}` }));
      check.setAttribute('role', 'checkbox');
      check.setAttribute('aria-checked', String(!spec.disabled));
      check.setAttribute('aria-label', `Breakpoint at ${path} line ${line}`);
      check.addEventListener('click', (e) => { e.stopPropagation(); debug.toggle(path, line); });
      const li = el('li', { className: `row bp-row${spec.disabled ? ' dim' : ''}`, title: describe(spec) }, check,
        el('span', { className: 'name', textContent: `${path.slice(path.lastIndexOf('/') + 1)}:${line}` }),
        el('small', { textContent: [spec.log && `logs "${spec.log}"`, spec.condition && `when ${spec.condition}`, spec.hits && `hit ${spec.hits}`].filter(Boolean).join(', ') || path }));
      li.append(button({ icon: 'close', title: 'Remove this breakpoint', run: () => debug.remove(path, line) }));
      li.tabIndex = 0;
      li.addEventListener('click', () => debug.goTo(path, line));
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter') debug.goTo(path, line); });
      return li;
    }) : [el('li', { className: 'empty', textContent: 'No breakpoints. Click in the margin of a line, or press F9. Right-click the margin for a condition or a message to log.' })]));
  }

  let lastKey;
  const refresh = () => { lastKey = undefined; draw(debug.state); };

  function draw(s) {
    if (!body.isConnected) return unsubscribe();
    const idle = s.status === 'idle';
    buttons.start.disabled = s.status === 'running';
    buttons.pause.disabled = s.status !== 'running';
    for (const name of ['over', 'into', 'out']) buttons[name].disabled = s.status !== 'paused';
    buttons.restart.disabled = idle || s.attached;
    buttons.stop.disabled = idle;
    buttons.stop.title = s.attached ? 'Let go of the program (Shift+F5)' : 'Stop (Shift+F5)';
    config.textContent = s.configuration || 'File in front';
    modes.value = s.exceptions;
    status.textContent = idle ? (s.file ? `Ended: ${s.file}` : 'Not running. Press F5 on a JavaScript, TypeScript, Python or Go file, with breakpoints in the margin') : s.status === 'running' ? `${s.attached ? 'Attached to' : 'Running'} ${s.file}`
      : `Stopped${s.reason === 'exception' ? ' on an exception' : s.reason === 'breakpoint' ? ' at a breakpoint' : ''}`;
    stack.replaceChildren(...s.frames.map((f, i) => {
      const li = el('li', { className: `row${i === s.selected ? ' selected' : ''}${f.path ? '' : ' dim'}`, title: f.url }, el('span', { className: 'name', textContent: f.name }),
        el('small', { textContent: f.path ? `${f.path}:${f.line}` : f.url.replace(/^node:/, 'node: ').slice(0, 60) }));
      li.tabIndex = 0;
      li.addEventListener('click', () => debug.selectFrame(i));
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter') debug.selectFrame(i); });
      return li;
    }));
    out.replaceChildren(...s.output.map((o) => el('span', { className: `out-${o.stream}`, textContent: o.text })));
    out.scrollTop = out.scrollHeight;
    drawPoints();
    // The variables and watches are asked for again when the frame or the list changes, not for each line of output.
    const frame = s.frames[s.selected];
    const now = `${frame?.id}|${s.status}|${s.watches.join('\0')}`;
    if (now !== lastKey) {
      lastKey = now;
      drawVariables(++token);
      drawWatches(++watchToken);
    }
  }

  input.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter' || !input.value.trim()) return;
    const expression = input.value.trim();
    input.value = '';
    const before = debug.state.selected;
    await debug.evaluate(expression);
    if (before === debug.state.selected) refresh();
  });

  const unsubscribe = debug.subscribe(draw);
  draw(debug.state);
  return { show: () => {} };
}
