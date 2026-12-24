// Windows for looking into a repository: compare, file history, insights, recovery, audit.
import { codicon } from './icons.mjs';
import { commitDetails } from './graphview.mjs';
import { ago, button, changes, clickable, el, empty, fileRow, into } from './gitui.mjs';

const DAY = 86400000;
const label = (c) => `${c.subject}`;

export function commitRow(c, ctx) {
  const row = el('li', { className: 'row', title: c.hash.slice(0, 7) }, codicon('git-commit'), el('span', { className: 'name', textContent: label(c) }), el('small', { textContent: `${c.author}, ${ago(c.time)}` }));
  row.addEventListener('contextmenu', (e) => ctx.popup(e, ctx.commitMenu(c)()));
  return clickable(row, () => ctx.open('commit', { commit: c }));
}

export function compareTool(body, ctx, args) {
  let { from = 'HEAD', to = '' } = args;
  let mergeBase = true;
  let tab = 'files';
  let data = null;
  const bar = el('div', { className: 'tool-bar' });
  const tabs = el('div', { className: 'tabs' });
  const answer = el('div', { className: 'answer' });
  const list = el('ul', { className: 'tool-list' });
  body.append(bar, tabs, answer, list);

  async function pick(title, working) {
    const [branches, tags] = await Promise.all([ctx.git('branches'), ctx.git('tags')]);
    return ctx.ask(title, [working && { label: 'Working files', detail: 'including uncommitted', value: ' ' }, { label: 'Current branch', value: 'HEAD' },
      ...branches.map((b) => ({ label: b.name, detail: b.remote ? 'remote' : ago(b.time), value: b.name })), ...tags.map((t) => ({ label: t, detail: 'tag', value: t })),
      { label: 'Type a commit id…', value: '?' }].filter(Boolean)).then((v) => (v === '?' ? ctx.ask('Commit id, branch or tag') : v));
  }
  const short = (name) => (!name ? 'Working files' : name === 'HEAD' ? 'Current branch' : /^[0-9a-f]{40}$/.test(name) ? name.slice(0, 7) : name);
  function drawBar() {
    const only = el('input', { type: 'checkbox', checked: mergeBase });
    only.addEventListener('change', () => { mergeBase = only.checked; load(); });
    bar.replaceChildren(button({ icon: 'git-branch', text: short(from), title: 'Compare from', run: async () => { const v = await pick('Compare from'); if (v) { from = v.trim(); load(); } } }),
      button({ icon: 'arrow-swap', title: 'Swap sides', run: () => { if (!to) return ctx.report('Working files can only be on the right'); [from, to] = [to, from]; load(); } }),
      button({ icon: 'git-branch', text: short(to), title: 'Compare to', run: async () => { const v = await pick('Compare to', true); if (v) { to = v.trim(); load(); } } }),
      el('label', { title: 'Leave out changes made only on the left since the two separated' }, only, ' Only what the right side added'), el('span', { className: 'spacer' }),
      to && ctx.aiShown() && button({ icon: 'sparkle', text: 'Write changelog', run: async () => {
        const text = await ctx.ai('changelog', from, to);
        if (text) answer.replaceChildren(button({ icon: 'copy', title: 'Copy', run: () => ctx.api.copyText(text) }), text);
      } }));
  }
  function show() {
    const kinds = [['files', `Files (${data.files.length})`], ['ahead', `Only on ${short(to || 'HEAD')} (${data.ahead.length})`], ['behind', `Only on ${short(from)} (${data.behind.length})`]];
    tabs.replaceChildren(...kinds.map(([id, text]) => {
      const b = button({ text, run: () => { tab = id; show(); } });
      b.setAttribute('aria-pressed', tab === id);
      return b;
    }), changes(data.files.reduce((n, f) => n + f.added, 0), data.files.reduce((n, f) => n + f.removed, 0)));
    const rows = tab === 'files' ? data.files.map((f) => fileRow(f, () => ctx.openDiff({ path: f.path, between: [data.from, data.to], label: `${short(from)} → ${short(to)}` }))) : data[tab].map((c) => commitRow(c, ctx));
    list.replaceChildren(...(rows.length ? rows : [empty('No differences.')]));
  }
  const load = () => {
    drawBar();
    answer.replaceChildren();
    tabs.replaceChildren();
    return into(list, async () => { data = await ctx.git('compare', from, to, { mergeBase }); show(); });
  };
  load();
  return { refresh: (moved) => { if (!to || (moved && /HEAD/.test(from + to))) load(); } };
}

