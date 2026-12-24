// The merge editor, as VS Code has it: the two sides of a conflicted file next to each other, the result under them
// (which can be edited by hand), and for each conflict a choice of current, incoming, both, or the common ancestor.
// Completing it saves the result and stages the file. It works on the text with its conflict markers, as git left it.
import { EditorView, Decoration, lineNumbers, keymap } from '@codemirror/view';
import { EditorState, StateField } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { editorTheme } from './theme.mjs';
import { langOf } from './languages.mjs';
import { findConflicts } from './conflicts.mjs';
import { toLines, fromLines, sides, settle, settleAll, originals } from './mergemodel.mjs';
import { button, el } from './gitui.mjs';

const MAX = 2_000_000;

// Lines of the result that belong to a conflict, by what they are, and lines of a side that are the conflicting part.
const resultMarks = (state) => {
  if (state.doc.length > MAX) return Decoration.none;
  const lines = toLines(state.doc.toString());
  const ranges = [];
  const at = (n, cls) => ranges.push(Decoration.line({ class: cls }).range(state.doc.line(n + 1).from));
  for (const c of findConflicts(lines)) {
    for (let i = c.start; i <= c.end; i++) {
      if (i === c.start || i === c.middle || i === c.end || i === c.base) at(i, 'cm-conflict-marker');
      else if (i < (c.base ?? c.middle)) at(i, 'cm-conflict-current');
      else if (i < c.middle) at(i, 'cm-conflict-base');
      else at(i, 'cm-conflict-incoming');
    }
  }
  return Decoration.set(ranges, true);
};
const resultField = StateField.define({
  create: resultMarks,
  update: (value, tr) => (tr.docChanged ? resultMarks(tr.state) : value),
  provide: (f) => EditorView.decorations.from(f),
});

function sideMarks(state, spans, cls) {
  const ranges = [];
  for (const [from, count] of spans) for (let i = 0; i < count; i++) if (from + i + 1 <= state.doc.lines) ranges.push(Decoration.line({ class: cls }).range(state.doc.line(from + i + 1).from));
  return EditorView.decorations.of(Decoration.set(ranges, true));
}

const CHOICES = [['current', 'Current', 'Keep the current side'], ['incoming', 'Incoming', 'Keep the incoming side'], ['both', 'Both', 'Keep both, current first'], ['bothReverse', 'Both, incoming first', 'Keep both, incoming first']];

/**
 * @param {HTMLElement} body
 * @param {{ git: Function, fileText: (path: string) => Promise<string>, writeFile: (path: string, text: string) => Promise<void>, report: (text: string) => void, close: () => void }} ctx
 * @param {{ path: string }} args
 */
