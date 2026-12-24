// The Tests tab of the Quality window: how the tests stand, a list that can be searched, filtered and
// sorted, and everything about the one that is chosen. Live results and reports written by a pipeline
// are shown the same way. The list is asked for a page at a time, so a large project stays quick.
import { codicon } from './icons.mjs';
import { summaryNotes } from './livetests.mjs';
import { barChart, sparkline } from './quality-charts.mjs';
import { quarantineDialog, reasonLabel } from './tests-dialog.mjs';

const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (/^(?:aria-|data-)/.test(k) || k === 'role') n.setAttribute(k, v); else n[k] = v; }
  n.append(...kids);
  return n;
};
const button = (text, run, props = {}) => { const b = el('button', { type: 'button', textContent: text, ...props }); b.addEventListener('click', run); return b; };
const iconButton = (icon, title, run) => { const b = el('button', { type: 'button', title, className: 'qw-icon' }, codicon(icon)); b.setAttribute('aria-label', title); b.addEventListener('click', run); return b; };
const chip = (text, className = '', title = '') => el('span', { className: `qw-chip ${className}`, textContent: text, title });
const n0 = (n) => (n ?? 0).toLocaleString('en');
const base = (file) => file.slice(file.lastIndexOf('/') + 1);
const dirOf = (file) => (file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '');
const time = (ms) => (ms < 1000 ? `${Math.round(ms)} ms` : ms < 10000 ? `${(ms / 1000).toFixed(2)} s` : ms < 120000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 60000)} min`);
const ago = (t) => { const m = Math.max(0, Math.round((Date.now() - t) / 60000)); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
const day = (iso) => new Date(iso).toLocaleDateString('en', { dateStyle: 'medium' });
const clean = (err) => err.message.replace(/^.*?Error: /, '');

const STATE = { passed: ['pass', 'Passed'], failed: ['error', 'Failed'], error: ['warning', 'Could not run'], skipped: ['circle-slash', 'Skipped'], quarantined: ['shield', 'Set aside'] };
const STATE_FACETS = [['failed', 'Failed'], ['error', 'Could not run'], ['quarantined', 'Set aside'], ['flaky', 'Flaky'], ['slow', 'Slower than before'], ['skipped', 'Skipped'], ['passed', 'Passed']];
const TIER = { unit: 'Unit', integration: 'Integration' };
// Unit and integration tests are told apart everywhere: they run differently and mean different things.
const KIND = { unit: 'Unit tests', integration: 'Integration tests' };
const kindOf = (x) => (x?.tier === 'integration' ? 'integration' : 'unit');
const RUNNER = { node: 'node:test', jest: 'Jest', vitest: 'Vitest', go: 'Go', pytest: 'pytest', ci: 'Report' };
const HIST = { p: 'Passed', f: 'Failed', s: 'Skipped' };

/** What the tab remembers while the window is open. */
export const newView = () => ({ source: 'live', q: '', state: '', tier: '', runner: '', sort: 'status', group: 'unit', limit: 300, chosen: false });

/**
 * @param {{ tests: any, view: ReturnType<typeof newView>, flags?: () => { shared?: boolean, requireComment?: boolean } }} deps
 */
export function createTestsTab({ tests, view, flags = () => ({}) }) {
  const wrap = el('div', { className: 'qw-tests' });
  const bar = el('div', { className: 'qw-tools' });
  const note = el('p', { className: 'qw-muted lt-summary', role: 'status' });
  const notices = el('div', { className: 'qw-tnotices' });
  const cards = el('div', { className: 'qw-tcards' });
  const tools = el('div', { className: 'qw-tools qw-ttools' });
  const facets = el('div', { className: 'qw-facets' });
  const bulk = el('div', { className: 'qw-bulk' });
  const listHost = el('div', { className: 'qw-list' });
  const detailHost = el('div', { className: 'qw-detail' });
  wrap.append(bar, note, notices, cards, tools, el('div', { className: 'qw-split qw-tsplit' }, facets, el('div', { className: 'qw-issues' }, bulk, listHost), detailHost));

  let live = { on: false };
  let ci = null; // { sources, summary, enabled } from the reports the project's own runs wrote
  let page = null;
  let rows = []; // what the list shows now
  let selected = null;
  const chosen = new Set();
  let timer = null;
  let seq = 0;
  let sig = '';
  let disposed = false;
  let ciTimer = null;

  const isLive = () => view.source === 'live';
  const summary = () => (isLive() ? live.summary : ci?.summary);

  // ---- the controls ----
  const search = el('input', { type: 'search', placeholder: 'Search tests and files', value: view.q, className: 'qw-search' });
  search.setAttribute('aria-label', 'Search tests');
  search.addEventListener('input', () => { view.q = search.value; view.limit = 300; schedule(); });
  // Buttons in the page, not a dropdown: a dropdown opens a native popup window, which Wayland under WSL does not always handle.
  const pick = (label, options, get, set) => {
    const seg = el('div', { className: 'qw-seg small', role: 'group', 'aria-label': label });
    const draw = () => seg.replaceChildren(...options.map(([v, t]) => {
      const b = el('button', { type: 'button', textContent: t, className: get() === v ? 'on' : '' });
      b.setAttribute('aria-pressed', String(get() === v));
      b.addEventListener('click', () => { set(v); view.limit = 300; schedule(true); draw(); });
      return b;
    }));
    draw();
    return el('div', { className: 'qw-pick' }, el('span', { textContent: label }), seg);
  };
  tools.append(search,
    pick('Sort', [['status', 'Attention'], ['duration', 'Slowest'], ['name', 'Name'], ['file', 'File']], () => view.sort, (v) => { view.sort = v; }),
    pick('Group', [['unit', 'By file'], ['none', 'Flat']], () => view.group, (v) => { view.group = v; }));

  function drawBar() {
    bar.replaceChildren();
    if (ci?.summary && ci.enabled !== false) {
      const seg = el('div', { className: 'qw-seg small', role: 'group', 'aria-label': 'Where results come from' });
      for (const [value, label, hint] of [['live', 'Live', 'Tests run here, as you work'], ['ci', 'Reports', 'JUnit files the project’s own test runs wrote']]) {
        const b = el('button', { type: 'button', textContent: label, className: view.source === value ? 'on' : '', title: hint });
        b.setAttribute('aria-pressed', String(view.source === value));
        b.addEventListener('click', () => { view.source = value; view.chosen = true; selected = null; chosen.clear(); sig = ''; fill(); });
        seg.append(b);
      }
      bar.append(seg);
    }
    const toggle = button(live.on ? 'Stop' : 'Start live tests', () => tests.toggle(), { className: `qw-btn${live.on ? '' : ' primary'}` });
    toggle.prepend(codicon(live.on ? 'debug-stop' : 'play'));
    bar.append(toggle);
    if (isLive()) {
      if (live.on) {
        const failing = live.units.some((u) => u.counts?.fail || u.error);
        const heavy = el('button', { type: 'button', className: 'qw-btn', title: 'Only when you ask', textContent: 'Run integration tests', disabled: !!live.integrationRunning });
        heavy.addEventListener('click', () => tests.runIntegration());
        const pause = button(live.paused ? 'Resume' : 'Pause', () => tests.pause(), { className: 'qw-btn' });
        bar.append(button('Run all', () => tests.runAll(), { className: 'qw-btn' }), button('Rerun failed', () => tests.run({ failed: true }), { className: 'qw-btn', disabled: !failing, title: 'Run again the files that failed or could not run' }),
          ...(live.integration ? [heavy] : []), pause, ...(live.busy ? [button('Stop this run', () => tests.cancel(), { className: 'qw-btn', title: 'Stops what is running or waiting; earlier results stay' })] : []));
        bar.append(el('span', { className: 'spacer' }), button('Export JUnit', () => tests.exportJunit(), { className: 'qw-btn', title: 'Results as a JUnit XML file, for pipelines and other tools' }));
      }
    } else {
      bar.append(el('span', { className: 'spacer' }), button('Look again', () => refreshCi(true), { className: 'qw-btn' }));
    }
  }

  function drawNote() {
    if (isLive()) { note.textContent = summaryNotes(live).join('\n'); return; }
    const s = ci?.summary;
    note.textContent = s ? `${s.pass} passed, ${s.fail} failed${s.skip ? `, ${s.skip} skipped` : ''}${s.quarantined ? `, ${s.quarantined} set aside` : ''}\nFrom ${ci.sources.filter((x) => !x.error).length} report file${ci.sources.length === 1 ? '' : 's'}, newest written ${ago(s.written)}` : 'No test reports found.';
  }

  function drawNotices() {
    notices.replaceChildren();
    const add = (icon, text, ...actions) => notices.append(el('p', { className: 'qw-note warn' }, codicon(icon), el('span', { textContent: text }), ...actions));
    if (isLive() && live.on) {
      const q = live.quarantine;
      if (q?.expired) add('clock', `${q.expired} test${q.expired === 1 ? '' : 's'} set aside ${q.expired === 1 ? 'has' : 'have'} passed the end date and count as failing again.`, button('Show', () => { view.state = 'failed'; schedule(true); drawFacetsSoon(); }, { className: 'qw-link' }));
      if (q?.missing?.length) add('info', `${q.missing.length} test${q.missing.length === 1 ? '' : 's'} set aside no longer exist${q.missing.length === 1 ? 's' : ''}.`, button('Remove them', async () => { await tests.release(q.missing); }, { className: 'qw-link' }));
      if (live.retries) notices.append(el('p', { className: 'qw-note' }, codicon('info'), `A file that fails is run again up to ${live.retries} time${live.retries === 1 ? '' : 's'}; a test that then passes is reported as flaky.`));
    }
    if (!isLive() && ci) {
      for (const s of ci.sources.filter((x) => x.error)) add('warning', `${s.path} could not be read: ${s.error}`);
      const stale = ci.sources.filter((x) => x.changed);
      if (stale.length) add('history', `${stale.length} report${stale.length === 1 ? ' is' : 's are'} older than edits to the code it tests (${stale.reduce((n, x) => n + x.changed, 0)} file${stale.reduce((n, x) => n + x.changed, 0) === 1 ? '' : 's'} changed since). Run the tests again to refresh.`);
    }
  }

  // ---- the numbers ----
  function card(name, value, sub, extra, run) {
    const c = el(run ? 'button' : 'section', { className: `qw-card qw-stat${run ? ' qw-card-button' : ''}`, type: run ? 'button' : undefined }, el('h3', { textContent: name }), el('div', { className: 'qw-big' }, el('strong', { textContent: value })), extra ?? '', el('small', { className: 'qw-sub', textContent: sub }));
    if (run) c.addEventListener('click', run);
    return c;
  }
  const show = (state) => () => { view.state = view.state === state ? '' : state; view.limit = 300; selected = null; schedule(true); drawFacets(); };

  const kinds = () => (isLive() ? live.kinds : ci?.summary?.kinds);

  // One kind of test on its own: what ran, what it covers, and whether it is waiting to be asked.
  function kindCard(tier) {
    const k = kinds()?.[tier];
    const chosenKind = view.tier === tier;
    const box = el('section', { className: `qw-card qw-kind ${tier}${chosenKind ? ' on' : ''}` });
    box.append(el('div', { className: 'qw-card-head' }, codicon(tier === 'unit' ? 'beaker' : 'plug'), el('h3', { textContent: KIND[tier] })));
    if (!k?.files) {
      box.append(el('p', { className: 'qw-sub', textContent: tier === 'unit' ? 'None found.' : 'None found. They are told apart from unit tests by folder, name or Go build tag (see settings).' }));
      return box;
    }
    const counted = k.pass + k.fail + k.quarantined;
    const failing = k.fail + k.errors;
    if (!k.ran) {
      box.append(el('div', { className: 'qw-big' }, el('strong', { textContent: 'Not run' })), el('small', { className: 'qw-sub', textContent: `${n0(k.files)} file${k.files === 1 ? '' : 's'}${k.manual ? '. They run only when you ask: they may use databases, containers or services.' : ''}` }));
    } else {
      box.append(el('div', { className: 'qw-big' }, el('strong', { textContent: failing ? `${n0(failing)} failing` : `${n0(k.pass)} passed` }), el('span', { textContent: counted ? ` of ${n0(counted)}` : '' })),
        el('small', { className: 'qw-sub', textContent: `${[k.pass && `${n0(k.pass)} passed`, k.fail && `${n0(k.fail)} failed`, k.errors && `${n0(k.errors)} file${k.errors === 1 ? '' : 's'} could not run`, k.quarantined && `${n0(k.quarantined)} set aside`, k.skip && `${n0(k.skip)} skipped`].filter(Boolean).join(' · ') || 'No tests'} · ${n0(k.files)} file${k.files === 1 ? '' : 's'} · ${time(k.ms)}` }));
      const cov = isLive() ? live.tiers?.[tier] : null;
      box.append(el('small', { className: 'qw-sub', textContent: cov?.ran && cov.lines ? `Runs ${Math.floor((cov.hit / cov.lines) * 100)}% of the lines` : isLive() ? 'No coverage figure' : '' }));
      if (k.stale) box.append(el('p', { className: 'qw-note warn' }, codicon('history'), `${k.stale} file${k.stale === 1 ? ' is' : 's are'} out of date: the code changed since they ran.`));
    }
    const actions = el('div', { className: 'qw-actions' });
    actions.append(button(chosenKind ? 'Show both kinds' : `Show only ${KIND[tier].toLowerCase()}`, () => { view.tier = chosenKind ? '' : tier; view.limit = 300; selected = null; schedule(true); drawCards(); }, { className: 'qw-link' }));
    box.append(actions);
    return box;
  }

  function drawCards() {
    cards.replaceChildren();
    const s = summary();
    if (!s || (isLive() && !live.on)) return;
    const aside = s.quarantined ?? 0;
    const counted = s.pass + s.fail + aside;
    const rate = counted ? Math.floor((s.pass / counted) * 1000) / 10 : null;
    const failing = s.fail + (s.errors ?? 0);
    const ms = isLive() ? live.figures?.ms ?? 0 : s.ms ?? 0;
    const points = isLive() ? live.points ?? [] : [];
    const figures = isLive() ? live.figures : null;
    cards.append(el('div', { className: 'qw-grid2' }, kindCard('unit'), kindCard('integration')));
    const row = el('div', { className: 'qw-row4' },
      card('Pass rate', rate === null ? '–' : `${rate}%`, counted ? `${n0(s.pass)} of ${n0(counted)} tests${s.skip ? ` · ${n0(s.skip)} skipped` : ''}` : 'No tests have run', points.length > 1 ? sparkline(points.map((p) => (p.pass + p.fail + (p.quarantined ?? 0) ? (p.pass / (p.pass + p.fail + (p.quarantined ?? 0))) * 100 : null)), { label: 'Pass rate over recent runs' }) : '', null),
      card('Failing', n0(failing), failing ? `${s.fail ? `${n0(s.fail)} failed` : ''}${s.fail && s.errors ? ' · ' : ''}${s.errors ? `${n0(s.errors)} file${s.errors === 1 ? '' : 's'} could not run` : ''}` : 'Nothing is failing', null, failing ? show(s.fail ? 'failed' : 'error') : null),
      card(isLive() ? 'Flaky' : 'Set aside', n0(isLive() ? figures?.flaky : aside), isLive() ? (figures?.slow ? `${n0(figures.slow)} slower than before` : aside ? `${n0(aside)} set aside` : 'Passed and failed on the same code') : 'Failing, with a reason and an end date', null, isLive() ? (figures?.flaky ? show('flaky') : null) : (aside ? show('quarantined') : null)),
      card('Time', time(ms), figures?.slowest?.[0] ? `Slowest: ${figures.slowest[0].name.split(' › ').at(-1)}, ${time(figures.slowest[0].ms)}` : 'Added up over every test', points.length > 1 ? sparkline(points.map((p) => p.ms), { label: 'Time over recent runs' }) : ''));
    cards.append(row);
    if (figures?.slowest?.length > 1) {
      cards.append(el('section', { className: 'qw-card qw-wide' }, el('h3', { textContent: 'Slowest tests' }),
        barChart(figures.slowest.map((t) => ({ label: t.name.split(' › ').at(-1), value: t.ms, hint: t.unit, run: () => { view.q = t.name.split(' › ').at(-1); search.value = view.q; view.state = ''; schedule(true); drawFacets(); } })), { format: time, label: 'Slowest tests' })));
    }
  }

  // ---- the list ----
  function schedule(now = false) {
    clearTimeout(timer);
    timer = setTimeout(fetchPage, now ? 0 : 120);
  }
  const drawFacetsSoon = () => queueMicrotask(drawFacets);

  async function fetchPage() {
    const mine = ++seq;
    if (isLive() && !live.on) { page = null; sig = ''; drawEmpty(); return; }
    try {
      const next = await tests.query({ source: view.source, q: view.q, state: view.state, tier: view.tier, runner: view.runner, sort: view.sort, group: view.group, limit: view.limit });
      if (mine !== seq || disposed) return;
      const text = JSON.stringify(next);
      if (text === sig) return;
      sig = text;
      page = next;
      drawList();
    } catch (err) {
      if (!disposed) listHost.replaceChildren(el('div', { className: 'qw-empty' }, el('strong', { textContent: 'The results could not be read' }), el('p', { textContent: clean(err) })));
    }
  }

  function drawEmpty() {
    facets.replaceChildren();
    bulk.replaceChildren();
    bulk.hidden = true;
    rows = [];
    listHost.replaceChildren(el('div', { className: 'qw-empty' }, el('strong', { textContent: 'Live tests are off' }), el('p', { textContent: 'Start live tests to run this project’s tests as you work. They run the project’s code, so they only start when you ask.' }),
      button('Start live tests', () => tests.toggle(), { className: 'qw-btn primary' })));
    detailHost.replaceChildren();
  }

  function facetRow(label, n, on, toggle) {
    const b = el('button', { type: 'button', className: on ? 'on' : '' }, el('span', { textContent: label, title: label }), el('em', { textContent: n0(n) }));
    b.setAttribute('aria-pressed', String(on));
    b.addEventListener('click', () => { toggle(); selected = null; view.limit = 300; schedule(true); drawFacets(); });
    return b;
  }
  const facetGroup = (title, items) => el('section', { className: 'qw-facet' }, el('h4', { textContent: title }), ...items);

  function drawFacets() {
    if (!page) return;
    const f = page.facets;
    const flip = (key, v) => () => { view[key] = view[key] === v ? '' : v; };
    facets.replaceChildren(
      facetGroup('Result', STATE_FACETS.filter(([v]) => f.state[v] || view.state === v).map(([v, label]) => facetRow(label, f.state[v] ?? 0, view.state === v, flip('state', v)))),
      facetGroup('Kind', Object.keys(f.tier).sort().map((v) => facetRow(KIND[v] ?? v, f.tier[v], view.tier === v, flip('tier', v)))),
      facetGroup('Runner', Object.keys(f.runner).sort().map((v) => facetRow(RUNNER[v] ?? v, f.runner[v], view.runner === v, flip('runner', v)))));
  }

  const stateMark = (state) => {
    const [icon, word] = STATE[state];
    return el('span', { className: `qw-tstate ${state}`, title: word }, codicon(icon), el('span', { className: 'qw-sr', textContent: word }));
  };

  function rowEl(r) {
    const check = el('input', { type: 'checkbox', checked: chosen.has(r.key) });
    check.setAttribute('aria-label', `Select ${r.name}`);
    check.addEventListener('change', () => { check.checked ? chosen.add(r.key) : chosen.delete(r.key); drawBulk(); });
    const crumbs = r.suite.length ? el('small', { className: 'qw-tsuite', textContent: `${r.suite.join(' › ')} › ` }) : '';
    const text = r.message && r.state !== 'passed' ? r.message : r.kind === 'test' && r.line ? `L${r.line}` : '';
    const main = el('button', { type: 'button', className: 'qw-trow-main', 'data-key': r.key }, el('span', { className: 'qw-tname' }, crumbs, r.name), el('small', { textContent: text }));
    main.setAttribute('aria-current', String(selected === r.key));
    main.addEventListener('click', () => select(r.key));
    main.addEventListener('dblclick', () => r.file && tests.pick(r.file, r.line || 1));
    const chips = el('span', { className: 'qw-tchips' });
    // With no sections to say so, an integration test says so itself.
    if (view.group === 'none' && r.tier === 'integration') chips.append(chip('Integration', 'quiet'));
    if (r.state !== 'passed') chips.append(chip(STATE[r.state][1], `t-${r.state}`));
    if (r.isNew) chips.append(chip('New', 't-new', 'It passed on the run before'));
    if (r.flaky) chips.append(chip('Flaky', 't-flaky', 'It passed and failed on the same code'));
    if (r.slow) chips.append(chip('Slower', 't-slow', 'It took much longer than on earlier runs'));
    if (r.quarantined) chips.append(chip(r.quarantined.expired ? `${reasonLabel(r.quarantined.reason)}, ended` : reasonLabel(r.quarantined.reason), 'quiet', `Until ${day(r.quarantined.expires)}`));
    return el('div', { className: `qw-trow ${selected === r.key ? 'selected' : ''}`, 'data-state': r.state }, check, stateMark(r.state), main, chips, el('small', { className: 'qw-tms num', textContent: r.ms ? time(r.ms) : '' }));
  }

  function groupHead(g) {
    const parts = [['failed', 'failed'], ['error', 'could not run'], ['quarantined', 'set aside'], ['skipped', 'skipped'], ['passed', 'passed']].filter(([k]) => g[k]).map(([k, w]) => `${n0(g[k])} ${w}`);
    const head = el('div', { className: 'qw-tgroup-head' }, el('strong', { textContent: base(g.label), title: g.label }), el('small', { textContent: dirOf(g.label) }));
    const tags = el('span', { className: 'qw-tchips' });
    if (g.tier === 'integration') tags.append(chip('Integration', 'quiet', g.auto === false ? 'Runs only when you ask' : ''));
    if (g.stale) tags.append(chip('Out of date', 't-slow', isLive() ? 'The code changed since these ran' : 'The code changed after the report was written'));
    if (g.stopped) tags.append(chip('Stopped', 'quiet'));
    if (g.noCoverage) tags.append(chip('No coverage', 'quiet', 'Coverage is not installed for this runner'));
    if (g.running || g.queued) tags.append(chip(g.running ? 'Running' : 'Waiting', 'quiet'));
    head.append(tags, el('small', { className: 'qw-tsummary', textContent: `${parts.join(', ')}${g.unitMs || g.ms ? ` · ${time(g.unitMs || g.ms)}` : ''}` }));
    if (isLive() && g.unit) head.append(iconButton('play', `Run ${g.label}`, () => tests.run({ ids: [g.unit] })));
    if (g.file) head.append(iconButton('go-to-file', `Open ${g.file}`, () => tests.pick(g.file, 1)));
    return head;
  }

  // The heading of a section: which kind of test it holds, what is in it, and how it is run.
  function kindHead(tier, k) {
    const t = page.tiers?.[tier] ?? {};
    const parts = [t.failed && `${n0(t.failed)} failed`, t.error && `${n0(t.error)} could not run`, t.quarantined && `${n0(t.quarantined)} set aside`, t.skipped && `${n0(t.skipped)} skipped`, t.passed && `${n0(t.passed)} passed`].filter(Boolean);
    const how = tier === 'unit' ? 'Run as you work' : k?.manual ? 'Run only when you ask' : 'Run as you work, because an integration tag is chosen in settings';
    const head = el('div', { className: `qw-tkind ${tier}` }, codicon(tier === 'unit' ? 'beaker' : 'plug'), el('h3', { textContent: KIND[tier] }),
      el('small', { textContent: `${t.total ? `${n0(t.total)} test${t.total === 1 ? '' : 's'} in ${n0(t.files)} file${t.files === 1 ? '' : 's'}${parts.length ? `: ${parts.join(', ')}` : ''}` : k?.ran ? 'No tests match' : 'Not run yet'} · ${how}` }));
    if (isLive() && live.on && tier === 'integration' && k?.manual) {
      head.append(el('span', { className: 'spacer' }), button(live.integrationRunning ? 'Running…' : k.ran ? 'Run again' : 'Run integration tests', () => tests.runIntegration(), { className: 'qw-btn', disabled: !!live.integrationRunning, title: 'They run the project’s code and may use databases, containers or services' }));
    }
    return head;
  }

  function drawList() {
    const active = listHost.contains(document.activeElement) ? document.activeElement.dataset?.key : null;
    const scroll = listHost.scrollTop;
    drawFacets();
    rows = page.groups.flatMap((g) => g.rows);
    const out = [];
    const waitingRow = (u) => el('div', { className: 'qw-tgroup-head' }, el('strong', { textContent: base(u.label), title: u.label }), el('small', { textContent: u.needs?.length ? `Seems to ${u.needs.join(', ')}` : dirOf(u.label) }),
      el('span', { className: 'qw-tchips' }, ...(u.running || u.queued ? [chip(u.running ? 'Running' : 'Waiting', 'quiet')] : [])), el('span', { className: 'spacer' }), iconButton('play', `Run ${u.label}`, () => tests.run({ ids: [u.id] })));
    const fileSection = (g) => {
      const section = el('section', { className: 'qw-tgroup' });
      if (g.unit) section.append(groupHead(g));
      for (const r of g.rows) section.append(rowEl(r));
      return section;
    };
    if (view.group === 'none') {
      for (const g of page.groups) out.push(fileSection(g));
    } else {
      // Unit tests and integration tests each get their own section, with what it holds and how it is run.
      const filtered = !!(view.q || view.state || view.runner);
      for (const tier of ['unit', 'integration']) {
        const mine = page.groups.filter((g) => kindOf(g) === tier);
        const waiting = (page.notRun ?? []).filter((u) => kindOf(u) === tier);
        const k = kinds()?.[tier];
        if (!mine.length && !waiting.length && (filtered || view.tier || !k?.files)) continue;
        out.push(kindHead(tier, k));
        for (const g of mine) out.push(fileSection(g));
        if (waiting.length) out.push(el('section', { className: 'qw-tgroup' }, el('h4', { textContent: 'Not run yet' }), ...waiting.map(waitingRow)));
      }
    }
    if (page.total > page.shown) out.push(button(`Show more (${n0(page.total - page.shown)})`, () => { view.limit += 300; schedule(true); }, { className: 'qw-link' }));
    if (!out.length) {
      out.push(el('div', { className: 'qw-empty' }, el('strong', { textContent: page.all ? 'Nothing matches' : live.units?.length === 0 && isLive() ? 'No tests found' : 'No results yet' }),
        el('p', { textContent: page.all ? 'Change the search or the filters.' : isLive() ? (live.busy ? 'The first results arrive as the tests finish.' : 'This folder has no node:test, Vitest, Jest, pytest or Go tests, or they are excluded in the settings.') : 'No test reports were found.' })));
    }
    listHost.replaceChildren(...out);
    listHost.scrollTop = scroll;
    if (active) listHost.querySelector(`[data-key="${CSS.escape(active)}"]`)?.focus({ preventScroll: true });
    drawBulk();
    if (!selected) drawDetail();
  }

  function drawBulk() {
    const picked = rows.filter((r) => chosen.has(r.key));
    bulk.hidden = !rows.length;
    bulk.replaceChildren();
    if (!rows.length) return;
    const all = el('input', { type: 'checkbox', checked: picked.length > 0 && picked.length === rows.length });
    all.setAttribute('aria-label', 'Select all shown');
    all.indeterminate = picked.length > 0 && picked.length < rows.length;
    all.addEventListener('change', () => { for (const r of rows) all.checked ? chosen.add(r.key) : chosen.delete(r.key); drawList(); });
    bulk.append(all, el('span', { textContent: picked.length ? `${n0(picked.length)} selected` : `${n0(page?.total ?? rows.length)} ${page?.total === 1 ? 'test' : 'tests'}` }));
    if (!picked.length) return;
    const tests_ = picked.filter((r) => r.kind === 'test');
    const aside = tests_.filter((r) => r.state === 'quarantined');
    const open = tests_.filter((r) => r.state !== 'quarantined' && r.state !== 'passed' && r.state !== 'skipped');
    if (isLive()) bulk.append(button('Run these files', () => tests.run({ ids: [...new Set(picked.map((r) => r.unit))] }), { className: 'qw-btn' }));
    if (open.length) bulk.append(button('Set aside…', () => setAside(open), { className: 'qw-btn primary', title: 'Keeps running, but stops failing the gate until the end date' }));
    if (aside.length) bulk.append(button('Count again', async () => { if (await tests.release(aside.map((r) => r.key))) { chosen.clear(); schedule(true); } }, { className: 'qw-btn' }));
    bulk.append(button('Clear', () => { chosen.clear(); drawList(); }, { className: 'qw-link' }));
  }

  async function setAside(list) {
    const answer = await quarantineDialog({ rows: list, ...flags() });
    if (!answer) return;
    const n = await tests.quarantine(list.map((r) => ({ key: r.key, name: [...r.suite, r.name].join(' › '), unit: r.unitLabel, file: r.file, ...answer })));
    if (n) { chosen.clear(); schedule(true); if (selected) drawDetail(selected); }
  }

  // ---- one result ----
  function select(key) {
    selected = key;
    for (const r of listHost.querySelectorAll('.qw-trow')) {
      const on = r.querySelector('.qw-trow-main')?.dataset.key === key;
      r.classList.toggle('selected', on);
      r.querySelector('.qw-trow-main')?.setAttribute('aria-current', String(on));
    }
    drawDetail(key);
  }

  const ticket = (d) => [
    `Test ${d.state === 'failed' ? 'failing' : d.state}: ${[...d.suite, d.name].join(' › ')}`,
    d.file ? `Where: ${d.file}${d.line ? `:${d.line}` : ''}` : `File: ${d.unitLabel}`,
    d.at ? `Fails at: ${d.at.file}:${d.at.line}` : '',
    `Kind: ${TIER[d.tier] ?? d.tier}, ${RUNNER[d.runner] ?? d.runner}`,
    d.failingSince ? `Failing since: ${new Date(d.failingSince).toLocaleString('en')}` : '',
    d.command ? `Run it again: ${d.command}` : '', '',
    d.message,
  ].filter((l) => l !== '').join('\n');

  async function drawDetail(key = selected) {
    if (!key) {
      detailHost.replaceChildren(el('div', { className: 'qw-empty' }, el('strong', { textContent: 'Choose a test' }), el('p', { textContent: 'Its message, what it printed, how it did on earlier runs and what it covers appear here.' })));
      return;
    }
    const mine = ++detailSeq;
    let d;
    try {
      d = await tests.inspect(key, view.source);
    } catch (err) {
      if (mine === detailSeq) detailHost.replaceChildren(el('p', { className: 'qw-note warn', textContent: clean(err) }));
      return;
    }
    if (mine !== detailSeq || disposed) return;
    if (!d) { detailHost.replaceChildren(el('div', { className: 'qw-empty' }, el('strong', { textContent: 'No longer in the results' }), el('p', { textContent: 'The test was run again, or removed.' }))); return; }
    const sig2 = d.signals ?? {};
    const box = el('div', {}, el('h3', { textContent: d.name }));
    if (d.suite.length) box.append(el('p', { className: 'qw-sub', textContent: d.suite.join(' › ') }));
    const chips = el('div', { className: 'qw-chips' }, chip(STATE[d.state][1], `t-${d.state}`), chip(TIER[d.tier] ?? d.tier), chip(RUNNER[d.runner] ?? d.runner), ...(d.ms ? [chip(time(d.ms))] : []));
    if (d.isNew) chips.append(chip('New failure', 't-new'));
    if (d.flaky) chips.append(chip('Flaky', 't-flaky'));
    if (d.slow) chips.append(chip('Slower than before', 't-slow'));
    box.append(chips);
    const facts = [];
    if (d.failingSince) facts.push(`Failing since ${new Date(d.failingSince).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' })}${sig2.failingRuns > 1 ? `, ${sig2.failingRuns} runs` : ''}.`);
    if (sig2.flaky) facts.push(`On the same code it passed ${sig2.flaky.passes} time${sig2.flaky.passes === 1 ? '' : 's'} and failed ${sig2.flaky.fails}.`);
    if (d.attempts > 1) facts.push(`It failed, then passed when the file was run again (run ${d.attempts}).`);
    if (sig2.slow) facts.push(`It took ${time(sig2.slow.to)}; it usually takes about ${time(sig2.slow.from)}.`);
    for (const f of facts) box.append(el('p', { className: 'qw-sub', textContent: f }));
    if (d.quarantined) {
      const q = d.quarantined;
      box.append(el('div', { className: 'qw-decision' }, codicon('shield'), el('div', {}, el('strong', { textContent: `${reasonLabel(q.reason)}, ${q.expired ? 'ended ' : 'until '}${day(q.expires)}` }),
        el('p', { textContent: q.expired ? 'The end date has passed, so it counts as failing again.' : 'It still runs and is reported, but does not fail the gate.' }),
        el('p', { className: 'qw-sub', textContent: `Set aside by ${q.user || 'someone'} on ${day(q.time)}${q.comment ? `: ${q.comment}` : ''}` }))));
    }
    if (d.message) box.append(el('h4', { textContent: d.state === 'skipped' ? 'Why it was skipped' : 'Message' }), el('pre', { className: 'qw-pre', textContent: d.message }));
    if (d.firstFailure && d.attempts > 1) box.append(el('details', { className: 'qw-syntax' }, el('summary', { textContent: 'What the first run said' }), el('pre', { className: 'qw-pre', textContent: d.firstFailure })));
    const actions = el('div', { className: 'qw-actions' });
    if (d.file) actions.append(button('Go to test', () => tests.pick(d.file, d.line || 1), { className: 'qw-btn' }));
    if (d.at) actions.append(button(`Go to failure (${base(d.at.file)}:${d.at.line})`, () => tests.pick(d.at.file, d.at.line), { className: 'qw-btn' }));
    if (isLive()) actions.append(button('Run this file', () => tests.run({ ids: [d.unit] }), { className: 'qw-btn' }));
    actions.append(button('Copy as ticket text', () => tests.copy(ticket(d)), { className: 'qw-btn' }));
    if (d.command) actions.append(button('Copy rerun command', () => tests.copy(d.command), { className: 'qw-btn', title: d.command }));
    if (d.kind === 'test') {
      if (d.state === 'quarantined') actions.append(button('Count again', async () => { if (await tests.release([d.key])) schedule(true); }, { className: 'qw-btn' }));
      else if (d.state === 'failed' || d.flaky) actions.append(button('Set aside…', () => setAside([d]), { className: 'qw-btn', title: 'Keeps running, but stops failing the gate until the end date' }));
    }
    box.append(actions);
    if (d.history?.length) {
      const strip = el('div', { className: 'qw-hist', role: 'img' });
      strip.setAttribute('aria-label', `Earlier results, oldest first: ${d.history.map((h) => HIST[h.status]).join(', ')}`);
      for (const h of d.history) strip.append(el('i', { className: `qw-hist-cell ${h.status}`, title: `${HIST[h.status]} ${ago(h.when)}${h.ms ? `, ${time(h.ms)}` : ''}` }));
      box.append(el('h4', { textContent: 'Earlier results' }), strip, el('small', { className: 'qw-sub', textContent: `Oldest to newest. ${d.history.length === 1 ? 'Seen once.' : `Typical time ${time(sig2.p50 ?? 0)}.`}` }));
    }
    if (d.output) box.append(el('details', { className: 'qw-syntax' }, el('summary', { textContent: 'What the run printed' }), el('pre', { className: 'qw-pre', textContent: d.output })));
    if (d.covers?.length) {
      const list = el('div', { className: 'qw-covers' });
      for (const f of d.covers.slice(0, 20)) { const b = el('button', { type: 'button', className: 'qw-loc', title: f, textContent: f }); b.addEventListener('click', () => tests.pick(f, 1)); list.append(b); }
      box.append(el('details', { className: 'qw-syntax' }, el('summary', { textContent: `Code this file ran (${d.covers.length})` }), list));
    }
    if (d.noCoverage && isLive()) box.append(el('p', { className: 'qw-sub', textContent: 'Coverage is not available for this runner, so what it covers is not known.' }));
    detailHost.replaceChildren(box);
  }
  let detailSeq = 0;

  // Up and down move between tests, o opens the file, r runs the file, q sets a failure aside, x ticks the row.
  listHost.addEventListener('keydown', (e) => {
    const here = e.target.closest?.('.qw-trow-main');
    if (!here) return;
    const all = [...listHost.querySelectorAll('.qw-trow-main')];
    const at = all.indexOf(here);
    const r = rows.find((x) => x.key === here.dataset.key);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      const next = all[Math.max(0, Math.min(all.length - 1, to))];
      next.focus();
      select(next.dataset.key);
    } else if (e.key === 'o' && r?.file) { e.preventDefault(); tests.pick(r.file, r.line || 1); }
    else if (e.key === 'r' && r && isLive()) { e.preventDefault(); tests.run({ ids: [r.unit] }); }
    else if (e.key === 'q' && r && r.kind === 'test' && (r.state === 'failed')) { e.preventDefault(); setAside([r]); }
    else if (e.key === 'x') { e.preventDefault(); const box = here.closest('.qw-trow').querySelector('input[type=checkbox]'); box.checked = !box.checked; box.dispatchEvent(new Event('change')); }
  });

  // ---- reports from other tools ----
  async function refreshCi(force = false) {
    try {
      ci = await tests.ci(force);
    } catch {
      ci = null;
    }
    if (disposed) return;
    // With no live tests running, the reports are what there is to show.
    if (!view.chosen && !live.on && ci?.summary) view.source = 'ci';
    fill();
  }

  function fill(next) {
    if (next) live = next;
    if (!isLive() && !ci?.summary) view.source = 'live';
    // Starting the tests, unless the person chose the reports, brings the live results forward.
    if (!view.chosen && live.on && view.source === 'ci') { view.source = 'live'; sig = ''; selected = null; }
    drawBar();
    drawNote();
    drawNotices();
    drawCards();
    schedule();
  }

  const off = tests.subscribe((t) => {
    const was = live;
    fill(t);
    // A run just finished: reports on disk may have changed too.
    if (was.busy && !t.busy) refreshCi();
  });
  refreshCi();
  ciTimer = setInterval(() => { if (!isLive()) refreshCi(); }, 15000);
  drawDetail(null);

  return {
    node: wrap,
    update() {},
    dispose() { disposed = true; off(); clearTimeout(timer); clearInterval(ciTimer); },
  };
}