export function commitTool(body, ctx, { commit }) {
  const box = el('div', { className: 'graph-details' });
  body.append(box);
  into(box, () => commitDetails(commit, ctx));
  return {};
}

const periods = [[30, '30 days'], [90, '90 days'], [365, '1 year'], [0, 'All time']];
function periodPicker(value, change, choices = periods) {
  const select = el('select', {}, ...choices.map(([days, text]) => el('option', { value: days, textContent: text })));
  select.setAttribute('aria-label', 'Period');
  select.value = value;
  select.addEventListener('change', () => change(Number(select.value)));
  return select;
}

// Each commit to a file as a dot: when, who, and how much changed.
export function historyTool(body, ctx, { path }) {
  let days = 0;
  let table = false;
  const chart = el('div', { className: 'history' });
  const tip = el('div', { className: 'tip', hidden: true });
  const asTable = button({ icon: 'table', title: 'Show as a table', run: () => { table = !table; asTable.setAttribute('aria-pressed', table); draw(); } });
  asTable.setAttribute('aria-pressed', false);
  const summary = el('small', { className: 'summary' });
  body.append(el('div', { className: 'tool-bar' }, periodPicker(days, (d) => { days = d; load(); }), summary, el('span', { className: 'spacer' }), asTable), chart, tip);
  let commits = [];

  function draw() {
    if (!commits.length) return chart.replaceChildren(empty('No commits in this period.'));
    const open = (c) => ctx.openDiff({ path, kind: c.hash });
    if (table) {
      chart.replaceChildren(el('table', {}, el('thead', {}, el('tr', {}, ...['Date', 'Author', 'Message', 'Changes'].map((t) => el('th', { textContent: t })))),
        el('tbody', {}, ...commits.map((c) => clickable(el('tr', {}, el('td', { textContent: new Date(c.time).toLocaleDateString() }), el('td', { textContent: c.author }), el('td', { textContent: c.subject }), el('td', {}, changes(c.added, c.removed))), () => open(c))))));
      return;
    }
    const counts = new Map();
    for (const c of commits) counts.set(c.author, (counts.get(c.author) ?? 0) + 1);
    const ranked = [...counts].sort((a, b) => b[1] - a[1]);
    const names = ranked.slice(0, 11).map(([n]) => n);
    if (ranked.length > 11) names.push('Everyone else');
    const W = Math.max(420, chart.clientWidth);
    const [left, right, lane] = [150, 24, 40];
    const H = names.length * lane + 34;
    const times = commits.map((c) => c.time);
    const [min, max] = [Math.min(...times), Math.max(...times)];
    const x = (t) => (max === min ? (left + W - right) / 2 : left + 12 + ((t - min) / (max - min)) * (W - left - right - 12));
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', W);
    svg.setAttribute('height', H);
    svg.setAttribute('role', 'group');
    svg.setAttribute('aria-label', `History of ${path}`);
    const add = (tag, attrs, text) => {
      const node = document.createElementNS(svg.namespaceURI, tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
      if (text !== undefined) node.textContent = text;
      svg.append(node);
      return node;
    };
    names.forEach((name, i) => {
      const y = i * lane + lane / 2;
      add('line', { x1: left, x2: W - right, y1: y, y2: y, class: 'grid' });
      add('text', { x: left - 10, y: y + 4, 'text-anchor': 'end', class: 'who' }, name.length > 20 ? `${name.slice(0, 19)}…` : name);
    });
    const ticks = max === min ? 1 : Math.max(2, Math.min(6, Math.floor((W - left) / 130)));
    const format = max - min > 400 * DAY ? { year: 'numeric', month: 'short' } : { month: 'short', day: 'numeric' };
    let before = '';
    for (let i = 0; i < ticks; i++) {
      const t = ticks === 1 ? min : min + (i / (ticks - 1)) * (max - min);
      const text = new Date(t).toLocaleDateString(undefined, format);
      if (text !== before) add('text', { x: x(t), y: H - 10, 'text-anchor': i === ticks - 1 && ticks > 1 ? 'end' : 'middle', class: 'when' }, text);
      before = text;
    }
    const largest = Math.max(...commits.map((c) => c.added + c.removed), 1);
    // Big ones first, so small ones stay reachable on top.
    for (const c of [...commits].sort((a, b) => b.added + b.removed - a.added - a.removed).slice(0, 1500)) {
      const row = names.includes(c.author) ? names.indexOf(c.author) : names.length - 1;
      const dot = add('circle', { cx: x(c.time), cy: row * lane + lane / 2, r: 4 + Math.sqrt((c.added + c.removed) / largest) * 12, class: 'dot', tabindex: 0, role: 'button', 'aria-label': `${c.subject}, ${c.author}, ${new Date(c.time).toLocaleDateString()}, ${c.added} added, ${c.removed} removed` });
      const showTip = () => {
        tip.replaceChildren(el('strong', { textContent: c.subject }), el('div', {}, `${c.author}, ${new Date(c.time).toLocaleDateString()}  `, changes(c.added, c.removed)));
        tip.hidden = false;
        tip.style.left = `${Math.max(4, Math.min(x(c.time) - chart.scrollLeft - 60, body.clientWidth - tip.offsetWidth - 8))}px`;
        tip.style.top = `${chart.offsetTop + row * lane + lane + 6 - chart.scrollTop}px`;
      };
      dot.addEventListener('pointerenter', showTip);
      dot.addEventListener('focus', showTip);
      dot.addEventListener('pointerleave', () => { tip.hidden = true; });
      dot.addEventListener('blur', () => { tip.hidden = true; });
      dot.addEventListener('click', () => open(c));
      dot.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(c); });
    }
    chart.replaceChildren(svg);
  }
  const load = () => into(chart, async () => {
    commits = await ctx.git('timeline', path, { days });
    const people = new Set(commits.map((c) => c.author)).size;
    summary.textContent = `${commits.length}${commits.length === 3000 ? '+' : ''} commits by ${people} ${people === 1 ? 'person' : 'people'}. Larger dots changed more lines.`;
    draw();
  });
  let last = 0;
  const resize = new ResizeObserver(() => { if (Math.abs(chart.clientWidth - last) > 20) { last = chart.clientWidth; if (commits.length) draw(); } });
  resize.observe(chart);
  load();
  return { refresh: (moved) => moved && load(), dispose: () => resize.disconnect() };
}

