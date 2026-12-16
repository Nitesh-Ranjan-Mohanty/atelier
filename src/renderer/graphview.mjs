// The commit graph window. Only the rows on screen exist, so history size does not matter.
import { codicon } from './icons.mjs';
import { lanes } from './gitgraph.mjs';
import { ago, button, changes, clean, clickable, el, empty, fileRow, into, linkify } from './gitui.mjs';

const ROW = 24;
const PAGE = 1000;
const LANES = 14; // wider history is drawn up to here
export const COLORS = ['#3794ff', '#e2c08d', '#73c991', '#c586c0', '#f88070', '#4ec9b0'];
const NS = 'http://www.w3.org/2000/svg';

export function drawLanes(row, width, height = 22) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'graph');
  svg.setAttribute('width', width * 10 + 4);
  svg.setAttribute('height', height);
  const x = (lane) => Math.min(lane, width) * 10 + 7;
  const add = (tag, attrs) => {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    svg.append(node);
  };
  const mid = height / 2;
  for (const l of row.lines) {
    if (Math.min(l.from, l.to) >= width) continue;
    const [y1, y2] = l.half === 'top' ? [0, mid] : l.half === 'bottom' ? [mid, height] : [0, height];
    const lane = l.half === 'bottom' ? l.to : l.from;
    add('path', { d: `M${x(l.from)} ${y1} C${x(l.from)} ${(y1 + y2) / 2} ${x(l.to)} ${(y1 + y2) / 2} ${x(l.to)} ${y2}`, stroke: COLORS[lane % COLORS.length], fill: 'none', 'stroke-width': 1.5 });
  }
  if (row.col < width) add('circle', { cx: x(row.col), cy: mid, r: 4, fill: COLORS[row.col % COLORS.length] });
  return svg;
}

export function refBadges(refs) {
  return refs.filter((r) => !r.endsWith('/HEAD')).map((ref) => {
    const tag = ref.startsWith('tag: ');
    const name = ref.replace(/^tag: |^HEAD -> /, '');
    return el('span', { className: `ref${tag ? ' tag' : ''}${ref.startsWith('HEAD') ? ' head' : ''}`, textContent: name, title: name });
  });
}

// Message, author, files and actions for one commit.
export async function commitDetails(c, ctx) {
  const [{ message, files }, signed, stat] = await Promise.all([ctx.git('details', c.hash), ctx.git('signature', c.hash), ctx.git('stats', [c.hash])]);
  const answer = el('div', { className: 'answer' });
  const sum = stat[c.hash];
  return [
    el('div', { className: 'detail-head' }, el('strong', { textContent: c.hash.slice(0, 7) }), ...refBadges(c.refs), el('span', { className: 'spacer' }),
      button({ icon: 'copy', title: 'Copy commit id', run: () => ctx.api.copyText(c.hash) }),
      button({ icon: 'compare-changes', title: 'Compare with the current branch', run: () => ctx.open('compare', { from: c.hash, to: 'HEAD' }) }),
      button({ icon: 'ellipsis', title: 'More actions', run: (e) => ctx.popup(e, ctx.commitMenu(c)()) })),
    el('p', { className: 'message' }, linkify(message, ctx.settings()['git.autolinks'], ctx.openUrl)),
    el('small', { textContent: `${c.author} <${c.email}>, ${new Date(c.time).toLocaleString()}` }),
    signed && el('small', { className: signed.code === 'G' ? 'good' : signed.code === 'B' ? 'bad' : '' }, codicon(signed.code === 'G' ? 'verified' : 'unverified'), ` ${signed.text}${signed.signer ? ` by ${signed.signer}` : ''}`),
    ctx.aiShown() && button({ icon: 'sparkle', text: 'Explain this commit', run: async () => {
      const text = await ctx.ai('explain', c.hash);
      if (text) answer.textContent = text;
    } }),
    answer,
    el('div', { className: 'detail-files' }, el('small', {}, `${files.length} file${files.length === 1 ? '' : 's'} `, sum && changes(sum.added, sum.removed)),
      el('ul', {}, ...files.map((f) => fileRow(f, () => ctx.openDiff({ path: f.path, from: f.from, kind: c.hash }))))),
  ].filter(Boolean);
}