export function mergeTool(body, ctx, { path }) {
  body.classList.add('merge-body');
  const summary = el('span', { className: 'summary', role: 'status' });
  const list = el('ul', { className: 'tool-list merge-list', 'aria-label': 'Conflicts' });
  const pane = (title, hint) => {
    const host = el('div', { className: 'merge-editor' });
    return { host, node: el('section', { className: 'merge-pane' }, el('header', { className: 'pane-head' }, el('h2', { textContent: title }), el('small', { textContent: hint })), host) };
  };
  const cur = pane('Current', 'what is in your branch');
  const inc = pane('Incoming', 'what is being merged in');
  const res = pane('Result', 'edit it here; this is what is saved');
  const complete = button({ text: 'Complete merge', primary: true, title: 'Save the result and stage the file', run: () => finish() });
  const bar = el('div', { className: 'tool-bar' },
    button({ icon: 'arrow-up', title: 'Previous conflict', run: () => step(-1) }),
    button({ icon: 'arrow-down', title: 'Next conflict', run: () => step(1) }),
    button({ text: 'Accept all current', title: 'Settle every conflict with the current side', run: () => all('current') }),
    button({ text: 'Accept all incoming', title: 'Settle every conflict with the incoming side', run: () => all('incoming') }),
    button({ text: 'Start over', title: 'Put the conflicts back as git left them', run: () => reset() }),
    summary, el('span', { className: 'spacer' }), complete);
  body.append(bar, el('div', { className: 'merge-grid' }, list, el('div', { className: 'merge-views' }, el('div', { className: 'merge-sides' }, cur.node, inc.node), res.node)));

  let original = [];
  let total = 0;
  /** @type {EditorView | null} */ let result = null;
  const views = [];
  let cursor = -1; // the conflict last gone to

  const lines = () => toLines(result.state.doc.toString());
  const replaceAll = (next) => result.dispatch({ changes: { from: 0, to: result.state.doc.length, insert: fromLines(next) }, userEvent: 'input.merge' });
  const extensions = (...more) => [lineNumbers(), editorTheme(), langOf(path)[1](), ...more];

  function settleOne(n, choice) {
    const next = settle(lines(), n, choice);
    if (next) replaceAll(next);
  }
  const all = (choice) => replaceAll(settleAll(lines(), choice));
  const reset = () => replaceAll(original);

  function reveal(n) {
    const found = findConflicts(lines());
    const c = found[n];
    if (!c) return;
    cursor = n;
    result.dispatch({ selection: { anchor: result.state.doc.line(c.start + 1).from }, effects: EditorView.scrollIntoView(result.state.doc.line(c.start + 1).from, { y: 'center' }) });
    const which = originals(original, lines())[n];
    const spans = sides(original).conflicts[which];
    if (spans) {
      cur.view.dispatch({ effects: EditorView.scrollIntoView(cur.view.state.doc.line(Math.min(spans.current + 1, cur.view.state.doc.lines)).from, { y: 'center' }) });
      inc.view.dispatch({ effects: EditorView.scrollIntoView(inc.view.state.doc.line(Math.min(spans.incoming + 1, inc.view.state.doc.lines)).from, { y: 'center' }) });
    }
    draw();
  }

  function step(by) {
    const count = findConflicts(lines()).length;
    if (!count) return ctx.report('Every conflict is settled');
    reveal((((cursor + by) % count) + count) % count);
  }

  function draw() {
    const now = lines();
    const found = findConflicts(now);
    const ids = originals(original, now);
    summary.textContent = found.length ? `${total - found.length} of ${total} conflicts settled` : `All ${total} conflicts are settled`;
    complete.disabled = found.length > 0;
    list.replaceChildren(...(found.length ? found.map((c, i) => {
      const li = el('li', { className: `merge-conflict${i === cursor ? ' selected' : ''}` });
      const first = (now[c.start + 1] ?? '').trim();
      li.append(el('div', { className: 'merge-title' }, el('strong', { textContent: ids[i] >= 0 ? `Conflict ${ids[i] + 1}` : 'Conflict (edited)' }), el('small', { textContent: `line ${c.start + 1}` })),
        el('div', { className: 'merge-preview', textContent: first || '(empty)' }));
      const choices = el('div', { className: 'merge-choices' });
      for (const [choice, label, title] of CHOICES) choices.append(button({ text: label, title, run: () => settleOne(i, choice) }));
      if (c.base !== null) choices.append(button({ text: 'Base', title: 'Go back to the common ancestor', run: () => settleOne(i, 'base') }));
      li.append(choices);
      li.addEventListener('click', () => reveal(i));
      return li;
    }) : [el('li', { className: 'empty', textContent: 'No conflicts are left. Complete the merge to save the file and stage it.' })]));
  }

  async function finish() {
    if (findConflicts(lines()).length) return;
    try {
      await ctx.writeFile(path, result.state.doc.toString());
      await ctx.git('stage', path);
    } catch (err) {
      return ctx.report(err.message.replace(/^.*?Error: /, ''));
    }
    ctx.report(`Merged ${path}; it is staged`);
    ctx.close();
  }

  (async () => {
    let text;
    try {
      text = await ctx.fileText(path);
    } catch (err) {
      return ctx.report(err.message.replace(/^.*?Error: /, ''));
    }
    original = toLines(text);
    total = findConflicts(original).length;
    if (!total) {
      summary.textContent = 'This file has no merge conflicts';
      list.replaceChildren(el('li', { className: 'empty', textContent: 'There is nothing to merge here.' }));
      complete.disabled = true;
      return;
    }
    const s = sides(original);
    cur.view = new EditorView({ parent: cur.host, doc: fromLines(s.current), extensions: extensions(EditorState.readOnly.of(true), EditorView.editable.of(false), sideMarks(EditorState.create({ doc: fromLines(s.current) }), s.conflicts.map((c) => [c.current, c.currentLines]), 'cm-conflict-current')) });
    inc.view = new EditorView({ parent: inc.host, doc: fromLines(s.incoming), extensions: extensions(EditorState.readOnly.of(true), EditorView.editable.of(false), sideMarks(EditorState.create({ doc: fromLines(s.incoming) }), s.conflicts.map((c) => [c.incoming, c.incomingLines]), 'cm-conflict-incoming')) });
    result = new EditorView({
      parent: res.host,
      doc: text,
      extensions: extensions(history(), keymap.of([...defaultKeymap, ...historyKeymap]), resultField, EditorView.updateListener.of((u) => { if (u.docChanged) { cursor = Math.min(cursor, findConflicts(lines()).length - 1); draw(); } })),
    });
    views.push(cur.view, inc.view, result);
    draw();
    reveal(0);
  })();

  return { show: () => result?.focus(), destroy: () => views.forEach((v) => v.destroy()) };
}