const spell = (ms) => (ms === null ? 'None' : ms < 2 * 3600000 ? `${Math.max(1, Math.round(ms / 60000))} min` : ms < 2 * DAY ? `${Math.round(ms / 3600000)} hours` : `${Math.round(ms / DAY)} days`);

export function insightsTool(body, ctx) {
  let days = 90;
  const main = el('div', { className: 'insights', tabIndex: 0 });
  body.append(el('div', { className: 'tool-bar' }, periodPicker(days, (d) => { days = d; load(); }, periods.slice(0, 3)), el('small', { className: 'summary', textContent: 'Current branch, without merges' })), main);

  const load = () => into(main, async () => {
    const [commits, release] = await Promise.all([ctx.git('timeline', '', { days }), ctx.git('releases', { days })]);
    if (!commits.length) return empty('No commits on this branch in this period.');
    const sum = (list, f) => list.reduce((n, c) => n + f(c), 0);
    const tile = (name, value, title = '') => el('div', { className: 'tile', title }, el('small', { textContent: name }), el('strong', { textContent: value }));

    // Weeks, oldest first; empty weeks are shown as empty.
    const weeks = Math.ceil(days / 7);
    const perWeek = Array(weeks).fill(0);
    for (const c of commits) perWeek[weeks - 1 - Math.min(weeks - 1, Math.max(0, Math.floor((Date.now() - c.time) / (7 * DAY))))]++;
    const most = Math.max(...perWeek);
    const bars = el('div', { className: 'weeks' }, ...perWeek.map((n, i) => {
      const bar = el('i');
      bar.style.height = `${(n / most) * 100}%`;
      return el('span', { className: 'slot', title: `Week of ${new Date(Date.now() - (weeks - i) * 7 * DAY).toLocaleDateString()}: ${n} commits` }, bar);
    }));

    const clock = Array.from({ length: 7 }, () => Array(24).fill(0));
    for (const c of commits) { const d = new Date(c.time); clock[(d.getDay() + 6) % 7][d.getHours()]++; }
    const busiest = Math.max(...clock.flat());
    const heat = el('div', { className: 'clock' }, ...['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].flatMap((day, d) => [el('small', { textContent: day }), ...clock[d].map((n, h) => {
      const cell = el('i', { title: `${day} ${h}:00, ${n} commits` });
      if (n) cell.style.background = `color-mix(in oklab, #3987e5 ${25 + (n / busiest) * 75}%, #252526)`;
      return cell;
    })]), el('small'), ...Array.from({ length: 24 }, (_, h) => el('small', { textContent: h % 6 ? '' : `${h}` })));

    const people = new Map();
    const files = new Map();
    for (const c of commits) {
      const p = people.get(c.author) ?? { commits: 0, added: 0, removed: 0, last: 0 };
      people.set(c.author, { commits: p.commits + 1, added: p.added + c.added, removed: p.removed + c.removed, last: Math.max(p.last, c.time) });
      for (const f of c.files) {
        const entry = files.get(f) ?? new Map();
        entry.set(c.author, (entry.get(c.author) ?? 0) + 1);
        files.set(f, entry);
      }
    }
    const top = [...people].sort((a, b) => b[1].commits - a[1].commits);
    const meter = (n, of) => { const i = el('i', { className: 'meter' }); i.style.width = `${(n / of) * 80}px`; return i; };
    const hot = [...files].map(([path, by]) => ({ path, total: [...by.values()].reduce((a, b) => a + b, 0), by })).sort((a, b) => b.total - a.total).slice(0, 15);
    const table = (heads, rows) => el('table', {}, el('thead', {}, el('tr', {}, ...heads.map((t) => el('th', { textContent: t })))), el('tbody', {}, ...rows));
    const cells = (...values) => values.map((v) => el('td', {}, v));
    const capped = commits.length === 3000;
    return [
      el('div', { className: 'tiles' }, tile('Commits', `${commits.length.toLocaleString()}${capped ? '+' : ''}`, capped ? 'Only the latest 3,000 are counted' : ''), tile('Contributors', people.size),
        tile('Lines added', sum(commits, (c) => c.added).toLocaleString()), tile('Lines removed', sum(commits, (c) => c.removed).toLocaleString()),
        tile('Tagged releases', release.count, 'Tags on this branch created in this period'), tile('Commit to release', spell(release.leadTime), 'Median time from a commit to the first tag containing it')),
      el('section', {}, el('h2', { textContent: 'Commits per week' }), bars),
      el('section', {}, el('h2', { textContent: 'When commits are made' }), heat),
      el('section', {}, el('h2', { textContent: 'Contributors' }), table(['Name', 'Commits', 'Lines', 'Last commit'], top.slice(0, 25).map(([name, p]) => el('tr', {}, ...cells(name, el('span', {}, meter(p.commits, top[0][1].commits), ` ${p.commits}`), changes(p.added, p.removed), ago(p.last)))))),
      el('section', {}, el('h2', { textContent: 'Most changed files' }), table(['File', 'Commits', 'Mostly changed by'], hot.map((f) => {
        const [name, n] = [...f.by].sort((a, b) => b[1] - a[1])[0];
        return clickable(el('tr', { title: 'Open its visual history' }, ...cells(f.path, String(f.total), `${name} (${Math.round((n / f.total) * 100)}%)`)), () => ctx.open('history', { path: f.path }));
      }))),
    ];
  });
  load();
  return { refresh: () => {} }; // heavy on a large repository, so only on request
}

