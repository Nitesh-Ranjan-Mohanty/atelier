// Quality in the window: the panel (gate, ratings, issues, duplications), marks in each
// editor's margin and under the code, counts in the explorer, and the status bar.
import { Decoration, EditorView, gutter, GutterMarker } from '@codemirror/view';
import { RangeSet, StateEffect, StateField } from '@codemirror/state';
import { codicon } from './icons.mjs';
import { confirmBox } from './ask.mjs';
import { resolveDialog } from './quality-dialog.mjs';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (/^(?:aria-|data-)/.test(k) || k === 'role') n.setAttribute(k, v); else n[k] = v; }
  n.append(...kids);
  return n;
};

export const TYPES = [['bug', 'Bugs', 'bug'], ['vulnerability', 'Vulnerabilities', 'lock'], ['hotspot', 'Hotspots', 'flame'], ['smell', 'Smells', 'wrench']];
export const TYPE_ORDER = { bug: 0, vulnerability: 1, hotspot: 2, smell: 3 };
export const SEVERITY_ORDER = ['blocker', 'critical', 'major', 'minor', 'info'];
export const minutes = (m) => (m >= 480 ? `${Math.floor(m / 480)}d ${Math.round((m % 480) / 60)}h` : m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`);

class Mark extends GutterMarker {
  constructor(kind, title) { super(); this.kind = kind; this.title = title; }
  eq(other) { return other.kind === this.kind && other.title === this.title; }
  toDOM() { return el('span', { className: `qa-dot qa-${this.kind}`, title: this.title }); }
}

const show = StateEffect.define();
const none = { marks: RangeSet.empty, decorations: Decoration.none };
// In the editor's state, so marks follow the text until fresh results arrive.
const field = StateField.define({
  create: () => none,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(show)) return effect.value;
    return tr.docChanged ? { marks: value.marks.map(tr.changes), decorations: value.decorations.map(tr.changes) } : value;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decorations),
});

function build(doc, file, rules) {
  if (!file) return none;
  const decorations = [];
  const worst = new Map();
  for (const i of file.issues) {
    if (i.line < 1 || i.line > doc.lines) continue;
    const line = doc.line(i.line);
    const from = Math.min(line.from + i.col, line.to);
    const to = Math.max(Math.min(i.endCol !== undefined ? line.from + i.endCol : line.to, line.to), Math.min(from + 1, line.to));
    const meta = rules[i.rule];
    if (to > from) decorations.push(Decoration.mark({ class: `qa-under qa-${i.severity}`, attributes: { title: `${meta?.name ?? i.rule}\n${i.message}` } }).range(from, to));
    const current = worst.get(i.line);
    if (!current || TYPE_ORDER[i.type] < TYPE_ORDER[current.type]) worst.set(i.line, { type: i.type, titles: [`${meta?.name ?? i.rule}: ${i.message}`, ...(current?.titles ?? [])] });
    else current.titles.push(`${meta?.name ?? i.rule}: ${i.message}`);
  }
  for (const [from, to] of file.dup) for (let n = from; n <= Math.min(to, doc.lines); n++) decorations.push(Decoration.line({ class: 'qa-dup' }).range(doc.line(n).from));
  const marks = [...worst].sort((a, b) => a[0] - b[0]).map(([n, w]) => new Mark(w.type, w.titles.join('\n')).range(doc.line(n).from));
  return { marks: RangeSet.of(marks), decorations: Decoration.set(decorations, true) };
}

export function createQuality({ api, cards, root, trusted, settings, onPick, onFiles, onStartTests, onRunIntegration, report }) {
  let state = { on: false };
  let rules = {};
  let scope = 'new';
  const hidden = new Set(); // issue types switched off
  let shown = 120;
  let selected = null; // an issue's fingerprint
  const listeners = new Set(); // windows showing the same results
  const sent = new Map();
  const editors = () => [...cards.values()].filter((c) => c.editor);

  const paint = (card) => {
    if (card.editor.state.field(field, false) === undefined) return;
    card.editor.dispatch({ effects: show.of(build(card.editor.state.doc, state.files?.[card.id], rules)) });
  };

  function send(card) {
    clearTimeout(sent.get(card.id));
    sent.set(card.id, setTimeout(() => {
      if (state.on) api.qualityUpdate(root(), card.id, card.dirty ? card.text() : null).catch(() => {});
    }, 300));
  }

  function attach(card) {
    card.editor.dispatch({
      effects: StateEffect.appendConfig.of([
        field,
        gutter({ class: 'qa-gutter', markers: (view) => view.state.field(field).marks }),
        EditorView.updateListener.of((u) => { if (u.docChanged && state.on) send(card); }),
      ]),
    });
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
      api.qualityUpdate(root(), path, null).catch(() => {});
    }
  }, 1000);

  // ---- panel ----
  const body = $('quality-body');

  const issues = () => Object.entries(state.files ?? {}).flatMap(([file, f]) => f.issues.filter((i) => scope === 'all' || i.new).map((i) => ({ ...i, file })));

  function letter(value, label, title) {
    return el('div', { className: `q-chip q-rate-${value}`, title }, el('strong', { textContent: value }), el('span', { textContent: label }));
  }
  const figure = (value, label, title) => el('div', { className: 'q-chip q-plain', title }, el('strong', { textContent: value }), el('span', { textContent: label }));

  function gateView() {
    const g = state.gate;
    const box = el('div', { className: `q-gate q-gate-${g.status}` });
    const title = { ok: 'Quality gate passed', fail: 'Quality gate failed', warn: 'Quality gate: needs coverage', none: 'No new code to check' }[g.status];
    box.append(el('div', { className: 'q-gate-title' }, codicon({ ok: 'pass', fail: 'error', warn: 'warning', none: 'circle-slash' }[g.status]), el('strong', { textContent: title })));
    if (state.base) box.append(el('small', { textContent: `New code: ${state.base.label}${state.base.files ? `, ${state.base.files} file${state.base.files === 1 ? '' : 's'} changed` : ''}` }));
    else box.append(el('small', { textContent: 'New code needs a git repository with a commit' }));
    for (const c of g.conditions) {
      const row = el('div', { className: `q-cond ${c.ok === false ? 'bad' : c.ok === null ? 'unknown' : 'good'}` }, codicon(c.ok === false ? 'close' : c.ok === null ? 'question' : 'check'), el('span', { textContent: c.label }), el('em', { textContent: c.display }));
      if (c.id === 'coverage' && c.ok === null) {
        const start = el('button', { className: 'text', textContent: 'Start live tests' });
        start.addEventListener('click', onStartTests);
        row.append(start);
      }
      box.append(row);
    }
    return box;
  }

  function metricsView() {
    const m = scope === 'new' ? state.fresh : state.overall;
    const grid = el('div', { className: 'q-chips' });
    if (!m) return grid;
    grid.append(
      letter(m.reliability, 'Reliability', `${m.bugs} bug${m.bugs === 1 ? '' : 's'}`),
      letter(m.security, 'Security', `${m.vulnerabilities} vulnerabilit${m.vulnerabilities === 1 ? 'y' : 'ies'}`),
      letter(m.maintainability, 'Maintainability', `Technical debt ${minutes(m.debt)}, ${(m.debtRatio * 100).toFixed(1)}% of the cost of writing this code`),
      figure(m.coverage === null || m.coverage === undefined ? '–' : `${m.coverage.toFixed(0)}%`, 'Coverage', m.coverage == null ? 'Start live tests to measure it' : 'Lines run by tests'),
      figure(`${m.duplication.toFixed(1)}%`, 'Duplication', 'Lines that are copies of other lines'),
      figure(String(m.ncloc), scope === 'new' ? 'New lines' : 'Lines', 'Lines of code, not counting tests, comments or blanks'),
    );
    return grid;
  }

  function typesView(all) {
    const bar = el('div', { className: 'q-types' });
    for (const [type, label, icon] of TYPES) {
      const n = all.filter((i) => i.type === type).length;
      const b = el('button', { className: `q-type ${hidden.has(type) ? '' : 'on'}`, title: `${label}: ${n}. Click to show or hide` });
      b.append(codicon(icon), el('span', { textContent: String(n) }), el('small', { textContent: label }));
      b.setAttribute('aria-pressed', !hidden.has(type));
      b.addEventListener('click', () => { hidden.has(type) ? hidden.delete(type) : hidden.add(type); draw(); });
      bar.append(b);
    }
    return bar;
  }

  // Closes issues with a reason and a comment, after asking. Resolves how many were closed.
  async function resolve(list) {
    const answer = await resolveDialog({ issues: list, rules, shared: state.shared, requireComment: state.requireComment, allowAcceptedRisk: state.allowAcceptedRisk });
    if (!answer) return 0;
    try {
      return await api.qualityDecide(list.map((i) => i.fp), answer);
    } catch (err) {
      report(err.message.replace(/^.*?Error: /, ''));
      return 0;
    }
  }
  const reopen = (fps) => api.qualityReopen(fps).catch((err) => report(err.message.replace(/^.*?Error: /, '')));
  async function saveReport(format) {
    try { report(`Report saved to ${await api.qualityReport(format)}`); } catch (err) { report(err.message.replace(/^.*?Error: /, '')); }
  }

  function listView(list) {
    const wrap = el('div', { className: 'q-list' });
    const visible = list.filter((i) => !hidden.has(i.type));
    if (!visible.length) {
      wrap.append(el('p', { className: 'q-empty', textContent: list.length ? 'Everything is filtered out.' : scope === 'new' ? 'No issues in new code.' : 'No issues found.' }));
      return wrap;
    }
    const byFile = new Map();
    for (const i of visible) byFile.set(i.file, [...(byFile.get(i.file) ?? []), i]);
    const rank = (items) => Math.min(...items.map((i) => TYPE_ORDER[i.type] * 10 + SEVERITY_ORDER.indexOf(i.severity)));
    let count = 0;
    for (const [file, items] of [...byFile].sort((a, b) => rank(a[1]) - rank(b[1]) || a[0].localeCompare(b[0]))) {
      if (count >= shown) break;
      const head = el('button', { className: 'q-file', title: file }, codicon('chevron-down'), el('span', { textContent: file.slice(file.lastIndexOf('/') + 1) }), el('small', { textContent: file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '' }), el('em', { textContent: String(items.length) }));
      const group = el('div', { className: 'q-group' }, head);
      let folded = false;
      head.addEventListener('click', () => { folded = !folded; group.classList.toggle('folded', folded); head.firstElementChild.className = `codicon codicon-chevron-${folded ? 'right' : 'down'}`; });
      for (const i of items.sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || a.line - b.line)) {
        if (count++ >= shown) break;
        const row = el('button', { className: `q-issue q-sev-${i.severity} ${selected === i.fp ? 'selected' : ''}`, title: `${rules[i.rule]?.name ?? i.rule} (${i.severity})` },
          el('i', { className: `qa-dot qa-${i.type}` }), el('span', { textContent: i.message }), el('small', { textContent: `L${i.line}` }));
        row.addEventListener('click', () => { selected = i.fp; onPick(file, i.line); draw(); });
        group.append(row);
      }
      wrap.append(group);
    }
    if (count < visible.length) {
      const more = el('button', { className: 'text q-more', textContent: `Show more (${visible.length - count})` });
      more.addEventListener('click', () => { shown += 120; draw(); });
      wrap.append(more);
    }
    return wrap;
  }

  function detailView(list) {
    const issue = list.find((i) => i.fp === selected);
    if (!issue) return el('div');
    const rule = rules[issue.rule] ?? { name: issue.rule, why: '', fix: '', effort: 0 };
    const box = el('div', { className: 'q-detail' });
    box.append(
      el('h3', { textContent: rule.name }),
      el('p', { className: 'q-meta', textContent: `${issue.type} · ${issue.severity} · about ${rule.effort ? minutes(rule.effort) : 'no time'} to fix · ${issue.rule}` }),
      el('p', { textContent: issue.message }),
      el('h4', { textContent: 'Why it matters' }), el('p', { textContent: rule.why }),
      el('h4', { textContent: 'How to fix it' }), el('p', { textContent: rule.fix }),
    );
    const actions = el('div', { className: 'q-actions' });
    const go = el('button', { textContent: 'Go to code' });
    go.addEventListener('click', () => onPick(issue.file, issue.line));
    const set = el('button', { textContent: issue.type === 'hotspot' ? 'Review…' : 'Resolve…', title: 'Recorded in the audit log with your reason' });
    set.addEventListener('click', () => resolve([{ ...issue, file: issue.file }]));
    actions.append(go, set);
    box.append(actions);
    return box;
  }

  function dupView() {
    const list = state.duplicates ?? [];
    const box = el('details', { className: 'q-dups' }, el('summary', { textContent: `Duplications (${list.length})` }));
    if (!list.length) box.append(el('p', { className: 'q-empty', textContent: 'No copied blocks found.' }));
    for (const p of list.slice(0, 40)) {
      const side = (s) => { const b = el('button', { className: 'q-loc', textContent: `${s.file.slice(s.file.lastIndexOf('/') + 1)}:${s.start}`, title: `${s.file} lines ${s.start}–${s.end}` }); b.addEventListener('click', () => onPick(s.file, s.start)); return b; };
      box.append(el('div', { className: 'q-dup-row' }, el('strong', { textContent: `${p.lines} lines` }), side(p.a), el('span', { textContent: '↔' }), side(p.b)));
    }
    return box;
  }

  function panelView() {
    if (!state.on) {
      const start = el('button', { className: 'primary', textContent: 'Analyze' });
      start.addEventListener('click', toggle);
      return [el('p', { className: 'q-intro', textContent: 'Finds bugs, vulnerabilities, security hotspots and code smells as you type, and judges your new code against a quality gate. It reads your files and git; it never runs your code.' }), start];
    }
    const out = [];
    if (state.scanning) out.push(el('p', { className: 'q-note', textContent: `Analyzing… ${state.scanning.done} of ${state.scanning.total} files` }));
    for (const n of state.notes ?? []) out.push(el('p', { className: 'q-note warn', textContent: n }));
    if (state.syntax?.length) out.push(el('p', { className: 'q-note', textContent: `${state.syntax.length} file${state.syntax.length === 1 ? '' : 's'} could not be parsed, so ${state.syntax.length === 1 ? 'its results are' : 'their results are'} from before. The window lists them.` }));
    if (state.base || state.overall) {
      const seg = el('div', { className: 'q-scope', role: 'tablist' });
      for (const [value, label] of [['new', 'New code'], ['all', 'Overall']]) {
        const b = el('button', { textContent: label, className: scope === value ? 'on' : '' });
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-selected', scope === value);
        b.disabled = value === 'new' && !state.base;
        b.addEventListener('click', () => { scope = value; shown = 120; draw(); });
        seg.append(b);
      }
      out.push(gateView(), seg, metricsView());
      const list = issues();
      out.push(typesView(list), listView(list), detailView(list), dupView());
      if (state.ignored) {
        out.push(el('p', { className: 'q-note', textContent: `${state.ignored} resolved. The window lists them under Decisions.` }));
      }
      if (state.truncated) out.push(el('p', { className: 'q-note', textContent: 'There are more issues than can be shown. Fix the worst first.' }));
    }
    return out;
  }

  function draw() {
    const on = state.on;
    const scroll = $('quality-view').querySelector('.q-scroll')?.scrollTop ?? 0;
    const wrap = el('div', { className: 'q-scroll' }, ...panelView());
    body.replaceChildren(wrap);
    wrap.scrollTop = scroll;
    for (const id of ['quality-rescan', 'quality-export', 'quality-stop']) $(id).hidden = !on;

    const bar = $('quality-status');
    bar.hidden = !on;
    if (on) {
      const g = state.gate?.status;
      const total = (state.overall?.bugs ?? 0) + (state.overall?.vulnerabilities ?? 0);
      bar.className = g === 'fail' ? 'fail' : g === 'ok' ? 'pass' : '';
      bar.replaceChildren(codicon(state.scanning ? 'sync' : g === 'fail' ? 'error' : g === 'ok' ? 'verified' : 'shield'), ` ${state.scanning ? 'Analyzing' : g === 'fail' ? 'Gate failed' : g === 'ok' ? 'Gate passed' : `${state.overall?.smells ?? 0} smells`}`);
      bar.title = `Quality: ${total} bug${total === 1 ? '' : 's'} and vulnerabilities, ${state.overall?.hotspots ?? 0} hotspots`;
      bar.removeAttribute('aria-label'); // its visible words are its name
    }
    const badge = $('quality-badge');
    const urgent = on ? Object.values(state.files ?? {}).flatMap((f) => f.issues).filter((i) => i.new && (i.type === 'bug' || i.type === 'vulnerability')).length : 0;
    badge.hidden = !urgent;
    badge.textContent = urgent;
    for (const card of editors()) paint(card);
    onFiles(on ? state.files ?? {} : {});
    for (const fn of listeners) fn(state, rules);
  }

  api.onQuality((next) => {
    // While the files are read only the progress arrives: what was shown stays.
    state = next.partial && state.overall ? { ...state, scanning: next.scanning } : next;
    if (!next.on) sent.clear();
    draw();
  });
  api.qualityRules().then((r) => { rules = r; draw(); }).catch(() => {});

  async function toggle() {
    if (state.on) return api.qualityStop();
    if (!trusted()) return report('Trust this folder to use this');
    state = { on: true, scanning: { done: 0, total: 0 }, overall: null, fresh: null, gate: { status: 'none', conditions: [] }, files: {}, notes: [], syntax: [], duplicates: [] };
    draw();
    try {
      await api.qualityStart();
      for (const card of editors()) if (card.dirty) send(card);
    } catch (err) {
      state = { on: false };
      draw();
      report(err.message.replace(/^.*?Error: /, ''));
    }
  }

  $('quality-window').addEventListener('click', () => $('show-quality').click());
  $('quality-rescan').addEventListener('click', () => api.qualityRescan());
  $('quality-stop').addEventListener('click', () => api.qualityStop());
  $('quality-export').addEventListener('click', () => saveReport('html'));
  $('quality-status').addEventListener('click', () => $('show-quality').click());
  draw();

  return {
    // For the window: it hears about every change, and can act on issues.
    subscribe: (fn) => { listeners.add(fn); fn(state, rules); return () => listeners.delete(fn); },
    resolve,
    reopen,
    report: saveReport,
    copy: (text) => api.copyText(text).then(() => report('Copied')),
    confirm: (message) => confirmBox(message, { ok: 'Reopen', danger: true }),
    startTests: onStartTests,
    runIntegration: onRunIntegration,
    pick: onPick,
    attach,
    toggle,
    rescan: () => state.on && api.qualityRescan(),
    exportReport: () => saveReport('html'),
    auto: () => settings()['quality.enabled'] && settings()['quality.autoStart'] && trusted() && !state.on && toggle(),
    reset: () => { state = { on: false }; sent.clear(); draw(); },
  };
}