export function graphTool(body, ctx) {
  let commits = [];
  let rows = [];
  let shown = []; // commits listed: all of them, or the search results
  let width = 1;
  let selected = null;
  let complete = false;
  let loading = false;
  let searching = '';
  let scope = '';
  let turn = 0;
  const sizes = new Map(); // hash -> changed lines

  const query = el('input', { type: 'search', placeholder: 'Search commits: words, author:ana, file:*.go, change:text, after:2026-01-01', spellcheck: false });
  query.setAttribute('aria-label', 'Search commits');
  const summary = el('small', { className: 'summary' });
  summary.setAttribute('role', 'status');
  const scopeButton = button({ icon: 'git-branch', text: 'All branches', title: 'Show one branch', run: pickScope });
  const bar = el('div', { className: 'tool-bar' }, query, scopeButton, summary,
    button({ icon: 'target', title: 'Go to the current commit', run: () => goTo(ctx.state()?.head) }), button({ icon: 'refresh', title: 'Refresh', run: () => load(true) }));
  const activity = el('div', { className: 'activity', title: 'Commits over time. Click to go there.' });
  const head = el('div', { className: 'graph-head graph-row' }, ...['Branch / tag', 'Graph', 'Message', 'Author', 'Changes', 'Date', 'Commit'].map((t) => el('span', { textContent: t })));
  const list = el('div', { className: 'graph-list', tabIndex: 0 });
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Commits');
  const space = el('div', { className: 'graph-space' });
  list.append(space);
  const details = el('div', { className: 'graph-details' }, empty('Select a commit. Ctrl+click a second one to compare them.'));
  body.append(bar, activity, el('div', { className: 'graph-main' }, el('div', { className: 'graph-left' }, head, list), details));

  async function pickScope() {
    const branches = await ctx.git('branches');
    const choice = await ctx.ask('Show which branch?', [{ label: 'All branches', value: ' ' }, ...branches.map((b) => ({ label: b.name, detail: b.current ? 'current' : b.remote ? 'remote' : '', value: b.name }))]);
    if (!choice) return;
    scope = choice.trim();
    scopeButton.lastChild.textContent = scope || 'All branches';
    load(true);
  }

  async function load(fresh = false) {
    if (loading && !fresh) return;
    const mine = ++turn;
    loading = true;
    list.setAttribute('aria-busy', 'true');
    try {
      const keep = fresh ? Math.min(5000, Math.max(PAGE, commits.length)) : PAGE;
      const next = await ctx.git('graph', { limit: keep, skip: fresh ? 0 : commits.length, scope });
      if (mine !== turn) return;
      commits = fresh ? next : [...commits, ...next];
      complete = next.length < keep;
      rows = lanes(commits);
      width = Math.min(LANES, Math.max(1, ...rows.slice(0, 5000).map((r) => r.width)));
      if (searching) await find();
      else show(commits);
      drawActivity();
    } catch (err) {
      if (mine === turn) summary.textContent = clean(err);
    } finally {
      if (mine === turn) { loading = false; list.removeAttribute('aria-busy'); }
    }
  }

  function show(next) {
    shown = next;
    const wip = !searching && ctx.state()?.changes.length;
    summary.textContent = searching ? `${next.length}${next.length === 500 ? '+' : ''} found` : `${commits.length.toLocaleString()}${complete ? '' : '+'} commits${wip ? `, ${wip} uncommitted` : ''}`;
    space.style.height = `${shown.length * ROW}px`;
    list.style.setProperty('--graph', `${searching ? 20 : width * 10 + 8}px`);
    head.style.setProperty('--graph', `${Math.max(44, searching ? 20 : width * 10 + 8)}px`);
    list.style.setProperty('--graph', head.style.getPropertyValue('--graph'));
    draw();
  }

  async function find() {
    const text = query.value.trim();
    searching = text;
    if (!text) return show(commits);
    summary.textContent = 'Searching…';
    const found = await ctx.git('searchCommits', text).catch((err) => { summary.textContent = clean(err); return null; });
    if (found && searching === text) { list.scrollTop = 0; show(found); }
  }

  function draw() {
    const first = Math.max(0, Math.floor(list.scrollTop / ROW) - 8);
    const last = Math.min(shown.length, first + Math.ceil((list.clientHeight || 600) / ROW) + 16);
    const nodes = [];
    for (let i = first; i < last; i++) nodes.push(rowOf(i));
    space.replaceChildren(...nodes);
    const missing = shown.slice(first, last).map((c) => c.hash).filter((h) => !sizes.has(h));
    if (missing.length) measure(missing);
    if (!complete && !searching && last > shown.length - 100) load();
  }

  let pending = null;
  function measure(ids) {
    clearTimeout(pending);
    pending = setTimeout(async () => {
      const stats = await ctx.git('stats', ids).catch(() => ({}));
      for (const id of ids) sizes.set(id, stats[id] ?? { files: 0, added: 0, removed: 0 });
      draw();
    }, 120);
  }

  function sizeBar(hash) {
    const size = sizes.get(hash);
    if (!size) return el('span');
    const total = size.added + size.removed;
    const long = total ? Math.max(4, Math.min(48, Math.log10(total + 1) * 14)) : 0;
    const cell = el('span', { className: 'size', title: `${size.files} files, ${size.added} added, ${size.removed} removed` }, el('small', { textContent: size.files || '' }));
    if (total) cell.append(el('i', { className: 'plus', style: `width:${(long * size.added) / total}px` }), el('i', { className: 'minus', style: `width:${(long * size.removed) / total}px` }));
    return cell;
  }

  function rowOf(i) {
    const c = shown[i];
    const row = el('div', { className: `graph-row${c.hash === selected?.hash ? ' selected' : ''}`, id: `graph-${c.hash}` });
    row.style.top = `${i * ROW}px`;
    row.dataset.hash = c.hash;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', c.hash === selected?.hash);
    row.append(el('span', { className: 'refs' }, ...refBadges(c.refs)), el('span', {}, searching ? codicon('git-commit') : drawLanes(rows[i], width, ROW)),
      el('span', { className: 'subject', textContent: c.subject, title: c.subject }), el('span', { textContent: c.author, title: c.email }), sizeBar(c.hash),
      el('span', { textContent: ago(c.time), title: new Date(c.time).toLocaleString() }), el('span', { className: 'id', textContent: c.hash.slice(0, 7) }));
    row.addEventListener('click', (e) => (e.ctrlKey && selected ? ctx.open('compare', { from: selected.hash, to: c.hash }) : select(c)));
    row.addEventListener('contextmenu', (e) => { select(c); ctx.popup(e, ctx.commitMenu(c)()); });
    return row;
  }

  function select(c) {
    selected = c;
    list.setAttribute('aria-activedescendant', `graph-${c.hash}`);
    draw();
    into(details, () => commitDetails(c, ctx));
  }

  function goTo(hash) {
    const i = shown.findIndex((c) => c.hash === hash);
    if (i < 0) return ctx.report('That commit is not in the loaded part of the graph');
    list.scrollTop = i * ROW - list.clientHeight / 2;
    select(shown[i]);
  }

  // Commits per slice of time, newest on the left like the list is newest on top.
  function drawActivity() {
    if (commits.length < 2) return activity.replaceChildren();
    const times = commits.map((c) => c.time);
    const [max, min] = [Math.max(...times), Math.min(...times)];
    const n = 120;
    const bins = Array.from({ length: n }, () => ({ count: 0, first: -1 }));
    commits.forEach((c, i) => {
      const bin = bins[Math.min(n - 1, Math.floor(((max - c.time) / (max - min || 1)) * n))];
      bin.count++;
      if (bin.first < 0) bin.first = i;
    });
    const top = Math.max(...bins.map((b) => b.count));
    activity.replaceChildren(...bins.map((b, i) => {
      const bar = el('i', { title: b.count ? `${new Date(max - ((i + 0.5) / n) * (max - min)).toLocaleDateString()}: ${b.count} commits` : '' });
      bar.style.height = `${b.count ? Math.max(8, Math.sqrt(b.count / top) * 100) : 0}%`;
      const hit = el('span', { className: 'slot', title: bar.title }, bar);
      if (b.count) hit.addEventListener('click', () => { if (!searching) { list.scrollTop = b.first * ROW; list.focus(); } });
      return hit;
    }));
  }

  list.addEventListener('scroll', draw);
  list.addEventListener('keydown', (e) => {
    const at = shown.findIndex((c) => c.hash === selected?.hash);
    const page = Math.floor(list.clientHeight / ROW) - 1;
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, PageDown: at + page, PageUp: at - page, Home: 0, End: shown.length - 1 }[e.key];
    if (to === undefined || !shown.length) return;
    e.preventDefault();
    const i = Math.max(0, Math.min(shown.length - 1, to));
    if (i * ROW < list.scrollTop) list.scrollTop = i * ROW;
    else if ((i + 1) * ROW > list.scrollTop + list.clientHeight) list.scrollTop = (i + 1) * ROW - list.clientHeight;
    select(shown[i]);
  });
  let typing;
  query.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(find, 350); });
  query.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(typing); find(); } });
  const resize = new ResizeObserver(draw);
  resize.observe(list);
  load(true);
  return { refresh: (moved) => (moved ? load(true) : searching || show(commits)), dispose: () => { turn++; resize.disconnect(); clearTimeout(pending); } };
}