export function recoveryTool(body, ctx) {
  const list = el('ul', { className: 'tool-list' });
  body.append(el('p', { className: 'intro', textContent: 'Where this branch has been, and uncommitted work saved before a discard, hard reset or stash deletion. The last 50 copies are kept.' }), list);
  const load = () => into(list, async () => {
    const items = await ctx.git('recovery');
    if (!items.length) return empty('Nothing to recover yet.');
    return items.map((r) => el('li', { className: 'row', title: `${r.hash.slice(0, 7)}, ${new Date(r.time).toLocaleString()}` }, codicon(r.kind === 'backup' ? 'archive' : 'history'), el('span', { className: 'name', textContent: r.subject }), el('small', { textContent: `${r.hash.slice(0, 7)}, ${ago(r.time)}` }),
      r.kind === 'backup' && button({ text: 'Bring files back', run: async () => {
        if (await ctx.confirm('Put these files back as uncommitted changes? Files with the same name are overwritten; their current state is saved first.', { ok: 'Bring back' })) ctx.act('Bring files back', () => ctx.git('recoverFiles', r.hash)).then(load);
      } }),
      button({ text: 'Branch here', run: async () => { const n = await ctx.ask('New branch name'); if (n) ctx.act('Create branch', () => ctx.git('createBranch', n, r.hash)); } })));
  });
  load();
  return { refresh: load };
}

