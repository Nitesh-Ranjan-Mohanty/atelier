// Quality as a window on the canvas: where the project stands, the issues behind each number, what
// the team decided about them, how it is changing, and the rules and gate that judge it.
import { codicon } from './icons.mjs';
import { SEVERITY_ORDER, TYPES, TYPE_ORDER, minutes } from './quality.mjs';
import { reasonLabel } from './quality-dialog.mjs';
import { createTestsTab, newView } from './tests-tab.mjs';
import { barChart, lineChart, pointTable, sparkline, TYPE_COLOR } from './quality-charts.mjs';

const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (/^(?:aria-|data-)/.test(k) || k === 'role') n.setAttribute(k, v); else n[k] = v; }
  n.append(...kids);
  return n;
};
const base = (file) => file.slice(file.lastIndexOf('/') + 1);
const dirOf = (file) => (file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '');
const compact = (n) => (n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const n0 = (n) => (n ?? 0).toLocaleString('en');
const percent = (v) => (v === null || v === undefined ? '–' : `${v.toFixed(1)}%`);
const when = (iso) => (iso ? new Date(iso).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' }) : '');
const SEVERITY_LABEL = { blocker: 'Blocker', critical: 'Critical', major: 'Major', minor: 'Minor', info: 'Info' };
const TYPE_LABEL = { bug: 'Bug', vulnerability: 'Vulnerability', hotspot: 'Security hotspot', smell: 'Code smell' };
const TYPE_ICON = Object.fromEntries(TYPES.map(([type, , icon]) => [type, icon]));
const TABS = [['overview', 'Overview'], ['issues', 'Issues'], ['hotspots', 'Hotspots'], ['measures', 'Measures'], ['duplications', 'Duplications'], ['trends', 'Trends'], ['rules', 'Rules & gate'], ['decisions', 'Decisions'], ['tests', 'Tests']];
const LANG = { js: 'JavaScript / TypeScript', go: 'Go', python: 'Python', sql: 'SQL', shell: 'Shell', docker: 'Dockerfile', css: 'CSS', config: 'Config' };

export function qualityTool(body, { api, quality, tests }, args = {}) {
  let state = { on: false };
  let rules = {};
  let progress = null;
  let tab = TABS.some(([id]) => id === args?.tab) ? args.tab : 'overview';
  let scope = null; // chosen by the person, else new code when there is some
  let mounted = { update() {} };
  const view = { q: '', types: new Set(), severity: null, lang: null, rule: null, sort: 'severity', group: 'file', status: 'open', shown: 150 };
  let selected = null;
  const chosen = new Set();

  const root = el('div', { className: 'qw' });
  body.append(root);
  const head = el('div', { className: 'qw-head' });
  const tabs = el('div', { className: 'qw-tabs', role: 'tablist', 'aria-label': 'Quality' });
  const pane = el('div', { className: 'qw-pane' });
  const banner = el('div', { className: 'qw-banner', role: 'status' });
  root.append(head, banner, tabs, pane);

  // ---- data ----
  const hasNew = () => !!state.base && !!state.fresh?.ncloc;
  const where = () => scope ?? (hasNew() ? 'new' : 'all');
  const metrics = () => (where() === 'new' ? state.fresh : state.overall);
  const issues = () => Object.entries(state.files ?? {}).flatMap(([file, f]) => f.issues.filter((i) => where() === 'all' || i.new).map((i) => ({ ...i, file, lang: f.lang })));
  const decided = () => (state.decisions ?? []).map((d) => ({ ...d, type: rules[d.rule]?.type ?? 'smell', severity: rules[d.rule]?.severity ?? 'minor', effort: rules[d.rule]?.effort ?? 0, col: 0, lang: state.files?.[d.file]?.lang, resolved: true }));
  const history = () => state.history ?? [];
  const count = (list, key) => { const m = new Map(); for (const i of list) m.set(i[key], (m.get(i[key]) ?? 0) + 1); return m; };
  const rank = (i) => TYPE_ORDER[i.type] * 10 + SEVERITY_ORDER.indexOf(i.severity);

  // What changed since the previous commit that was analyzed with the same rules.
  function before() {
    const h = history();
    const last = h.at(-1);
    return last ? [...h].reverse().find((p) => p.rev !== last.rev && p.profile === last.profile) ?? null : null;
  }
  function delta(now, then, { goodDown = true, unit = '' } = {}) {
    if (then === null || then === undefined || now === null || now === undefined) return null;
    const d = Math.round((now - then) * 10) / 10;
    if (!d) return el('small', { className: 'qw-delta same', textContent: 'No change since the last commit' });
    const better = goodDown ? d < 0 : d > 0;
    return el('small', { className: `qw-delta ${better ? 'better' : 'worse'}` }, codicon(d < 0 ? 'arrow-down' : 'arrow-up'), `${d > 0 ? '+' : '−'}${Math.abs(d).toLocaleString('en')}${unit} since the last commit`);
  }

  // ---- pieces ----
  const badge = (letter, label) => el('span', { className: `qw-rate r-${letter}`, textContent: letter, title: label ?? `Rating ${letter}` });
  const chip = (text, className = '') => el('span', { className: `qw-chip ${className}`, textContent: text });
  const typeMark = (type) => el('i', { className: `qw-type-mark ${type}`, title: TYPE_LABEL[type] }, codicon(TYPE_ICON[type]));
  const button = (text, run, props = {}) => { const b = el('button', { type: 'button', textContent: text, ...props }); b.addEventListener('click', run); return b; };
  const iconButton = (icon, title, run) => { const b = el('button', { type: 'button', title, className: 'qw-icon' }, codicon(icon)); b.setAttribute('aria-label', title); b.addEventListener('click', run); return b; };
  const empty = (title, text) => el('div', { className: 'qw-empty' }, el('strong', { textContent: title }), el('p', { textContent: text }));
  const field = (label, control, hint) => el('label', { className: 'qw-field' }, el('span', {}, label, hint ? el('small', { textContent: hint }) : ''), control);

  // A menu of report formats, as a plain list that closes when anything else is used.
  function reportsMenu() {
    const wrap = el('div', { className: 'qw-menu-wrap' });
    const menu = el('div', { className: 'qw-menu', role: 'menu', hidden: true });
    const open = button('Report', () => { menu.hidden = !menu.hidden; }, { className: 'qw-btn', ariaHasPopup: 'menu' });
    open.prepend(codicon('export'));
    for (const [format, name, hint] of [['html', 'Summary page', 'To read, print or send'], ['csv', 'Spreadsheet', 'Every issue, as CSV'], ['sarif', 'SARIF', 'For CI and code-scanning tools']]) {
      const item = el('button', { type: 'button', role: 'menuitem' }, el('strong', { textContent: name }), el('small', { textContent: hint }));
      item.addEventListener('click', () => { menu.hidden = true; quality.report(format); });
      menu.append(item);
    }
    const close = (e) => { if (!wrap.contains(e.target)) menu.hidden = true; };
    root.addEventListener('pointerdown', close);
    menu.addEventListener('keydown', (e) => { if (e.key === 'Escape') { menu.hidden = true; open.focus(); } });
    wrap.append(open, menu);
    return wrap;
  }

  // ---- header ----
  function drawHead() {
    head.replaceChildren();
    const title = el('div', { className: 'qw-title' }, el('h2', { textContent: 'Quality' }));
    if (state.on && state.revision) {
      const r = state.revision;
      title.append(...[r.branch && el('span', { className: 'qw-meta' }, codicon('git-branch'), r.branch), r.rev && el('span', { className: 'qw-meta' }, codicon('git-commit'), r.rev.slice(0, 7)), state.finished && el('span', { className: 'qw-meta', title: `Analyzed ${when(state.finished)}` }, codicon('history'), new Date(state.finished).toLocaleTimeString('en', { timeStyle: 'short' }))].filter(Boolean));
    }
    head.append(title);
    if (!state.on) return;
    const seg = el('div', { className: 'qw-seg', role: 'group', 'aria-label': 'What to show' });
    for (const [value, label, hint] of [['new', 'New code', state.base ? state.base.label : 'Needs a git repository with a commit'], ['all', 'Overall', 'The whole project']]) {
      const b = el('button', { type: 'button', textContent: label, className: where() === value ? 'on' : '', title: hint, disabled: value === 'new' && !state.base });
      b.setAttribute('aria-pressed', String(where() === value));
      b.addEventListener('click', () => { scope = value; selected = null; chosen.clear(); view.shown = 150; refresh(); });
      seg.append(b);
    }
    const again = iconButton('refresh', 'Analyze again', () => api.qualityRescan());
    again.disabled = !!state.scanning;
    head.append(seg, el('span', { className: 'spacer' }), reportsMenu(), again, iconButton('debug-stop', 'Stop analyzing', () => api.qualityStop()));
  }

  function drawBanner() {
    banner.replaceChildren();
    banner.hidden = true;
    if (!state.on) return;
    const bits = [];
    if (state.scanning || progress) {
      const p = progress ?? state.scanning;
      bits.push(el('div', { className: 'qw-progress' }, el('span', { textContent: p.total ? `Analyzing… ${n0(p.done)} of ${n0(p.total)} files` : 'Analyzing…' }), el('i', {}, el('b', { style: `width:${p.total ? Math.round((p.done / p.total) * 100) : 5}%` }))));
    }
    // The scope note says what is being followed; the rest are things that limit the results.
    for (const n of state.notes ?? []) { const info = /^The scope follows/.test(n); bits.push(el('p', { className: `qw-note${info ? '' : ' warn'}` }, codicon(info ? 'info' : 'warning'), n)); }
    if (state.truncated) bits.push(el('p', { className: 'qw-note warn' }, codicon('warning'), 'There are more issues than can be shown here. The worst are listed; the counts, the gate and the reports include all of them.'));
    if (state.syntax?.length) {
      const d = el('details', { className: 'qw-syntax' }, el('summary', {}, codicon('info'), `${state.syntax.length} file${state.syntax.length === 1 ? '' : 's'} could not be parsed, so ${state.syntax.length === 1 ? 'its results are' : 'their results are'} from before`));
      for (const s of state.syntax) d.append(el('p', { textContent: `${s.file}: ${s.message}` }));
      bits.push(d);
    }
    if (bits.length) { banner.hidden = false; banner.append(...bits); }
  }

  function drawTabs() {
    const open = issues().length;
    const hot = issues().filter((i) => i.type === 'hotspot').length;
    const t = tests.current();
    const labels = { issues: open, hotspots: hot, duplications: state.duplicateCount, decisions: state.decisions?.length, tests: t.on ? (t.summary?.fail ?? 0) + (t.summary?.errors ?? 0) : 0 };
    tabs.replaceChildren(...TABS.map(([id, name]) => {
      const b = el('button', { type: 'button', role: 'tab', className: tab === id ? 'on' : '' }, name, labels[id] ? el('em', { textContent: compact(labels[id]) }) : '');
      b.setAttribute('aria-selected', String(tab === id));
      b.tabIndex = tab === id ? 0 : -1;
      b.addEventListener('click', () => go(id));
      return b;
    }));
  }
  tabs.addEventListener('keydown', (e) => {
    const at = TABS.findIndex(([id]) => id === tab);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: TABS.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    go(TABS[(to + TABS.length) % TABS.length][0]);
    tabs.querySelector('[aria-selected=true]').focus();
  });

  // ---- overview ----
  const age = (ms) => { const m = Math.max(0, Math.round((Date.now() - ms) / 60000)); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };

  // Where the coverage figure comes from: what live tests measured and what other test runs left behind.
  function coverageSources() {
    const src = state.sources;
    const card = el('section', { className: 'qw-card qw-sources' }, el('div', { className: 'qw-card-head' }, el('h3', { textContent: 'Coverage sources' })));
    if (!src) {
      card.append(el('p', { className: 'qw-sub', textContent: 'No coverage yet. Start live tests, or run the project’s tests so they write a coverage report; Atelier reads the usual files (Go profiles, lcov, Istanbul, Cobertura, JaCoCo).' }));
      return card;
    }
    const tiers = el('ul', { className: 'qw-conds' });
    for (const [key, name] of [['unit', 'Unit tests'], ['integration', 'Integration tests']]) {
      const t = src.tiers[key];
      tiers.append(el('li', { className: t.ran ? 'good' : 'unknown' }, codicon(t.ran ? 'check' : 'circle-large-outline'), el('span', { textContent: name }),
        el('b', { textContent: t.ran && t.lines ? `${((t.hit / t.lines) * 100).toFixed(1)}%` : 'not run' }),
        el('em', { textContent: key === 'integration' && src.stale.length ? `${src.stale.length} out of date` : t.ran ? `${t.hit} of ${t.lines} lines` : '' })));
    }
    card.append(tiers);
    if (src.integration) {
      card.append(button(src.running ? 'Integration tests running…' : 'Run integration tests', () => quality.runIntegration(), { className: 'qw-link', disabled: !!src.running, title: 'They run the project’s code and may use databases or containers, so they only run when you ask' }));
    } else if (!src.liveOn) {
      card.append(button('Start live tests to find integration tests', () => quality.startTests(), { className: 'qw-link' }));
    }
    if (src.reports.length) {
      const list = el('ul', { className: 'qw-reports' });
      for (const r of src.reports) {
        const note = r.error ? r.error : `${r.format}, ${r.tier}, ${r.files} file${r.files === 1 ? '' : 's'}${r.changed ? `, ${r.changed} edited since` : ''}${r.mtime ? `, written ${age(r.mtime)}` : ''}`;
        list.append(el('li', { className: r.error ? 'bad' : '', title: r.changed ? 'Files edited after the report was written are left out, because their line numbers may have moved' : '' }, el('code', { textContent: r.path }), el('span', { textContent: ` ${note}` })));
      }
      card.append(el('small', { className: 'qw-sub', textContent: 'Reports found' }), list);
    }
    return card;
  }

  function overview() {
    const wrap = el('div', { className: 'qw-overview' });
    const m = metrics();
    if (!m) { wrap.append(empty('Analyzing…', 'The first results appear here as soon as the files are read.')); return { node: wrap, update: () => { if (metrics()) go('overview'); } }; }
    const g = state.gate;
    const prev = before();
    const verdict = { ok: ['pass', 'Quality gate passed'], fail: ['error', 'Quality gate failed'], warn: ['warning', 'Quality gate passed, coverage not measured'], none: ['circle-slash', 'No new code to judge'] }[g.status];
    const gate = el('section', { className: `qw-card qw-gate ${g.status}` }, el('div', { className: 'qw-card-head' }, codicon(verdict[0]), el('div', {}, el('h3', { textContent: verdict[1] }),
      el('small', { textContent: state.base ? `New code: ${state.base.label}, ${state.base.files} file${state.base.files === 1 ? '' : 's'} changed` : 'New code needs a git repository with a commit' }))));
    const list = el('ul', { className: 'qw-conds' });
    for (const c of g.conditions) {
      const li = el('li', { className: c.ok === false ? 'bad' : c.ok === null ? 'unknown' : 'good' }, codicon(c.ok === false ? 'close' : c.ok === null ? 'question' : 'check'),
        el('span', { textContent: c.label }), el('b', { textContent: c.display }), el('em', { textContent: c.ok === false ? 'Not met' : c.ok === null ? '' : 'Met' }));
      if (c.id === 'coverage' && c.ok === null) li.append(button('Start live tests', () => quality.startTests(), { className: 'qw-link' }));
      list.append(li);
    }
    if (g.conditions.length) gate.append(list);
    wrap.append(gate);

    const rating = (name, letter, open, noun, plural, key) => {
      const card = el('section', { className: 'qw-card qw-rating' }, el('div', { className: 'qw-card-head' }, el('h3', { textContent: name }), badge(letter, `${name} rating ${letter}`)),
        el('div', { className: 'qw-big' }, el('strong', { textContent: n0(open) }), el('span', { textContent: ` open ${open === 1 ? noun : plural}` })));
      const d = where() === 'all' && prev ? delta(open, prev[key]) : null;
      if (d) card.append(d);
      return card;
    };
    wrap.append(el('div', { className: 'qw-row3' },
      rating('Security', m.security, m.vulnerabilities, 'vulnerability', 'vulnerabilities', 'vulnerabilities'),
      rating('Reliability', m.reliability, m.bugs, 'bug', 'bugs', 'bugs'),
      rating('Maintainability', m.maintainability, m.smells, 'code smell', 'code smells', 'smells')));
    wrap.lastChild.lastChild.append(el('small', { className: 'qw-sub', textContent: `Technical debt ${minutes(m.debt)} · ${(m.debtRatio * 100).toFixed(1)}% of the cost to write this code` }));

    const stat = (name, value, sub, spark) => el('section', { className: 'qw-card qw-stat' }, el('h3', { textContent: name }), el('div', { className: 'qw-big' }, el('strong', { textContent: value })), spark ?? '', el('small', { className: 'qw-sub', textContent: sub }));
    const h = history();
    const hot = state.decisions?.filter((d) => rules[d.rule]?.type === 'hotspot' && d.found && d.reason === 'safe').length ?? 0;
    wrap.append(el('div', { className: 'qw-row4' },
      stat('Coverage', percent(m.coverage), m.coverage == null ? (state.unmeasured ? 'Some new files are not in the test results' : 'Start live tests to measure it') : where() === 'new' ? 'On new code' : 'Lines run by tests', sparkline(h.map((p) => p.coverage), { label: 'Coverage over recent analyses' })),
      stat('Duplications', percent(m.duplication), `on ${compact(m.ncloc)} lines`, sparkline(h.map((p) => p.duplication), { label: 'Duplication over recent analyses' })),
      stat('Security hotspots', n0(m.hotspots), hot ? `to review · ${hot} reviewed` : 'to review', sparkline(h.map((p) => p.hotspots), { label: 'Hotspots over recent analyses', color: TYPE_COLOR.hotspot })),
      stat('Accepted issues', n0(state.ignored), 'Resolved with a reason', '')));

    wrap.append(coverageSources());

    const all = issues();
    const byRule = [...count(all, 'rule')].sort((a, b) => b[1] - a[1]).slice(0, 8);
    const byFile = [...count(all, 'file')].sort((a, b) => b[1] - a[1]).slice(0, 8);
    const types = count(all, 'type');
    const jump = (patch) => () => { Object.assign(view, { types: new Set(), severity: null, lang: null, rule: null, q: '', status: 'open' }, patch); go('issues'); };
    wrap.append(el('div', { className: 'qw-row3' },
      el('section', { className: 'qw-card' }, el('h3', { textContent: 'Issues by type' }), barChart(TYPES.map(([type, label]) => ({ label, value: types.get(type) ?? 0, color: TYPE_COLOR[type], run: jump({ types: new Set([type]) }) })), { label: 'Issues by type' })),
      el('section', { className: 'qw-card' }, el('h3', { textContent: 'Rules with the most issues' }), barChart(byRule.map(([id, v]) => ({ label: rules[id]?.name ?? id, value: v, color: TYPE_COLOR[rules[id]?.type ?? 'smell'], hint: id, run: jump({ rule: id }) })), { label: 'Issues by rule' })),
      el('section', { className: 'qw-card' }, el('h3', { textContent: 'Files with the most issues' }), barChart(byFile.map(([file, v]) => ({ label: base(file), value: v, color: '#338ced', hint: file, run: jump({ q: file }) })), { label: 'Issues by file' }))));
    return { node: wrap, update: () => go('overview') };
  }

  // ---- issues and hotspots ----
  const sorters = {
    severity: (a, b) => rank(a) - rank(b) || a.file.localeCompare(b.file) || a.line - b.line,
    effort: (a, b) => b.effort - a.effort || rank(a) - rank(b),
    file: (a, b) => a.file.localeCompare(b.file) || a.line - b.line,
    rule: (a, b) => (rules[a.rule]?.name ?? a.rule).localeCompare(rules[b.rule]?.name ?? b.rule) || a.file.localeCompare(b.file),
  };
  const matches = (i, fixed) => {
    if (fixed && !fixed.includes(i.type)) return false;
    if (view.types.size && !view.types.has(i.type)) return false;
    if (view.severity && i.severity !== view.severity) return false;
    if (view.lang && i.lang !== view.lang) return false;
    if (view.rule && i.rule !== view.rule) return false;
    const q = view.q.trim().toLowerCase();
    return !q || `${i.message} ${i.file} ${i.rule} ${rules[i.rule]?.name ?? ''}`.toLowerCase().includes(q);
  };

  const sources = new Map(); // file -> { lines, blame }
  async function code(file) {
    if (sources.has(file)) return sources.get(file);
    const found = { lines: null, blame: null };
    sources.set(file, found);
    if (sources.size > 30) sources.delete(sources.keys().next().value);
    try {
      const { text } = await api.read(file);
      found.lines = text.split('\n');
      found.blame = await api.git('blame', file, text).catch(() => null);
    } catch { /* a file that cannot be read has no preview */ }
    return found;
  }

  function ticket(i) {
    const m = rules[i.rule] ?? { name: i.rule, why: '', fix: '' };
    return [`${TYPE_LABEL[i.type]}: ${m.name}`, `${i.file}:${i.line}`, '', i.message, '', `Why: ${m.why}`, `Fix: ${m.fix}`, '', `${SEVERITY_LABEL[i.severity]} · about ${minutes(m.effort || 0)} · rule ${i.rule}`].join('\n');
  }

  function detail(host, list) {
    host.replaceChildren();
    const i = list.find((x) => x.fp === selected);
    if (!i) { host.append(empty('Select an issue', 'See the code, why it matters and how to fix it.')); return; }
    const m = rules[i.rule] ?? { name: i.rule, why: '', fix: '', effort: 0 };
    host.append(el('h3', { textContent: m.name }), el('div', { className: 'qw-chips' }, chip(TYPE_LABEL[i.type], `t-${i.type}`), chip(SEVERITY_LABEL[i.severity], `s-${i.severity}`), chip(`~${minutes(m.effort || 0)}`), chip(i.rule, 'mono'), i.new ? chip('New code', 'new') : ''));
    const loc = el('button', { type: 'button', className: 'qw-loc', title: 'Open in the editor' }, codicon('go-to-file'), `${i.file}:${i.line}`);
    loc.addEventListener('click', () => quality.pick(i.file, i.line));
    host.append(loc, el('p', { className: 'qw-msg', textContent: i.message }));
    if (i.resolved) {
      host.append(el('div', { className: 'qw-decision' }, codicon('check'), el('div', {}, el('strong', { textContent: reasonLabel(i.reason) }), i.comment ? el('p', { textContent: i.comment }) : '', el('small', { textContent: `${i.user}, ${when(i.time)}${i.found ? '' : ' · the code has changed since'}` }))));
    }
    const snip = el('div', { className: 'qw-snippet' });
    const blame = el('p', { className: 'qw-blame' });
    host.append(snip, blame);
    code(i.file).then((s) => {
      if (selected !== i.fp || !s.lines) return;
      const from = Math.max(1, i.line - 4);
      const pre = el('pre', { className: 'qw-code' });
      s.lines.slice(from - 1, i.line + 4).forEach((text, k) => {
        const n = from + k;
        const row = el('div', { className: n === i.line ? 'hit' : '' }, el('span', { textContent: String(n) }));
        if (n === i.line && i.endCol !== undefined && i.endCol > i.col) row.append(text.slice(0, i.col), el('mark', { textContent: text.slice(i.col, i.endCol) }), text.slice(i.endCol));
        else row.append(text || ' ');
        pre.append(row);
      });
      snip.replaceChildren(pre);
      const c = s.blame?.commits?.[s.blame.lines?.[i.line - 1]];
      if (c?.author) blame.append(codicon('account'), `Last changed by ${c.author}${c.time ? `, ${new Date(c.time).toLocaleDateString('en', { dateStyle: 'medium' })}` : ''}${c.subject ? `: ${c.subject}` : ''}`);
    });
    host.append(el('h4', { textContent: 'Why is this an issue?' }), el('p', { textContent: m.why }), el('h4', { textContent: 'How can I fix it?' }), el('p', { textContent: m.fix }));
    const actions = el('div', { className: 'qw-actions' }, button('Open in editor', () => quality.pick(i.file, i.line)));
    actions.append(i.resolved ? button('Reopen', () => quality.reopen([i.fp])) : button(i.type === 'hotspot' ? 'Review…' : 'Resolve…', () => quality.resolve([i])), button('Copy as ticket text', () => quality.copy(ticket(i))));
    host.append(actions);
  }

  // The issue list is shared by the Issues and Hotspots tabs.
  function browser(fixed) {
    const wrap = el('div', { className: 'qw-browser' });
    const tools = el('div', { className: 'qw-tools' });
    const search = el('input', { type: 'search', placeholder: 'Search issues, files and rules', value: view.q, className: 'qw-search' });
    search.setAttribute('aria-label', 'Search issues');
    search.addEventListener('input', () => { view.q = search.value; view.shown = 150; draw(); });
    const pick = (label, options, get, set) => {
      const s = el('select', {}, ...options.map(([v, t]) => el('option', { value: v, textContent: t })));
      s.value = get();
      s.setAttribute('aria-label', label);
      s.addEventListener('change', () => { set(s.value); view.shown = 150; draw(); });
      return el('label', { className: 'qw-pick' }, el('span', { textContent: label }), s);
    };
    const status = el('div', { className: 'qw-seg small', role: 'group', 'aria-label': 'Status' });
    for (const [v, t] of [['open', fixed ? 'To review' : 'Open'], ['resolved', fixed ? 'Reviewed' : 'Resolved']]) {
      const b = el('button', { type: 'button', textContent: t, className: view.status === v ? 'on' : '' });
      b.setAttribute('aria-pressed', String(view.status === v));
      b.addEventListener('click', () => { view.status = v; chosen.clear(); selected = null; view.shown = 150; status.querySelectorAll('button').forEach((x) => { x.className = x === b ? 'on' : ''; x.setAttribute('aria-pressed', String(x === b)); }); draw(); });
      status.append(b);
    }
    tools.append(search, status, pick('Sort', [['severity', 'Severity'], ['effort', 'Effort'], ['file', 'File'], ['rule', 'Rule']], () => view.sort, (v) => { view.sort = v; }),
      pick('Group', [['file', 'By file'], ['rule', 'By rule'], ['none', 'No grouping']], () => view.group, (v) => { view.group = v; }));
    const bulk = el('div', { className: 'qw-bulk', hidden: true });
    const facets = el('div', { className: 'qw-facets' });
    const listHost = el('div', { className: 'qw-list' });
    const detailHost = el('div', { className: 'qw-detail' });
    const main = el('div', { className: 'qw-issues' }, bulk, listHost);
    wrap.append(tools, el('div', { className: 'qw-split' }, facets, main, detailHost));

    let visible = [];
    function facetGroup(title, rows) {
      return el('section', { className: 'qw-facet' }, el('h4', { textContent: title }), ...rows);
    }
    function facetRow(label, n, on, toggle, lead) {
      const b = el('button', { type: 'button', className: on ? 'on' : '' }, lead ?? '', el('span', { textContent: label, title: label }), el('em', { textContent: n0(n) }));
      b.setAttribute('aria-pressed', String(on));
      b.addEventListener('click', () => { toggle(); selected = null; view.shown = 150; draw(); });
      return b;
    }
    function draw() {
      const open = view.status === 'open';
      // Decisions belong to the project, so they are listed whatever is shown above.
      const pool = (open ? issues() : decided()).filter((i) => !fixed || fixed.includes(i.type));
      const scoped = pool.filter((i) => matches(i, fixed));
      visible = scoped.sort(sorters[view.sort]);
      if (selected && !visible.some((i) => i.fp === selected)) selected = null;
      const t = count(pool, 'type');
      const s = count(pool, 'severity');
      const l = count(pool, 'lang');
      const r = [...count(pool.filter((i) => (!view.severity || i.severity === view.severity) && (!view.types.size || view.types.has(i.type))), 'rule')].sort((a, b) => b[1] - a[1]).slice(0, 14);
      facets.replaceChildren(
        ...(fixed ? [] : [facetGroup('Type', TYPES.map(([type, label]) => facetRow(label, t.get(type) ?? 0, view.types.has(type), () => { view.types.has(type) ? view.types.delete(type) : view.types.add(type); }, typeMark(type))))]),
        facetGroup('Severity', SEVERITY_ORDER.map((v) => facetRow(SEVERITY_LABEL[v], s.get(v) ?? 0, view.severity === v, () => { view.severity = view.severity === v ? null : v; }))),
        facetGroup('Language', [...l].filter(([k]) => k).sort((a, b) => b[1] - a[1]).map(([k, n]) => facetRow(LANG[k] ?? k, n, view.lang === k, () => { view.lang = view.lang === k ? null : k; }))),
        facetGroup('Rule', r.map(([id, n]) => facetRow(rules[id]?.name ?? id, n, view.rule === id, () => { view.rule = view.rule === id ? null : id; }))));

      listHost.replaceChildren();
      if (!visible.length) listHost.append(empty(pool.length ? 'No issues match' : open ? (where() === 'new' ? 'No issues in new code' : 'No issues found') : 'Nothing resolved yet', pool.length ? 'Clear a filter to see more.' : open ? 'The analysis found nothing to report here.' : 'Resolved issues, and the reasons, appear here.'));
      const groups = new Map();
      for (const i of visible.slice(0, view.shown)) {
        const key = view.group === 'file' ? i.file : view.group === 'rule' ? (rules[i.rule]?.name ?? i.rule) : '';
        groups.set(key, [...(groups.get(key) ?? []), i]);
      }
      for (const [key, items] of groups) {
        const section = el('section', { className: 'qw-group' });
        if (key) {
          const h = el('button', { type: 'button', className: 'qw-group-head', title: key }, codicon('chevron-down'), el('strong', { textContent: view.group === 'file' ? base(key) : key }), view.group === 'file' ? el('small', { textContent: dirOf(key) }) : '', el('em', { textContent: String(items.length) }));
          let folded = false;
          h.addEventListener('click', () => { folded = !folded; section.classList.toggle('folded', folded); h.firstChild.className = `codicon codicon-chevron-${folded ? 'right' : 'down'}`; });
          section.append(h);
        }
        for (const i of items) {
          const check = el('input', { type: 'checkbox', checked: chosen.has(i.fp) });
          check.setAttribute('aria-label', `Select: ${i.message}`);
          check.addEventListener('change', () => { check.checked ? chosen.add(i.fp) : chosen.delete(i.fp); drawBulk(); });
          // The issue is a native button, so it is reachable and named without any extra roles.
          const main = el('button', { type: 'button', className: 'qw-issue-main', 'data-fp': i.fp },
            el('span', { className: 'qw-issue-text' }, el('span', { textContent: i.message }), el('small', { textContent: view.group === 'file' ? `L${i.line} · ${rules[i.rule]?.name ?? i.rule}` : `${base(i.file)}:${i.line}` })),
            i.resolved ? chip(reasonLabel(i.reason), 'quiet') : chip(SEVERITY_LABEL[i.severity], `s-${i.severity}`), el('small', { className: 'qw-effort', textContent: i.effort ? minutes(i.effort) : '' }));
          main.setAttribute('aria-current', String(selected === i.fp));
          main.addEventListener('click', () => select(i.fp));
          main.addEventListener('dblclick', () => quality.pick(i.file, i.line));
          section.append(el('div', { className: `qw-issue ${selected === i.fp ? 'selected' : ''}` }, check, typeMark(i.type), main));
        }
        listHost.append(section);
      }
      if (visible.length > view.shown) listHost.append(button(`Show more (${n0(visible.length - view.shown)})`, () => { view.shown += 200; draw(); }, { className: 'qw-link' }));
      drawBulk();
      detail(detailHost, visible);
    }
    function drawBulk() {
      const picked = visible.filter((i) => chosen.has(i.fp));
      bulk.hidden = !picked.length && !visible.length;
      bulk.replaceChildren();
      const all = el('input', { type: 'checkbox', checked: picked.length > 0 && picked.length === visible.length });
      all.setAttribute('aria-label', 'Select all shown');
      all.indeterminate = picked.length > 0 && picked.length < visible.length;
      all.addEventListener('change', () => { for (const i of visible) all.checked ? chosen.add(i.fp) : chosen.delete(i.fp); draw(); });
      bulk.append(all, el('span', { textContent: picked.length ? `${n0(picked.length)} selected` : `${n0(visible.length)} ${visible.length === 1 ? 'issue' : 'issues'}` }));
      if (picked.length) {
        bulk.append(view.status === 'open' ? button(fixed ? 'Review selected…' : 'Resolve selected…', async () => { if (await quality.resolve(picked)) { chosen.clear(); } }, { className: 'qw-btn primary' }) : button('Reopen selected', async () => { await quality.reopen(picked.map((i) => i.fp)); chosen.clear(); }, { className: 'qw-btn' }), button('Clear', () => { chosen.clear(); draw(); }, { className: 'qw-link' }));
      }
    }
    // Selecting marks the row and shows the detail without redrawing the list, so focus stays put.
    function select(fp) {
      selected = fp;
      for (const b of listHost.querySelectorAll('.qw-issue-main')) {
        const on = b.dataset.fp === fp;
        b.parentElement.classList.toggle('selected', on);
        b.setAttribute('aria-current', String(on));
      }
      detail(detailHost, visible);
    }
    // Up and down move between issues, o opens the file, x ticks the row.
    listHost.addEventListener('keydown', (e) => {
      const here = e.target.closest?.('.qw-issue-main');
      if (!here) return;
      const all = [...listHost.querySelectorAll('.qw-issue-main')].filter((b) => b.offsetParent);
      const at = all.indexOf(here);
      const issue = visible.find((i) => i.fp === here.dataset.fp);
      const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
      if (to !== undefined) {
        e.preventDefault();
        const next = all[Math.max(0, Math.min(all.length - 1, to))];
        next.focus();
        select(next.dataset.fp);
      } else if (e.key === 'o' && issue) { e.preventDefault(); quality.pick(issue.file, issue.line); }
      else if (e.key === 'x') { e.preventDefault(); const box = here.parentElement.querySelector('input[type=checkbox]'); box.checked = !box.checked; box.dispatchEvent(new Event('change')); }
    });
    draw();
    return { node: wrap, update: draw };
  }

  function hotspots() {
    const meter = el('section', { className: 'qw-card qw-review' });
    const wrap = el('div', { className: 'qw-hot' }, meter);
    const inner = browser(['hotspot']);
    wrap.append(inner.node);
    const fill = () => {
      const open = issues().filter((i) => i.type === 'hotspot').length;
      const done = (state.decisions ?? []).filter((d) => rules[d.rule]?.type === 'hotspot' && d.found).length;
      const total = open + done;
      const pct = total ? Math.round((done / total) * 100) : 100;
      meter.replaceChildren(el('div', {}, el('h3', { textContent: 'Security hotspots reviewed' }), el('p', { className: 'qw-sub', textContent: 'A hotspot is code that is safe or not depending on how it is used. A person has to look.' })),
        el('div', { className: 'qw-meter', role: 'img', 'aria-label': `${pct}% reviewed` }, el('strong', { textContent: `${pct}%` }), el('i', {}, el('b', { style: `width:${pct}%` })), el('small', { textContent: `${n0(done)} of ${n0(total)} reviewed` })));
    };
    fill();
    return { node: wrap, update: () => { fill(); inner.update(); } };
  }

  // ---- measures ----
  const sortBy = { key: 'issues', dir: -1 };
  let measureQuery = '';
  let measureLang = '';
  function measures() {
    const wrap = el('div', { className: 'qw-measures' });
    const tools = el('div', { className: 'qw-tools' });
    const search = el('input', { type: 'search', className: 'qw-search', placeholder: 'Filter files', value: measureQuery });
    search.setAttribute('aria-label', 'Filter files');
    search.addEventListener('input', () => { measureQuery = search.value; draw(); });
    const lang = el('select', {}, el('option', { value: '', textContent: 'All languages' }));
    lang.setAttribute('aria-label', 'Language');
    lang.addEventListener('change', () => { measureLang = lang.value; draw(); });
    tools.append(search, lang);
    const host = el('div', { className: 'qw-table-wrap' });
    wrap.append(tools, host);
    // Short headings, with the full name on hover, so ten columns fit.
    const COLS = [['file', 'File', (r) => r.file, 'File'], ['lines', 'Lines', (r) => r.ncloc, 'Lines of code'], ['issues', 'Issues', (r) => r.issues, 'Open issues'], ['bugs', 'Bugs', (r) => r.bugs, 'Bugs'], ['vulns', 'Vulns', (r) => r.vulns, 'Vulnerabilities'], ['hotspots', 'Hotspots', (r) => r.hotspots, 'Security hotspots'], ['smells', 'Smells', (r) => r.smells, 'Code smells'],
      ['cog', 'Cogn.', (r) => r.cog ?? -1, 'Cognitive complexity of the file'], ['dup', 'Dup.', (r) => r.dup, 'Share of the file that is duplicated'], ['cov', 'Cov.', (r) => (r.cov === null ? -1 : r.cov), 'Share of lines run by tests']];
    function draw() {
      const langs = [...new Set(Object.values(state.files ?? {}).map((f) => f.lang).filter(Boolean))].sort();
      if (lang.options.length !== langs.length + 1) { lang.replaceChildren(el('option', { value: '', textContent: 'All languages' }), ...langs.map((l) => el('option', { value: l, textContent: LANG[l] ?? l }))); lang.value = measureLang; }
      const q = measureQuery.trim().toLowerCase();
      const rows = Object.entries(state.files ?? {}).map(([file, f]) => {
        const mine = f.issues.filter((i) => where() === 'all' || i.new);
        const of = (t) => mine.filter((i) => i.type === t).length;
        return { file, lang: f.lang, ncloc: f.ncloc, issues: mine.length, bugs: of('bug'), vulns: of('vulnerability'), hotspots: of('hotspot'), smells: of('smell'), cog: f.cog, dup: f.ncloc ? (f.dupn / f.ncloc) * 100 : 0, cov: f.cov && f.cov[1] ? (f.cov[0] / f.cov[1]) * 100 : null };
      }).filter((r) => (!q || r.file.toLowerCase().includes(q)) && (!measureLang || r.lang === measureLang) && r.ncloc > 0);
      const col = COLS.find(([k]) => k === sortBy.key);
      rows.sort((a, b) => (typeof col[2](a) === 'string' ? col[2](a).localeCompare(col[2](b)) : col[2](a) - col[2](b)) * sortBy.dir || a.file.localeCompare(b.file));
      const table = el('table', { className: 'qw-table' });
      table.append(el('thead', {}, el('tr', {}, ...COLS.map(([k, label, , full]) => {
        const th = el('th', { scope: 'col', className: k === 'file' ? '' : 'num', title: full });
        th.setAttribute('aria-sort', sortBy.key === k ? (sortBy.dir > 0 ? 'ascending' : 'descending') : 'none');
        const b = el('button', { type: 'button', textContent: label + (sortBy.key === k ? (sortBy.dir > 0 ? ' ↑' : ' ↓') : '') });
        b.addEventListener('click', () => { sortBy.dir = sortBy.key === k ? -sortBy.dir : k === 'file' ? 1 : -1; sortBy.key = k; draw(); });
        th.append(b);
        return th;
      }))));
      const tbody = el('tbody');
      for (const r of rows.slice(0, 400)) {
        const tr = el('tr', { tabIndex: 0 }, el('td', { title: r.file }, el('strong', { textContent: base(r.file) }), el('small', { textContent: dirOf(r.file) })),
          ...[r.ncloc, r.issues, r.bugs, r.vulns, r.hotspots, r.smells].map((v) => el('td', { className: 'num', textContent: n0(v) })), el('td', { className: 'num', textContent: r.cog === null ? '–' : String(r.cog) }), el('td', { className: 'num', textContent: `${r.dup.toFixed(0)}%` }), el('td', { className: 'num', textContent: r.cov === null ? '–' : `${r.cov.toFixed(0)}%` }));
        tr.addEventListener('click', () => quality.pick(r.file, 1));
        tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') quality.pick(r.file, 1); });
        tbody.append(tr);
      }
      table.append(tbody);
      host.replaceChildren(rows.length ? table : empty('No files', 'No analyzed file matches.'), ...(rows.length > 400 ? [el('p', { className: 'qw-muted', textContent: `${n0(rows.length - 400)} more. Filter to narrow the list.` })] : []));
    }
    draw();
    return { node: wrap, update: draw };
  }

  // ---- duplications ----
  function duplications() {
    const wrap = el('div', { className: 'qw-dups' });
    function fill() {
      wrap.replaceChildren();
      const m = state.overall;
      wrap.append(el('section', { className: 'qw-card qw-inline' }, el('div', {}, el('h3', { textContent: 'Duplicated code' }), el('p', { className: 'qw-sub', textContent: 'Blocks of identical code in different places, ignoring spacing and comments.' })),
        el('div', { className: 'qw-big' }, el('strong', { textContent: percent(m?.duplication) }), el('span', { textContent: ` of ${compact(m?.ncloc ?? 0)} lines` })), sparkline(history().map((p) => p.duplication), { label: 'Duplication over recent analyses', width: 160 })));
      const list = state.duplicates ?? [];
      if (!list.length) { wrap.append(empty('No copied blocks', 'Nothing was found that is repeated in this project.')); return; }
      const table = el('table', { className: 'qw-table' }, el('thead', {}, el('tr', {}, ...['Lines', 'First copy', '', 'Second copy'].map((h) => el('th', { textContent: h })))));
      const tbody = el('tbody');
      for (const p of list.slice(0, 300)) {
        const side = (s) => { const b = el('button', { type: 'button', className: 'qw-loc', title: `${s.file} lines ${s.start}–${s.end}` }, `${s.file}:${s.start}–${s.end}`); b.addEventListener('click', () => quality.pick(s.file, s.start)); return el('td', {}, b); };
        tbody.append(el('tr', {}, el('td', { className: 'num', textContent: String(p.lines) }), side(p.a), el('td', { className: 'mid', textContent: '↔' }), side(p.b)));
      }
      table.append(tbody);
      wrap.append(table, ...(state.duplicateCount > 300 ? [el('p', { className: 'qw-muted', textContent: `Showing the 300 largest of ${n0(state.duplicateCount)}.` })] : []));
    }
    fill();
    return { node: wrap, update: fill };
  }

  // ---- trends ----
  let range = 90;
  let asTable = false;
  function trends() {
    const wrap = el('div', { className: 'qw-trends' });
    function fill() {
      wrap.replaceChildren();
      const all = history();
      const cutoff = range ? Date.now() - range * 86400000 : 0;
      const points = all.filter((p) => new Date(p.time).getTime() >= cutoff).map((p) => ({ ...p, t: new Date(p.time).getTime(), values: p }));
      const bar = el('div', { className: 'qw-tools' });
      const seg = el('div', { className: 'qw-seg small', role: 'group', 'aria-label': 'Time range' });
      for (const [days, label] of [[30, '30 days'], [90, '90 days'], [365, 'Year'], [0, 'All']]) {
        const b = el('button', { type: 'button', textContent: label, className: range === days ? 'on' : '' });
        b.setAttribute('aria-pressed', String(range === days));
        b.addEventListener('click', () => { range = days; fill(); });
        seg.append(b);
      }
      const toggle = el('label', { className: 'qw-switch' }, el('input', { type: 'checkbox', checked: asTable }), el('span', { textContent: 'Show as table' }));
      toggle.firstChild.addEventListener('change', () => { asTable = toggle.firstChild.checked; fill(); });
      bar.append(seg, el('span', { className: 'spacer' }), toggle);
      wrap.append(bar);
      if (points.length < 2) wrap.append(el('p', { className: 'qw-note' }, codicon('info'), points.length ? 'Only one analysis so far. A point is added for each commit, and each day, so trends build up as you work.' : 'No history yet. A point is added each time the analysis finishes.'));
      if (!points.length) return;
      const plain = (v) => n0(Math.round(v));
      const charts = [
        { title: 'Bugs and vulnerabilities', series: [{ key: 'bugs', name: 'Bugs', color: TYPE_COLOR.bug }, { key: 'vulnerabilities', name: 'Vulnerabilities', color: TYPE_COLOR.vulnerability }], format: plain, whole: true },
        { title: 'Security hotspots to review', series: [{ key: 'hotspots', name: 'Hotspots', color: TYPE_COLOR.hotspot }], format: plain, whole: true },
        { title: 'Code smells', series: [{ key: 'smells', name: 'Code smells', color: TYPE_COLOR.smell }], format: plain, whole: true },
        { title: 'Technical debt (hours)', series: [{ key: 'hours', name: 'Debt', color: TYPE_COLOR.smell }], format: (v) => `${(Math.round(v * 10) / 10).toLocaleString('en')} h`, derive: (p) => p.debt / 60 },
        { title: 'Coverage', series: [{ key: 'coverage', name: 'Coverage', color: '#338ced' }], format: (v) => `${Math.round(v)}%`, max: 100, reference: (() => { const c = state.gate?.conditions.find((x) => x.id === 'coverage'); return c?.limit ? { value: c.limit, label: `Target ${c.limit}%` } : null; })() },
        { title: 'Duplication', series: [{ key: 'duplication', name: 'Duplication', color: '#338ced' }], format: (v) => `${Math.round(v * 10) / 10}%` },
      ].map((c) => ({ ...c, points: c.derive ? points.map((p) => ({ ...p, values: { ...p, [c.series[0].key]: c.derive(p) } })) : points }));
      if (asTable) {
        const cols = [['Bugs', 'bugs', plain], ['Vulnerabilities', 'vulnerabilities', plain], ['Hotspots', 'hotspots', plain], ['Smells', 'smells', plain], ['Debt (min)', 'debt', plain], ['Coverage', 'coverage', percent], ['Duplication', 'duplication', percent], ['Lines', 'ncloc', plain], ['Gate', 'gate', (v) => v]].map(([name, key, format]) => ({ name, key, format }));
        wrap.append(pointTable(points, cols));
        return;
      }
      wrap.append(el('div', { className: 'qw-grid2' }, ...charts.map((c) => el('section', { className: 'qw-card' }, lineChart(c)))));
      wrap.append(el('p', { className: 'qw-muted', textContent: 'Each point is an analysis of a commit. A dashed line marks where the rules or exclusions changed, so a jump there is not the code getting better or worse.' }));
    }
    fill();
    return { node: wrap, update: fill };
  }

  // ---- rules and gate ----
  function rulesAndGate() {
    const wrap = el('div', { className: 'qw-rules' });
    const holder = el('p', { className: 'qw-muted', textContent: 'Loading…' });
    wrap.append(holder);
    let counts = new Map();
    const refreshCounts = () => { counts = count(issues(), 'rule'); for (const [id, n] of counts) { const c = wrap.querySelector(`[data-count="${id}"]`); if (c) c.textContent = n0(n); } };
    Promise.all([api.qualityConfig(), api.settings()]).then(([cfg, settings]) => {
      if (tab !== 'rules') return;
      const edits = { ...cfg.values };
      const locked = new Set(settings.locked);
      const off = new Set(edits['quality.disabledRules']);
      const severity = new Map((edits['quality.severities'] ?? []).map((x) => x.split('=')));
      const origin = (key) => {
        const s = cfg.source[key];
        return s === 'policy' ? el('span', { className: 'qw-source policy', title: 'Set by your organisation and cannot be changed here' }, codicon('lock'), 'Policy')
          : s === 'repository' ? el('span', { className: 'qw-source repo', title: `Set by ${cfg.repo.file}, which wins over your own settings` }, codicon('repo'), 'Repository') : '';
      };
      const stuck = (key) => cfg.source[key] === 'policy' || locked.has(key);
      const number = (key, min, max) => { const i = el('input', { type: 'number', min, max, value: edits[key], disabled: stuck(key) }); i.addEventListener('input', () => { const v = Number(i.value); if (i.value !== '' && Number.isFinite(v)) edits[key] = Math.min(max, Math.max(min, v)); }); return i; };
      const check = (key) => { const i = el('input', { type: 'checkbox', checked: !!edits[key], disabled: stuck(key) }); i.addEventListener('change', () => { edits[key] = i.checked; }); return i; };
      const letter = (key) => { const s = el('select', { disabled: stuck(key) }, ...['A', 'B', 'C', 'D', 'E'].map((l) => el('option', { value: l, textContent: `${l}${l === 'A' ? ' (best)' : l === 'E' ? ' (worst)' : ''}` }))); s.value = edits[key]; s.addEventListener('change', () => { edits[key] = s.value; }); return s; };
      const lines = (key) => { const t = el('textarea', { rows: 3, value: edits[key].join('\n'), disabled: stuck(key), spellcheck: false }); t.addEventListener('input', () => { edits[key] = t.value.split('\n').map((x) => x.trim()).filter(Boolean); }); return t; };
      const text = (key) => { const i = el('input', { type: 'text', value: edits[key], disabled: stuck(key), spellcheck: false, placeholder: 'origin/main' }); i.addEventListener('input', () => { edits[key] = i.value.trim(); }); return i; };
      const row = (key, label, control, hint) => el('div', { className: 'qw-setting' }, field(label, control, hint), origin(key));

      const gateCard = el('section', { className: 'qw-card' }, el('h3', { textContent: 'Quality gate' }), el('p', { className: 'qw-sub', textContent: 'A change passes when every condition holds for its new code.' }),
        row('quality.maxNewBugs', 'New bugs allowed', number('quality.maxNewBugs', 0, 1e6, 0)),
        row('quality.maxNewVulnerabilities', 'New vulnerabilities allowed', number('quality.maxNewVulnerabilities', 0, 1e6)),
        row('quality.hotspotsReviewed', 'Every new hotspot must be reviewed', check('quality.hotspotsReviewed')),
        row('quality.newMaintainability', 'Lowest maintainability rating on new code', letter('quality.newMaintainability')),
        row('quality.minNewCoverage', 'Coverage of new code at least (%)', number('quality.minNewCoverage', 0, 100), '0 turns the condition off'),
        row('quality.maxNewDuplication', 'Duplication of new code at most (%)', number('quality.maxNewDuplication', 0, 100)));
      const decisionCard = el('section', { className: 'qw-card' }, el('h3', { textContent: 'Decisions and scope' }),
        row('quality.sharedDecisions', 'Keep decisions in the repository', check('quality.sharedDecisions'), 'In .atelier/quality-decisions.json, so the team and the pipeline share them'),
        row('quality.requireComment', 'A comment is required to resolve an issue', check('quality.requireComment')),
        row('quality.allowAcceptedRisk', 'Bugs and vulnerabilities can be accepted as a risk', check('quality.allowAcceptedRisk')),
        row('quality.analyzeTests', 'Hold test code to the same rules', check('quality.analyzeTests')),
        row('quality.newCodeBase', 'New code starts from', text('quality.newCodeBase'), 'A git ref. Empty: where the branch left main'),
        row('quality.exclude', 'Files to leave out', lines('quality.exclude'), 'One pattern a line, such as vendor/**'));

      const search = el('input', { type: 'search', className: 'qw-search', placeholder: 'Find a rule' });
      search.setAttribute('aria-label', 'Find a rule');
      const kind = el('select', {}, el('option', { value: '', textContent: 'All kinds' }), ...TYPES.map(([t, l]) => el('option', { value: t, textContent: l })));
      kind.setAttribute('aria-label', 'Kind');
      const table = el('div', { className: 'qw-table-wrap' });
      const ruleList = Object.entries(rules).sort((a, b) => TYPE_ORDER[a[1].type] - TYPE_ORDER[b[1].type] || a[1].name.localeCompare(b[1].name));
      const drawRules = () => {
        const q = search.value.trim().toLowerCase();
        const t = el('table', { className: 'qw-table' }, el('thead', {}, el('tr', {}, ...['On', 'Rule', 'Kind', 'Severity', 'Open'].map((h, k) => el('th', { textContent: h, className: k === 4 ? 'num' : '' })))));
        const tbody = el('tbody');
        for (const [id, r] of ruleList) {
          if ((kind.value && r.type !== kind.value) || (q && !`${r.name} ${id}`.toLowerCase().includes(q))) continue;
          const on = el('input', { type: 'checkbox', checked: !off.has(id), disabled: stuck('quality.disabledRules') });
          on.setAttribute('aria-label', `${r.name} is on`);
          on.addEventListener('change', () => { on.checked ? off.delete(id) : off.add(id); edits['quality.disabledRules'] = [...off]; });
          const sev = el('select', { disabled: stuck('quality.severities') }, ...SEVERITY_ORDER.map((v) => el('option', { value: v, textContent: SEVERITY_LABEL[v] + (v === r.severity ? ' (default)' : '') })));
          sev.value = severity.get(id) ?? r.severity;
          sev.setAttribute('aria-label', `Severity of ${r.name}`);
          sev.addEventListener('change', () => { sev.value === r.severity ? severity.delete(id) : severity.set(id, sev.value); edits['quality.severities'] = [...severity].map(([k, v]) => `${k}=${v}`); });
          tbody.append(el('tr', {}, el('td', {}, on), el('td', { title: r.why }, el('strong', { textContent: r.name }), el('small', { textContent: id })), el('td', {}, typeMark(r.type), r.type), el('td', {}, sev), el('td', { className: 'num', 'data-count': id, textContent: n0(counts.get(id) ?? 0) })));
        }
        t.append(tbody);
        table.replaceChildren(t);
      };
      search.addEventListener('input', drawRules);
      kind.addEventListener('change', drawRules);
      const rulesCard = el('section', { className: 'qw-card qw-wide' }, el('div', { className: 'qw-card-head' }, el('h3', { textContent: 'Rules' }), el('span', { className: 'spacer' }), origin('quality.disabledRules')), el('div', { className: 'qw-tools' }, search, kind), table);
      refreshCounts();
      drawRules();

      const status = el('p', { className: 'qw-muted', role: 'status' });
      const apply = button('Apply on this computer', async () => {
        try { await api.saveSettings(Object.fromEntries(Object.entries(edits).filter(([k]) => !stuck(k) && cfg.source[k] !== 'repository'))); status.textContent = cfg.repo.found && Object.values(cfg.source).includes('repository') ? 'Applied. Values set by the repository file still win.' : 'Applied.'; } catch (err) { status.textContent = err.message.replace(/^.*?Error: /, ''); }
      }, { className: 'qw-btn primary' });
      const share = button('Save for the team', async () => {
        try { status.textContent = `Saved to ${await api.qualitySaveConfig(edits)}. Commit it so everyone, and the pipeline, uses the same rules.`; } catch (err) { status.textContent = err.message.replace(/^.*?Error: /, ''); }
      }, { className: 'qw-btn', title: 'Writes .atelier/quality.json in the repository' });
      const bar = el('div', { className: 'qw-actions sticky' }, apply, share, status);
      holder.replaceWith(...(cfg.repo.problems.length ? [el('div', { className: 'qw-banner' }, ...cfg.repo.problems.map((p) => el('p', { className: 'qw-note warn' }, codicon('warning'), p)))] : []),
        el('p', { className: 'qw-note' }, codicon('info'), cfg.repo.found ? `${cfg.repo.file} is in this repository. Its values win over your own settings; an administrator's policy wins over both.` : `No ${cfg.repo.file} here. Use Save for the team to create one, so your pipeline and colleagues use the same gate and rules.`),
        el('div', { className: 'qw-grid2' }, gateCard, decisionCard), rulesCard, bar);
    }).catch((err) => { holder.textContent = err.message; });
    return { node: wrap, update: refreshCounts };
  }

  // ---- decisions ----
  function decisions() {
    const wrap = el('div', { className: 'qw-decisions' });
    function fill() {
      wrap.replaceChildren();
      const list = state.decisions ?? [];
      wrap.append(el('p', { className: 'qw-note' }, codicon(state.shared ? 'repo' : 'device-desktop'), state.shared ? 'Decisions are kept in .atelier/quality-decisions.json in the repository. Commit it so they follow the code.' : 'Decisions are kept on this computer. Turn on shared decisions in Rules & gate to keep them with the code.'));
      if (!list.length) { wrap.append(empty('No decisions yet', 'When you resolve an issue, the reason and who decided it are kept here.')); return; }
      const stale = list.filter((d) => !d.found);
      wrap.append(el('div', { className: 'qw-tools' }, el('span', { textContent: `${n0(list.length)} decision${list.length === 1 ? '' : 's'}${stale.length ? `, ${n0(stale.length)} about code that has changed` : ''}` }), el('span', { className: 'spacer' }),
        ...(stale.length ? [button('Remove the stale ones', () => quality.reopen(stale.map((d) => d.fp)), { className: 'qw-btn' })] : []), button('Reopen all', async () => { if (await quality.confirm(`Reopen all ${list.length} decisions? The issues will count again.`)) quality.reopen(list.map((d) => d.fp)); }, { className: 'qw-btn' })));
      const table = el('table', { className: 'qw-table' }, el('thead', {}, el('tr', {}, ...['When', 'Who', 'Reason', 'Comment', 'Issue', ''].map((h) => el('th', { textContent: h })))));
      const tbody = el('tbody');
      for (const d of list.slice(0, 500)) {
        const open = el('button', { type: 'button', className: 'qw-loc', title: d.message }, `${d.file}:${d.line}`);
        open.addEventListener('click', () => quality.pick(d.file, d.line));
        tbody.append(el('tr', {}, el('td', { className: 'nowrap', title: when(d.time), textContent: new Date(d.time).toLocaleString('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) }), el('td', { className: 'nowrap', textContent: d.user }), el('td', { className: 'nowrap', textContent: reasonLabel(d.reason) }), el('td', { className: 'wrap', textContent: d.comment }),
          el('td', {}, el('strong', { textContent: rules[d.rule]?.name ?? d.rule }), open, d.found ? '' : el('small', { textContent: 'The code has changed since' })), el('td', { className: 'nowrap' }, button('Reopen', () => quality.reopen([d.fp]), { className: 'qw-link' }))));
      }
      table.append(tbody);
      wrap.append(table);
    }
    fill();
    return { node: wrap, update: fill };
  }

  // ---- live tests ----
  // Live results and the reports other tools wrote, in one tab. What was chosen is remembered while the window is open.
  const testsView = newView();
  function testsTab() {
    const tab_ = createTestsTab({ tests, view: testsView, flags: () => ({ shared: state.shared, requireComment: state.requireComment }) });
    stopTests = tab_.dispose;
    return tab_;
  }

  // ---- the whole ----
  let stopTests = null;
  const builders = { overview, issues: () => browser(null), hotspots, measures, duplications, trends, rules: rulesAndGate, decisions, tests: testsTab };
  function go(id) {
    // A new tab starts at the top; the same tab, redrawn with fresh results, stays where it was.
    const keep = id === tab ? pane.scrollTop : 0;
    tab = id;
    stopTests?.();
    stopTests = null;
    drawTabs();
    pane.replaceChildren();
    if (!state.on) { mounted = { update() {} }; return; }
    mounted = builders[id]();
    pane.append(mounted.node);
    pane.scrollTop = keep;
  }
  function refresh() { drawHead(); drawBanner(); go(tab); }

  // Without analysis there are no tabs, but live tests do not depend on it, so they are shown here.
  function start() {
    stopTests?.();
    stopTests = null;
    head.replaceChildren();
    tabs.replaceChildren();
    mounted = testsTab();
    pane.replaceChildren(el('div', { className: 'qw-hero' }, el('h2', { textContent: 'Code quality' }),
      el('p', { textContent: 'Finds bugs, vulnerabilities, security hotspots and code smells as you type, and judges your new code against a quality gate. It reads your files and git; it never runs your code.' }),
      button('Analyze this folder', () => quality.toggle(), { className: 'qw-btn primary' })),
      el('h3', { className: 'qw-subhead', textContent: 'Live tests' }), mounted.node);
  }

  const off = quality.subscribe((next, r) => {
    rules = r;
    // While files are read, only the progress arrives; what was shown stays.
    if (next.partial) { progress = next.scanning; drawBanner(); return; }
    progress = null;
    const was = state.on;
    state = next;
    if (!state.on) { start(); return; }
    drawHead();
    drawBanner();
    if (!was) go(tab);
    else { drawTabs(); mounted.update(); }
  });
  // The count on the tab follows the tests, which change without the analysis changing.
  let shownFailing = -1;
  const offTests = tests.subscribe((t) => {
    const failing = t.on ? (t.summary?.fail ?? 0) + (t.summary?.errors ?? 0) : 0;
    if (state.on && failing !== shownFailing) { shownFailing = failing; drawTabs(); }
  });
  return { dispose: () => { off(); offTests(); stopTests?.(); }, show: (id) => { if (state.on && TABS.some(([t]) => t === id)) go(id); } };
}