export function auditTool(body, ctx, { context, database } = {}) {
  const main = el('div', { className: 'insights', tabIndex: 0 });
  body.append(main);
  const load = () => into(main, async () => {
    const { file, entries } = await (database ? ctx.api.dbAudit(database) : context ? ctx.api.kubeAudit(context) : ctx.api.auditLog());
    return [el('p', { className: 'intro', textContent: `Every change made from this app to ${database ?? context ?? 'this repository'}. Saved in ${file}` }),
      entries.length ? el('table', {}, el('thead', {}, el('tr', {}, ...['Time', 'User', 'Action', 'Details', 'Result'].map((t) => el('th', { textContent: t })))),
        el('tbody', {}, ...entries.map((e) => el('tr', {}, ...[new Date(e.time).toLocaleString(), e.user, e.operation, e.details.filter(Boolean).join(', '), e.error ? `${e.result}: ${e.error}` : e.result].map((t) => el('td', { textContent: t })))))) : empty('No changes yet.')];
  });
  load();
  return { refresh: load };
}

// ---- pull requests ----
export function pullsTool(body, ctx) {
  const main = el('div', { className: 'insights', tabIndex: 0 });
  body.append(main);
  let at = null;

  function connect(problem = '') {
    const user = el('input', { placeholder: 'Account email', autocomplete: 'off' });
    const token = el('input', { type: 'password', placeholder: 'Token', autocomplete: 'off' });
    user.setAttribute('aria-label', 'Account email');
    token.setAttribute('aria-label', 'Token');
    const error = el('p', { className: 'bad', textContent: problem });
    const bitbucket = at.kind === 'bitbucket';
    const form = el('form', { className: 'connect' }, el('h2', { textContent: `Connect to ${at.name} (${at.host})` }),
      el('p', { textContent: bitbucket ? 'Create an Atlassian API token with scopes for Bitbucket: read user, read repository, and read and write pull requests. Enter it with your Atlassian account email. For a repository access token, leave the email empty.'
        : at.kind === 'gitlab' ? 'Create a personal access token with the api scope (it reads and writes merge requests and comments), and enter it here. The email is not needed.'
          : 'Create a fine-grained personal access token with read and write access to pull requests, and read access to checks.' }),
      bitbucket && user, token, error, el('button', { className: 'text primary', textContent: 'Connect' }));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      error.textContent = 'Checking…';
      try {
        const { kept } = await ctx.api.pullsConnect(bitbucket ? user.value : '', token.value);
        ctx.report(kept ? `Connected to ${at.name}` : `Connected to ${at.name} until the app closes; this system has no keyring to store the token safely`);
        load();
      } catch (err) {
        error.textContent = err.message.replace(/^.*?Error: /, '');
      }
    });
    return form;
  }

  async function checkout(p) {
    if (p.fork) return ctx.report('This pull request comes from a fork; open it in the browser');
    await ctx.act(`Check out ${p.from}`, async () => { await ctx.git('fetch'); await ctx.git('switchBranch', `origin/${p.from}`, { remote: true }); });
  }

  function row(p) {
    const builds = el('div', { className: 'builds' });
    const thread = el('div', { className: 'thread' });
    const li = el('li', { className: 'pull' }, el('div', {}, codicon(p.draft ? 'git-pull-request-draft' : 'git-pull-request'), el('strong', { textContent: p.title }), el('small', { textContent: `#${p.id}` }), p.draft && el('span', { className: 'ref', textContent: 'draft' }),
      p.approvals > 0 && el('span', { className: 'ref good-bg', textContent: `${p.approvals} approved` }), p.changesRequested && el('span', { className: 'ref bad-bg', textContent: 'changes requested' })),
    el('small', { textContent: `${p.author}, ${p.from} → ${p.to}, ${ago(p.updated)}${p.comments ? `, ${p.comments} comments` : ''}` }),
    el('div', { className: 'pull-actions' }, button({ text: 'Open', run: () => ctx.openUrl(p.url) }), button({ text: 'Compare', run: () => ctx.act('Fetch', () => ctx.git('fetch')).then((ok) => ok && ctx.open('compare', { from: `origin/${p.to}`, to: `origin/${p.from}` })) }),
      button({ text: 'Check out', run: () => checkout(p) }), button({ text: 'Comments', run: () => into(thread, () => discussion(p, thread)) }), button({ text: 'Builds', run: () => into(builds, async () => {
        const found = await ctx.api.pulls('builds', p.id);
        return found.length ? found.map((b) => clickable(el('span', { className: `build ${b.state}` }, codicon({ passed: 'pass', failed: 'error', running: 'sync' }[b.state]), ` ${b.name}: ${b.state}`), () => b.url && ctx.openUrl(b.url))) : empty('No builds.');
      }) }),
      !p.mine && button({ text: 'Approve', run: async () => {
        if (!(await ctx.confirm(`Approve "${p.title}" (#${p.id}) on ${at.name}? The author will be told.`, { ok: 'Approve' }))) return;
        await ctx.act('Approve', () => ctx.api.pulls('approve', p.id));
        load();
      } })), builds, thread);
    li.dataset.pull = p.id;
    return li;
  }

  // The conversation on one pull request, and a box for adding to it, on a line of a file if wanted.
  async function discussion(p, thread) {
    const found = await ctx.api.pulls('comments', p.id);
    const reload = () => into(thread, () => discussion(p, thread));
    const rows = found.map((c) => el('li', { className: `comment${c.replyTo ? ' reply' : ''}`, 'data-comment': c.id },
      el('div', { className: 'comment-head' }, el('strong', { textContent: c.author || 'someone' }), el('small', { textContent: ago(c.time) }),
        c.path && button({ text: `${c.path}:${c.line ?? '?'}`, title: c.outdated ? 'On code that has changed since' : 'Open this file at this line', run: () => c.line && ctx.openFile(c.path, { line: c.line, col: 0, length: 0 }) }),
        c.outdated && el('span', { className: 'ref', textContent: 'outdated' }), c.url && button({ icon: 'link-external', title: 'Open in the browser', run: () => ctx.openUrl(c.url) })),
      el('div', { className: 'comment-body', textContent: c.body })));
    const text = el('textarea', { placeholder: 'Write a comment', rows: 3 });
    text.setAttribute('aria-label', 'Comment');
    const file = el('input', { placeholder: 'File, to comment on a line (optional)', spellcheck: false });
    file.setAttribute('aria-label', 'File to comment on');
    const line = el('input', { type: 'number', min: 1, placeholder: 'Line' });
    line.setAttribute('aria-label', 'Line to comment on');
    const send = button({ text: 'Comment', primary: true, run: async () => {
      const onLine = file.value.trim();
      if (onLine && !(Number(line.value) >= 1)) return ctx.report('Give the line number as well');
      const sent = await ctx.act('Comment', () => ctx.api.pulls('comment', p.id, { body: text.value, ...(onLine ? { path: onLine, line: Number(line.value) } : {}) }));
      if (sent) reload();
    } });
    return [el('ul', { className: 'comments' }, ...(rows.length ? rows : [empty('No comments yet.')])), el('div', { className: 'comment-form' }, text, el('div', { className: 'comment-where' }, file, line, send))];
  }

  async function create() {
    const branch = ctx.state()?.branch;
    const targets = (await ctx.git('branches')).filter((b) => b.remote && !b.name.endsWith(`/${branch}`)).map((b) => ({ label: b.name.slice(b.name.indexOf('/') + 1), value: b.name }));
    if (!branch) return ctx.report('Switch to a branch first');
    if (!targets.length) return ctx.report('Push or fetch first, so there is a branch to merge into');
    const into = await ctx.ask(`Merge "${branch}" into`, targets);
    if (into) ctx.open('newpull', { from: branch, to: into, host: at.name });
  }

  const load = () => into(main, async () => {
    at = await ctx.api.pulls('remote');
    if (!at) return empty('This repository has no GitHub, GitLab or Bitbucket remote. For a server your company runs, add it under “Self-hosted servers” in settings.');
    let all;
    try {
      all = await ctx.api.pulls('list');
    } catch (err) {
      const text = err.message.replace(/^.*?Error: /, '');
      if (/^Connect to|did not accept|not allowed|no such repository/.test(text)) return connect(/^Connect to/.test(text) ? '' : text);
      throw err;
    }
    const groups = [['Waiting for your review', all.filter((p) => p.waiting)], ['Yours', all.filter((p) => p.mine)], ['Others', all.filter((p) => !p.waiting && !p.mine)]].filter(([, l]) => l.length);
    return [el('div', { className: 'tool-bar' }, el('strong', { textContent: `${at.owner}/${at.repo}` }), el('span', { className: 'spacer' }), button({ icon: 'git-pull-request-create', text: 'New pull request', primary: true, run: create }), button({ icon: 'refresh', title: 'Refresh', run: load }),
      button({ icon: 'sign-out', title: `Disconnect from ${at.name}`, run: async () => { if (await ctx.confirm(`Forget the ${at.name} token?`, { ok: 'Forget' })) { await ctx.api.pullsDisconnect(); load(); } } })),
    ...(groups.length ? groups.map(([name, list]) => el('section', {}, el('h2', { textContent: `${name} (${list.length})` }), el('ul', { className: 'pull-list' }, ...list.map(row)))) : [empty('No open pull requests.')])];
  });
  load();
  return { refresh: () => {} };
}

export function newPullTool(body, ctx, { from, to, host }) {
  const target = to.slice(to.indexOf('/') + 1);
  const title = el('input', { placeholder: 'Title' });
  const text = el('textarea', { rows: 10, placeholder: 'Description' });
  title.setAttribute('aria-label', 'Title');
  text.setAttribute('aria-label', 'Description');
  const draft = el('input', { type: 'checkbox' });
  body.append(el('div', { className: 'connect' }, el('p', { textContent: `${from} → ${target}` }), title, text, el('label', {}, draft, ' Draft'),
    el('div', { className: 'tool-foot' }, ctx.aiShown() && button({ icon: 'sparkle', text: 'Write it for me', run: async () => {
      const answer = await ctx.ai('pull', to, from);
      if (!answer) return;
      const [first, ...rest] = answer.split('\n');
      title.value = first;
      text.value = rest.join('\n').trim();
    } }), el('span', { className: 'spacer' }), button({ text: 'Create', primary: true, run: async () => {
      if (!(await ctx.confirm(`Push "${from}" and create this pull request on ${host}? Your team will see it.`, { ok: 'Create' }))) return;
      let url;
      const ok = await ctx.act('Create pull request', async () => {
        await ctx.git('push');
        url = await ctx.api.pulls('create', { title: title.value, description: text.value, from, to: target, draft: draft.checked });
      });
      if (ok) { ctx.close(); ctx.openUrl(url); }
    } }))));
  return {};
}
