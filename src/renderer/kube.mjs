// The Kubernetes windows: browse a cluster, follow logs, edit objects.
import { EditorView, lineNumbers } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { basicSetup } from 'codemirror';
import { yaml } from '@codemirror/lang-yaml';
import { MergeView } from '@codemirror/merge';
import { vscodeDark } from '@uiw/codemirror-theme-vscode';
import { codicon } from './icons.mjs';
import { ago, button, clean, clickable, el, empty, into } from './gitui.mjs';

const ROW = 24;
const GROUPS = [
  ['Workloads', ['pods', 'deployments', 'statefulsets', 'daemonsets', 'replicasets', 'jobs', 'cronjobs']],
  ['Config', ['configmaps', 'secrets', 'horizontalpodautoscalers', 'poddisruptionbudgets', 'resourcequotas', 'limitranges']],
  ['Network', ['services', 'ingresses', 'networkpolicies', 'endpointslices']],
  ['Storage', ['persistentvolumeclaims', 'persistentvolumes', 'storageclasses']],
  ['Access', ['serviceaccounts', 'roles', 'rolebindings', 'clusterroles', 'clusterrolebindings']],
  ['Cluster', ['nodes', 'namespaces', 'events']],
];
const TITLES = { configmaps: 'Config maps', horizontalpodautoscalers: 'Autoscalers', poddisruptionbudgets: 'Disruption budgets', resourcequotas: 'Resource quotas', limitranges: 'Limit ranges', networkpolicies: 'Network policies', endpointslices: 'Endpoint slices',
  persistentvolumeclaims: 'Volume claims', persistentvolumes: 'Volumes', storageclasses: 'Storage classes', serviceaccounts: 'Service accounts', rolebindings: 'Role bindings', clusterroles: 'Cluster roles', clusterrolebindings: 'Cluster role bindings',
  statefulsets: 'Stateful sets', daemonsets: 'Daemon sets', replicasets: 'Replica sets', cronjobs: 'Cron jobs' };
const titleOf = (r) => TITLES[r.plural] ?? r.plural[0].toUpperCase() + r.plural.slice(1);
const builtIn = (r) => r.group === '' || !r.group.includes('.') || r.group.endsWith('.k8s.io');

// "3d" like kubectl, from a date.
export function age(created) {
  const s = Math.max(0, (Date.now() - Date.parse(created)) / 1000);
  return s < 120 ? `${Math.floor(s)}s` : s < 7200 ? `${Math.floor(s / 60)}m` : s < 172800 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
}
const cpu = (n) => (n < 1 ? `${Math.round(n * 1000)}m` : n.toFixed(1));
const bytes = (n) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.round(n / 1024 ** 2)} MB`);
const tone = (text) => (/^(Running|Ready|Active|Bound|Available|deployed|Normal)\b/.test(text) ? 'good' : /^(Completed|Succeeded|superseded)\b/.test(text) ? 'calm' : /Crash|Err|Fail|BackOff|Evicted|NotReady|OOM|Invalid|Lost|failed|Unknown/.test(text) ? 'bad' : /Pending|Creating|Init|Terminating|Waiting|Warning|pending|Scheduling/.test(text) ? 'warn' : '');
const plain = (err) => clean(err);

// Streams are numbered by the main process; a first message can beat the number here.
const listeners = new Map();
const early = new Map();
let listening = false;
function listen(api) {
  if (listening) return;
  listening = true;
  const pass = (kind) => (id, ...args) => {
    const to = listeners.get(id);
    if (to) return to(kind, ...args);
    if (early.size > 50) early.clear();
    early.set(id, [...(early.get(id) ?? []), [kind, ...args]]);
  };
  api.onKubeList(pass('list'));
  api.onKubeRows(pass('rows'));
  api.onKubeTrouble(pass('trouble'));
  api.onKubeLogs(pass('logs'));
}
function hear(id, fn) {
  listeners.set(id, fn);
  for (const args of early.get(id) ?? []) fn(...args);
  early.delete(id);
}

const logins = new Set(); // open windows that want to show a sign-in code
const forwardViews = new Set();

export function kubeTool(body, ctx) {
  const { api } = ctx;
  const kube = (op, ...args) => api.kube(op, ...args);
  listen(api);
  if (!logins.started) {
    logins.started = true;
    api.onKubeLogin((...a) => { for (const f of logins) f(...a); });
    api.onKubeForwards((list) => { for (const f of forwardViews) f(list); });
  }

  let at = null; // the connected context: { name, local, writable, lockable, resources, version }
  let namespace = '';
  let view = null; // { kind: 'overview' | 'helm' | 'resource', resource }
  let stream = 0;
  let rows = new Map();
  let columns = [];
  let shown = [];
  let use = null;
  let sort = null;
  let selected = null;
  let turn = 0;
  let closed = false;

  const top = el('div', { className: 'tool-bar' });
  const nav = el('nav', { className: 'kube-nav' });
  nav.setAttribute('aria-label', 'Resources');
  const main = el('div', { className: 'kube-main' });
  const side = el('div', { className: 'kube-side', hidden: true, tabIndex: 0 });
  const forwards = el('div', { className: 'kube-forwards', hidden: true });
  body.append(top, el('div', { className: 'kube-body' }, nav, main, side), forwards);

  // Where it matters, the cluster's name is part of the question; away from home it has to be typed.
  async function sure(question, name, ok) {
    if (at.local) return ctx.confirm(`${question} (${at.name})`, { ok, danger: true });
    const typed = await ctx.ask(`${question} This is ${at.name}. Type ${name} to go on`);
    if (typed !== null && typed !== name) ctx.report('That was not the name, so nothing was done');
    return typed === name;
  }
  const act = async (label, work) => {
    ctx.report(`${label}…`);
    try { const r = await work(); ctx.report(`${label}: done`); return r ?? true; } catch (err) { ctx.report(`${label} failed: ${plain(err)}`); return null; }
  };

  // ---- choosing a cluster ----
  async function choose() {
    leave();
    at = null;
    nav.replaceChildren();
    side.hidden = true;
    top.replaceChildren(el('strong', { textContent: 'Choose a cluster' }), el('small', { className: 'summary', textContent: 'Nothing is contacted until you pick one' }), el('span', { className: 'spacer' }), button({ icon: 'refresh', title: 'Read the kubeconfig again', run: choose }));
    await into(main, async () => {
      const list = await kube('contexts');
      if (!list.length) return empty('Your kubeconfig has no contexts.');
      return el('ul', { className: 'tool-list' }, ...list.map((c) => {
        const row = clickable(el('li', { className: 'kube-context' }, codicon(c.local ? 'vm' : 'cloud'), el('div', {}, el('strong', { textContent: c.name }), el('small', { textContent: c.server })),
          el('span', { className: `pill ${c.writable ? '' : 'calm'}`, textContent: c.local ? 'this computer' : c.writable ? 'changes allowed' : 'read-only' })), () => connect(c));
        row.dataset.context = c.name;
        return row;
      }));
    });
  }

  async function connect(c) {
    const mine = ++turn;
    const code = el('div', { className: 'kube-login' });
    main.replaceChildren(el('div', { className: 'connect' }, el('p', { textContent: `Connecting to ${c.name}…` }), code, button({ text: 'Cancel', run: () => { turn++; kube('disconnect', c.name); choose(); } })));
    const onLogin = (context, url, text) => {
      if (context !== c.name) return;
      code.replaceChildren(el('p', { textContent: 'This cluster wants you to sign in. Open the page and enter this code:' }), el('strong', { textContent: text }),
        el('div', { className: 'pull-actions' }, button({ text: 'Copy code', run: () => api.copyText(text) }), button({ text: 'Open page', primary: true, run: () => ctx.openUrl(url) }), button({ text: 'Copy address', run: () => api.copyText(url) })));
    };
    logins.add(onLogin);
    try {
      const found = await kube('connect', c.name);
      if (mine !== turn || closed) return;
      at = { ...c, ...found };
      namespace = found.namespaces.includes(c.namespace) ? c.namespace : '';
      drawTop();
      drawNav();
      open({ kind: 'overview' });
      kube('forwards').then(drawForwards);
    } catch (err) {
      if (mine === turn) main.replaceChildren(el('div', { className: 'connect' }, el('p', { className: 'bad', textContent: plain(err) }), el('div', { className: 'pull-actions' }, button({ text: 'Try again', primary: true, run: () => connect(c) }), button({ text: 'Back', run: choose }))));
    } finally {
      logins.delete(onLogin);
    }
  }

  function drawTop() {
    const spaces = el('select', { title: 'Namespace' }, el('option', { value: '', textContent: 'All namespaces' }), ...at.namespaces.map((n) => el('option', { value: n, textContent: n })));
    spaces.setAttribute('aria-label', 'Namespace');
    spaces.value = namespace;
    spaces.addEventListener('change', () => { namespace = spaces.value; open(view); });
    const lock = !at.writable ? button({ icon: 'lock', text: 'Read-only', title: at.lockable ? 'Allow changes to this cluster until the app closes' : 'Your organisation decides this', className: 'kube-lock', run: async () => {
      if (!at.lockable) return ctx.report('Your organisation decides which clusters can be changed');
      if (await sure('Allow changes to this cluster until the app closes?', at.name, 'Allow')) { at.writable = await kube('unlock', at.name, true); ctx.report(`Changes to ${at.name} are allowed until the app closes`); drawTop(); details(); }
    } }) : !at.local ? button({ icon: 'unlock', text: 'Changes allowed', title: 'Make it read-only again', className: 'kube-lock open', run: async () => { at.writable = await kube('unlock', at.name, false); ctx.report(`${at.name} is read-only again`); drawTop(); details(); } }) : null;
    top.replaceChildren(button({ icon: at.local ? 'vm' : 'cloud', text: at.name, title: 'Switch cluster', className: 'kube-name', run: choose }), el('small', { textContent: at.version }), spaces, ...(lock ? [lock] : []), el('span', { className: 'spacer' }),
      button({ icon: 'law', title: 'Changes made to this cluster', run: () => ctx.open('clusteraudit', { context: at.name }) }), button({ icon: 'refresh', title: 'Refresh', run: () => open(view) }));
    body.classList.toggle('remote', !at.local);
  }

  function drawNav() {
    const left = new Set(at.resources);
    const entry = (text, next) => {
      const b = el('button', { className: 'kube-entry', textContent: text, title: next.resource ? `${next.resource.kind}${next.resource.group ? ` (${next.resource.group})` : ''}` : text });
      b.addEventListener('click', () => open(next));
      b.view = next;
      return b;
    };
    const section = (name, resources, folded) => {
      if (!resources.length) return null;
      return el('details', { open: !folded }, el('summary', { textContent: name }), ...resources.map((r) => entry(titleOf(r), { kind: 'resource', resource: r })));
    };
    const known = GROUPS.map(([name, plurals]) => [name, plurals.flatMap((p) => {
      // The same thing can be served by two groups (events); the core one is enough.
      const all = [...left].filter((r) => r.plural === p && builtIn(r));
      for (const r of all) left.delete(r);
      return all.slice(0, 1);
    })]);
    const sorted = (list) => list.sort((a, b) => a.plural.localeCompare(b.plural));
    nav.replaceChildren(...[entry('Overview', { kind: 'overview' }), entry('Helm releases', { kind: 'helm' }), ...known.map(([n, list]) => section(n, list)),
      section('Custom resources', sorted([...left].filter((r) => !builtIn(r))), true), section('Other', sorted([...left].filter(builtIn)), true)].filter(Boolean));
  }

  // ---- lists ----
  function leave() {
    turn++;
    if (stream) { listeners.delete(stream); kube('stop', stream).catch(() => {}); }
    stream = 0;
    rows = new Map();
    use = null;
    selected = null;
    side.hidden = true;
  }
  const same = (a, b) => a && b && a.kind === b.kind && a.resource === b.resource;

  async function open(next) {
    if (!same(view, next)) sort = null;
    leave();
    view = next;
    for (const b of nav.querySelectorAll('.kube-entry')) { if (same(b.view, view)) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); }
    if (view.kind === 'overview') return overview();
    const mine = turn;
    const filter = el('input', { type: 'search', placeholder: 'Filter by name or label', spellcheck: false });
    filter.setAttribute('aria-label', 'Filter');
    const count = el('small', { className: 'summary' });
    count.setAttribute('role', 'status');
    const head = el('div', { className: 'kube-row kube-head' });
    const space = el('div', { className: 'graph-space' });
    const list = el('div', { className: 'kube-list', tabIndex: 0 }, space);
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', view.kind === 'helm' ? 'Helm releases' : titleOf(view.resource));
    const trouble = el('p', { className: 'note', hidden: true });
    main.replaceChildren(el('div', { className: 'tool-bar' }, el('strong', { textContent: view.kind === 'helm' ? 'Helm releases' : titleOf(view.resource) }), filter, count), trouble, head, list);
    list.setAttribute('aria-busy', 'true');

    const spaced = view.kind === 'helm' ? !namespace : view.resource.namespaced && !namespace;
    const cellsOf = (row) => {
      const cells = columns.map((c, i) => [c, c.name === 'Age' ? age(row.created) : row.cells[i]]).filter(([c]) => !c.wide).map(([c, v]) => (c.name === 'Status' && row.deleting ? 'Terminating' : v));
      if (spaced) cells.splice(1, 0, row.namespace);
      if (use) { const u = use[`${row.namespace}/${row.name}`]; cells.push(u ? cpu(u.cpu) : '', u ? bytes(u.memory) : ''); }
      return cells;
    };
    const names = () => {
      const n = columns.filter((c) => !c.wide).map((c) => c.name);
      if (spaced) n.splice(1, 0, 'Namespace');
      if (use) n.push('CPU', 'Memory');
      return n;
    };
    const order = (row, name) => {
      if (name === 'Age') return -Date.parse(row.created);
      if (name === 'CPU' || name === 'Memory') return use?.[`${row.namespace}/${row.name}`]?.[name === 'CPU' ? 'cpu' : 'memory'] ?? -1;
      return cellsOf(row)[names().indexOf(name)];
    };

    function arrange() {
      const q = filter.value.trim().toLowerCase();
      shown = [...rows.values()].filter((r) => !q || r.name.toLowerCase().includes(q) || Object.entries(r.labels).some(([k, v]) => `${k}=${v}`.toLowerCase().includes(q)));
      const by = sort ?? { name: 'Name', down: false };
      const keys = new Map(shown.map((r) => [r, by.name === 'Name' ? r.name : order(r, by.name)]));
      shown.sort((a, b) => {
        const [x, y] = [keys.get(a), keys.get(b)];
        const d = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
        return (by.down ? -d : d) || a.name.localeCompare(b.name) || a.namespace.localeCompare(b.namespace);
      });
      count.textContent = q ? `${shown.length} of ${rows.size}` : `${rows.size}`;
      const titles = names();
      const wide = { Status: 'minmax(108px, 1.6fr)', Restarts: 'minmax(48px, 1fr)', Namespace: 'minmax(80px, 1.2fr)' };
      // Narrow minimums, so every column still fits with the details open.
      const grid = titles.map((n, i) => (i === 0 ? 'minmax(110px, 2.4fr)' : wide[n] ?? 'minmax(38px, 1fr)')).join(' ');
      head.style.gridTemplateColumns = space.style.cssText = '';
      head.style.gridTemplateColumns = grid;
      space.style.setProperty('--columns', grid);
      space.style.height = `${shown.length * ROW}px`;
      head.replaceChildren(...titles.map((n) => {
        const b = el('button', { textContent: `${n}${by.name === n ? (by.down ? ' ↓' : ' ↑') : ''}` });
        b.addEventListener('click', () => { sort = { name: n, down: by.name === n && !by.down }; arrange(); });
        return b;
      }));
      draw();
    }
    function draw() {
      const first = Math.max(0, Math.floor(list.scrollTop / ROW) - 8);
      const last = Math.min(shown.length, first + Math.ceil((list.clientHeight || 500) / ROW) + 16);
      const titles = names();
      space.replaceChildren(...shown.slice(first, last).map((r, i) => {
        const row = el('div', { className: `kube-row${r.uid === selected?.uid ? ' selected' : ''}`, id: `kube-${r.uid}` }, ...cellsOf(r).map((v, c) => el('span', { textContent: v, title: String(v), className: ['Status', 'Type', 'STATUS'].includes(titles[c]) ? tone(String(v)) : '' })));
        row.style.top = `${(first + i) * ROW}px`;
        row.dataset.name = r.name;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', r.uid === selected?.uid);
        row.addEventListener('click', () => pick(r));
        return row;
      }));
      if (!shown.length) space.replaceChildren(empty(rows.size ? 'Nothing matches the filter.' : 'None here.'));
    }
    function pick(r) {
      selected = r;
      list.setAttribute('aria-activedescendant', `kube-${r.uid}`);
      draw();
      details();
    }
    let pending = 0;
    const soon = () => { pending ||= requestAnimationFrame(() => { pending = 0; if (mine === turn) arrange(); }); };
    list.addEventListener('scroll', draw);
    list.addEventListener('keydown', (e) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (!step || !shown.length) return;
      e.preventDefault();
      const i = Math.max(0, Math.min(shown.length - 1, shown.findIndex((r) => r.uid === selected?.uid) + step));
      if (i * ROW < list.scrollTop) list.scrollTop = i * ROW;
      else if ((i + 1) * ROW > list.scrollTop + list.clientHeight) list.scrollTop = (i + 1) * ROW - list.clientHeight;
      pick(shown[i]);
    });
    filter.addEventListener('input', () => { list.scrollTop = 0; arrange(); });
    redraw = draw;

    try {
      if (view.kind === 'helm') {
        const releases = await kube('helmList', at.name, namespace);
        if (mine !== turn) return;
        columns = ['Name', 'Revision', 'Status', 'Chart', 'App version', 'Updated'].map((name) => ({ name }));
        rows = new Map(releases.map((r) => [`${r.namespace}.${r.name}`, { uid: `${r.namespace}.${r.name}`, name: r.name, namespace: r.namespace, labels: {}, created: 0, helm: r,
          cells: [r.name, Number(r.revision), r.status, r.chart, r.app_version, ago(Date.parse(r.updated.replace(/(\d{2}:\d{2}:\d{2})(\.\d+)? ([+-]\d{2})(\d{2}).*/, '$1$3:$4').replace(' ', 'T')))] }]));
      } else {
        const first = await kube('watch', at.name, view.resource, namespace, {});
        if (mine !== turn) return kube('stop', first.id);
        stream = first.id;
        const take = (data) => { columns = data.columns; rows = new Map(data.rows.map((r) => [r.uid, r])); };
        take(first);
        hear(stream, (kind, data) => {
          if (mine !== turn) return;
          trouble.hidden = kind !== 'trouble';
          if (kind === 'trouble') { trouble.textContent = `The list stopped updating and is being retried: ${data}`; return; }
          if (kind === 'list') take(data);
          else for (const r of data) { if (r.gone) rows.delete(r.uid); else rows.set(r.uid, r); }
          if (selected && !rows.has(selected.uid)) { selected = null; side.hidden = true; } else if (kind === 'rows' && data.some((r) => r.uid === selected?.uid)) details(true);
          soon();
        });
        if (['pods', 'nodes'].includes(view.resource.plural)) measure(mine, soon);
      }
      arrange();
      if (wanted) { const r = [...rows.values()].find((x) => x.name === wanted.name && (!wanted.namespace || x.namespace === wanted.namespace)); wanted = null; if (r) { pick(r); list.scrollTop = Math.max(0, shown.indexOf(r) * ROW - 100); } }
    } catch (err) {
      if (mine === turn) list.replaceChildren(empty(plain(err)));
    } finally {
      list.removeAttribute('aria-busy');
    }
  }
  let redraw = () => {};
  let wanted = null;
  async function measure(mine, done) {
    const found = await kube('usage', at.name, view.resource.plural, namespace).catch(() => null);
    if (mine !== turn || !found) return;
    use = found;
    done();
    setTimeout(() => { if (mine === turn && !closed) measure(mine, done); }, 15000);
  }
  const resourceOf = (plural) => at.resources.find((r) => r.plural === plural && builtIn(r));
  // Jump to one object from anywhere in the window.
  function goTo(kind, space, name) {
    const resource = at.resources.find((r) => r.kind === kind && builtIn(r)) ?? at.resources.find((r) => r.kind === kind);
    if (!resource) return;
    wanted = { name, namespace: resource.namespaced ? space : '' };
    if (namespace && space && namespace !== space) { namespace = space; drawTop(); }
    open({ kind: 'resource', resource });
  }

  // ---- overview ----
  const overview = () => {
    const mine = turn;
    return into(main, async () => {
      const o = await kube('overview', at.name, namespace);
      if (mine !== turn) return null;
      setTimeout(() => { if (mine === turn && !closed && document.hasFocus()) overview(); }, 20000);
      const tile = (name, value, cls = '') => el('div', { className: 'tile' }, el('small', { textContent: name }), el('strong', { textContent: value, className: cls }));
      const meter = (used, of) => { const bar = el('i'); bar.style.width = `${Math.min(100, (used / of) * 100)}%`; return el('span', { className: 'kube-meter' }, bar); };
      const ready = o.nodes.filter((n) => n.ready).length;
      const table = (heads, body) => el('table', {}, el('thead', {}, el('tr', {}, ...heads.map((h) => el('th', { textContent: h })))), el('tbody', {}, ...body));
      const cells = (...v) => v.map((c) => el('td', {}, c));
      return el('div', { className: 'insights', tabIndex: 0 },
        el('div', { className: 'tiles' }, tile('Nodes ready', `${ready} of ${o.nodes.length}`, ready < o.nodes.length ? 'bad' : ''), tile('Pods', o.total), tile('Running', o.phases.Running ?? 0), tile('Pending', o.phases.Pending ?? 0, o.phases.Pending ? 'warn' : ''), tile('Failed', o.phases.Failed ?? 0, o.phases.Failed ? 'bad' : ''), tile('With problems', o.problems.length, o.problems.length ? 'bad' : '')),
        el('section', {}, el('h2', { textContent: 'Pods with problems' }), o.problems.length ? table(['Pod', 'Namespace', 'Problem', 'Restarts'], o.problems.map((p) => clickable(el('tr', {}, ...cells(p.name, p.namespace, el('span', { className: 'bad', textContent: p.why }), String(p.restarts))), () => goTo('Pod', p.namespace, p.name)))) : empty('None.')),
        el('section', {}, el('h2', { textContent: 'Nodes' }), o.nodes.length ? table(['Node', 'State', 'CPU', 'Memory'], o.nodes.map((n) => clickable(el('tr', {}, ...cells(n.name, el('span', { className: n.ready ? 'good' : 'bad', textContent: `${n.ready ? 'Ready' : 'Not ready'}${n.cordoned ? ', cordoned' : ''}` }),
          n.used ? el('span', {}, meter(n.used.cpu, n.cpu), ` ${cpu(n.used.cpu)} of ${cpu(n.cpu)}`) : cpu(n.cpu), n.used ? el('span', {}, meter(n.used.memory, n.memory), ` ${bytes(n.used.memory)} of ${bytes(n.memory)}`) : bytes(n.memory))), () => goTo('Node', '', n.name)))) : empty('You may not be allowed to list nodes.')),
        el('section', {}, el('h2', { textContent: 'Latest warnings' }), o.warnings.length ? table(['When', 'Object', 'Reason', 'Message'], o.warnings.map((w) => clickable(el('tr', {}, ...cells(ago(w.time), `${w.kind} ${w.name}`, `${w.reason}${w.count > 1 ? ` ×${w.count}` : ''}`, w.message)), () => goTo(w.kind, w.namespace, w.name)))) : empty('None.')));
    });
  };

  // ---- one object ----
  async function forward(space, kind, name, port) {
    const f = await act(`Open port ${port}`, () => kube('forward', at.name, space, kind, name, port));
    if (f) ctx.report(`${f.target} port ${f.port} is now on localhost:${f.local}`);
  }
  const logsOf = (space, pods, title) => ctx.open('kubelogs', { context: at.name, namespace: space, pods, title });
  const label = (text, ...value) => el('div', { className: 'kube-field' }, el('small', { textContent: text }), el('div', {}, ...value));

  async function details(quietly = false) {
    if (!selected || !at) { side.hidden = true; return; }
    const row = selected;
    side.hidden = false;
    const where = side.scrollTop;
    if (!quietly) side.replaceChildren(el('p', { className: 'empty', textContent: 'Loading…' }));
    const resource = view.resource;
    await into(side, async () => {
      const content = row.helm ? await release(row.helm) : await thing(resource, row);
      if (selected?.uid !== row.uid) return null;
      queueMicrotask(() => { if (quietly) side.scrollTop = where; });
      return [el('div', { className: 'detail-head' }, el('strong', { textContent: row.name }), el('span', { className: 'spacer' }), button({ icon: 'close', title: 'Close details', run: () => { selected = null; side.hidden = true; redraw(); } })), ...content].filter(Boolean);
    });
  }

  async function thing(resource, row) {
    const { object: o } = await kube('object', at.name, resource, row.namespace, row.name);
    const happened = await kube('events', at.name, row.namespace, o.metadata.uid).catch(() => []);
    const ns = o.metadata.namespace ?? '';
    const { plural } = resource;
    const write = at.writable;
    const run = (text, op, ...args) => act(text, () => kube(op, at.name, ...args));
    const scalable = ['deployments', 'statefulsets', 'replicasets'].includes(plural);
    const rolls = ['deployments', 'statefulsets', 'daemonsets'].includes(plural);
    const selector = o.spec?.selector?.matchLabels ?? (plural === 'services' ? o.spec?.selector : plural === 'jobs' ? { 'batch.kubernetes.io/job-name': row.name } : null);
    const pods = selector && Object.keys(selector).length && plural !== 'pods' && ns ? await kube('podsOf', at.name, ns, Object.entries(selector).map(([k, v]) => `${k}=${v}`).join(',')).catch(() => []) : null;
    const answer = el('div', { className: 'answer' });
    const bad = plural === 'pods' && (tone(String(row.cells[columns.findIndex((c) => c.name === 'Status')])) !== 'good' || o.status?.containerStatuses?.some((s) => !s.ready || s.restartCount));
    const actions = el('div', { className: 'pull-actions' }, button({ text: 'YAML', run: () => ctx.open('kubeyaml', { context: at.name, resource, namespace: ns, name: row.name, writable: write }) }),
      plural === 'pods' && button({ text: 'Logs', run: () => logsOf(ns, [{ name: row.name, container: o.spec.containers[0].name }], row.name) }),
      pods?.length && button({ text: 'Logs', run: () => logsOf(ns, pods.slice(0, 10).flatMap((p) => p.containers.map((container) => ({ name: p.name, container }))).slice(0, 20), row.name) }),
      write && plural === 'pods' && button({ text: 'Shell', run: () => ctx.shell(at.name, ns, row.name, o.spec.containers[0].name) }),
      write && scalable && button({ text: 'Scale', run: async () => {
        const n = await ctx.ask(`Replicas for ${row.name} on ${at.name} (now ${o.spec.replicas})`);
        if (n !== null && /^\d+$/.test(n)) run(`Scale to ${n}`, 'scale', resource, ns, row.name, Number(n));
        else if (n !== null) ctx.report('That is not a number');
      } }),
      write && rolls && button({ text: 'Restart', run: async () => (await ctx.confirm(`Restart every pod of ${row.name} on ${at.name}, one after another?`, { ok: 'Restart' })) && run('Restart', 'restart', resource, ns, row.name) }),
      write && rolls && button({ text: 'Roll back', run: async () => (await sure(`Roll ${row.name} back to its previous version?`, row.name, 'Roll back')) && run('Roll back', 'undoRollout', resource, ns, row.name) }),
      write && plural === 'cronjobs' && button({ text: 'Run now', run: async () => (await ctx.confirm(`Run ${row.name} now on ${at.name}?`, { ok: 'Run' })) && run('Run now', 'trigger', resource, ns, row.name) }),
      write && plural === 'cronjobs' && button({ text: o.spec.suspend ? 'Resume' : 'Suspend', run: () => run(o.spec.suspend ? 'Resume' : 'Suspend', 'suspend', resource, ns, row.name, !o.spec.suspend) }),
      write && plural === 'nodes' && button({ text: o.spec.unschedulable ? 'Uncordon' : 'Cordon', run: async () => (await ctx.confirm(`${o.spec.unschedulable ? 'Let' : 'Stop'} new pods being placed on ${row.name}?`, { ok: o.spec.unschedulable ? 'Uncordon' : 'Cordon' })) && run(o.spec.unschedulable ? 'Uncordon' : 'Cordon', 'cordon', row.name, !o.spec.unschedulable) }),
      write && plural === 'nodes' && button({ text: 'Drain', run: async () => (await sure(`Move every pod off ${row.name}? Data in emptyDir volumes is lost.`, row.name, 'Drain')) && run('Drain (this can take minutes)', 'drain', row.name) }),
      write && button({ text: 'Delete', className: 'danger', run: async () => (await sure(`Delete ${resource.kind} ${row.name}${ns ? ` in ${ns}` : ''}?${plural === 'namespaces' ? ' EVERYTHING in this namespace is deleted.' : ''}`, row.name, 'Delete')) && run('Delete', 'remove', resource, ns, row.name, o.metadata.uid) }),
      bad && ctx.aiShown() && button({ icon: 'sparkle', text: 'Explain the problem', run: async () => {
        if (!(await ctx.confirm(`Send this pod's state, events and last 80 log lines per container to your AI assistant? Values that look like secrets are removed, but logs can hold other private data.`, { ok: 'Send' }))) return;
        const text = await ctx.aiCluster(at.name, ns, row.name);
        if (text) answer.textContent = text;
      } }));
    const owner = o.metadata.ownerReferences?.[0];
    const parts = [actions, answer, !write && el('small', { className: 'calm', textContent: 'Read-only: unlock changes at the top to act on this.' }),
      ns && label('Namespace', ns), label('Created', `${new Date(o.metadata.creationTimestamp).toLocaleString()} (${age(o.metadata.creationTimestamp)})`),
      owner && label('Made by', clickable(el('a', { className: 'link', textContent: `${owner.kind} ${owner.name}` }), () => goTo(owner.kind, ns, owner.name))),
      o.spec?.nodeName && label('Node', clickable(el('a', { className: 'link', textContent: o.spec.nodeName }), () => goTo('Node', '', o.spec.nodeName))), o.status?.podIP && label('Address', o.status.podIP),
      o.spec?.replicas !== undefined && label('Replicas', `${o.status?.readyReplicas ?? 0} ready of ${o.spec.replicas}`), o.spec?.schedule && label('Schedule', `${o.spec.schedule}${o.spec.suspend ? ' (suspended)' : ''}`)];
    if (o.metadata.labels) parts.push(label('Labels', ...Object.entries(o.metadata.labels).map(([k, v]) => el('span', { className: 'pill', textContent: `${k}=${v}`, title: `${k}=${v}` }))));
    if (plural === 'pods') {
      const states = [...(o.status.initContainerStatuses ?? []), ...(o.status.containerStatuses ?? [])];
      parts.push(el('h2', { textContent: 'Containers' }), ...[...(o.spec.initContainers ?? []), ...o.spec.containers].map((c) => {
        const s = states.find((x) => x.name === c.name);
        const now = s?.state?.waiting ?? s?.state?.terminated;
        const state = now ? `${now.reason ?? 'Stopped'}${now.exitCode ? `, exit code ${now.exitCode}` : ''}` : s?.state?.running ? (s.ready ? 'Running' : 'Running, not ready') : 'Not started';
        const before = s?.lastState?.terminated;
        return el('div', { className: 'kube-container' }, el('div', {}, el('strong', { textContent: c.name }), ' ', el('span', { className: tone(state) || 'calm', textContent: state }), s?.restartCount ? el('span', { className: 'warn', textContent: ` ${s.restartCount} restart${s.restartCount > 1 ? 's' : ''}` }) : null), el('small', { textContent: c.image }),
          before && el('small', { textContent: `Last stopped: ${before.reason ?? 'unknown'}, exit code ${before.exitCode}, ${ago(Date.parse(before.finishedAt))}` }),
          el('div', { className: 'pull-actions' }, button({ text: 'Logs', run: () => logsOf(ns, [{ name: row.name, container: c.name }], `${row.name} ${c.name}`) }), write && s?.state?.running && button({ text: 'Shell', run: () => ctx.shell(at.name, ns, row.name, c.name) }),
            ...(c.ports ?? []).filter((p) => (p.protocol ?? 'TCP') === 'TCP').map((p) => button({ text: `Forward ${p.containerPort}`, run: () => forward(ns, 'pod', row.name, p.containerPort) }))));
      }));
    }
    if (plural === 'services') parts.push(el('h2', { textContent: 'Ports' }), el('div', { className: 'pull-actions' }, ...(o.spec.ports ?? []).filter((p) => (p.protocol ?? 'TCP') === 'TCP').map((p) => button({ text: `Forward ${p.port}${p.name ? ` (${p.name})` : ''}`, run: () => forward(ns, 'service', row.name, p.port) }))));
    if (plural === 'secrets' || plural === 'configmaps') parts.push(el('h2', { textContent: 'Keys' }), el('div', {}, ...Object.keys({ ...o.data, ...o.binaryData }).map((k) => el('span', { className: 'pill', textContent: k }))));
    if (pods) parts.push(el('h2', { textContent: `Pods (${pods.length})` }), el('ul', {}, ...pods.map((p) => clickable(el('li', { className: 'row' }, codicon('package'), el('span', { className: 'name', textContent: p.name }), el('small', { className: tone(p.why || p.phase), textContent: p.why || p.phase })), () => goTo('Pod', ns, p.name)))));
    if (o.status?.conditions?.length) parts.push(el('h2', { textContent: 'Conditions' }), ...o.status.conditions.map((c) => label(c.type, el('span', { textContent: `${c.status}${c.reason ? `, ${c.reason}` : ''}` }), c.message ? el('small', { textContent: c.message }) : null)));
    parts.push(el('h2', { textContent: 'Events' }), ...(happened.length ? happened.slice(0, 30).map((e) => label(ago(e.time), el('span', { className: e.type === 'Warning' ? 'warn' : '', textContent: `${e.reason}${e.count > 1 ? ` ×${e.count}` : ''}` }), el('small', { textContent: e.message }))) : [el('small', { textContent: 'None in the last hour or so.' })]));
    return parts;
  }

  async function release(r) {
    const history = await kube('helmHistory', at.name, r.namespace, r.name);
    const text = async (what) => { const t = await act(`Read ${what}`, () => kube('helmGet', at.name, r.namespace, r.name, what)); if (typeof t === 'string') ctx.open('kubetext', { title: `${r.name} ${what}`, text: t }); };
    return [el('div', { className: 'pull-actions' }, button({ text: 'Values', run: () => text('values') }), button({ text: 'Manifest', run: () => text('manifest') }), button({ text: 'Notes', run: () => text('notes') }),
      at.writable && button({ text: 'Uninstall', className: 'danger', run: async () => { if (await sure(`Uninstall ${r.name} and everything it created?`, r.name, 'Uninstall')) { await act('Uninstall', () => kube('helmUninstall', at.name, r.namespace, r.name)); open(view); } } })),
    label('Namespace', r.namespace), label('Chart', r.chart), label('Status', el('span', { className: tone(r.status), textContent: r.status })), el('h2', { textContent: 'History' }),
    ...history.reverse().map((h) => el('div', { className: 'kube-container' }, el('div', {}, el('strong', { textContent: `Revision ${h.revision}` }), ' ', el('span', { className: tone(h.status), textContent: h.status })), el('small', { textContent: `${h.chart}, ${h.description}` }),
      at.writable && Number(h.revision) !== Number(r.revision) && el('div', { className: 'pull-actions' }, button({ text: 'Roll back to this', run: async () => { if (await sure(`Roll ${r.name} back to revision ${h.revision}?`, r.name, 'Roll back')) { await act('Roll back', () => kube('helmRollback', at.name, r.namespace, r.name, Number(h.revision))); open(view); } } }))))];
  }

  function drawForwards(list) {
    forwards.hidden = !list.length;
    forwards.replaceChildren(codicon('plug'), el('small', { textContent: 'Forwarded:' }), ...list.map((f) => el('span', { className: 'pill', title: `${f.context}, ${f.namespace}` }, `${f.target}:${f.port} → localhost:${f.local}`, button({ icon: 'globe', title: `Open localhost:${f.local}`, run: () => ctx.openUrl(`http://localhost:${f.local}`) }), button({ icon: 'close', title: `Stop forwarding ${f.target}`, run: () => kube('unforward', f.id) }))));
  }
  forwardViews.add(drawForwards);
  const resize = new ResizeObserver(() => redraw());
  resize.observe(main);
  choose();
  return { dispose: () => { closed = true; leave(); forwardViews.delete(drawForwards); resize.disconnect(); } };
}

// ---- logs ----
const LINES = 10000;
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
export function kubeLogsTool(body, ctx, { context, namespace, pods }) {
  listen(ctx.api);
  let id = 0;
  let turn = 0;
  let lines = [];
  let tail = 500;
  const flag = (text, title) => { const b = el('input', { type: 'checkbox' }); return [b, el('label', { title }, b, ` ${text}`)]; };
  const [previous, previousLabel] = flag('Before restart', 'The log of the container that ran before the last restart');
  const [times, timesLabel] = flag('Times', 'Show when each line was written');
  const [wrap, wrapLabel] = flag('Wrap', 'Wrap long lines');
  const filter = el('input', { type: 'search', placeholder: 'Filter lines', spellcheck: false });
  filter.setAttribute('aria-label', 'Filter lines');
  const many = pods.length > 1;
  const size = el('select', { title: 'How far back' }, ...[200, 500, 2000, 10000].map((n) => el('option', { value: n, textContent: `Last ${n}` })));
  size.setAttribute('aria-label', 'How far back');
  size.value = tail;
  const state = el('small', { className: 'summary' });
  state.setAttribute('role', 'status');
  const out = el('div', { className: 'kube-log', tabIndex: 0 });
  out.setAttribute('role', 'log');
  out.setAttribute('aria-label', 'Log');
  out.setAttribute('aria-live', 'off');
  body.append(el('div', { className: 'tool-bar' }, filter, size, previousLabel, timesLabel, wrapLabel, state, button({ icon: 'copy', title: 'Copy the lines shown', run: () => { ctx.api.copyText(lines.filter(match).map((l) => l.text).join('\n')); ctx.report('Log copied'); } }), button({ icon: 'clear-all', title: 'Clear', run: () => { lines = []; out.replaceChildren(); } })), out);

  const match = (l) => !filter.value || l.text.toLowerCase().includes(filter.value.toLowerCase());
  const draw = (l) => el('div', { className: /\b(error|fatal|panic|exception|failed)\b/i.test(l.text) ? 'bad' : /\bwarn(ing)?\b/i.test(l.text) ? 'warn' : '' }, many && el('b', { className: `source s${l.source % 6}`, textContent: `${pods[l.source].name} ` }), l.text);
  const atEnd = () => out.scrollHeight - out.scrollTop - out.clientHeight < 30;
  function add(more) {
    const follow = atEnd();
    lines.push(...more);
    out.append(...more.filter(match).map(draw));
    if (lines.length > LINES) { lines = lines.slice(-LINES); while (out.childElementCount > LINES) out.firstChild.remove(); }
    if (follow) out.scrollTop = out.scrollHeight;
  }
  async function start() {
    const mine = ++turn;
    end();
    lines = [];
    out.replaceChildren();
    state.textContent = 'Opening…';
    try {
      const next = await ctx.api.kube('logs', context, namespace, pods, { tail, previous: previous.checked, timestamps: times.checked });
      if (mine !== turn) return ctx.api.kube('stop', next);
      id = next;
      let running = pods.length;
      state.textContent = previous.checked ? 'Earlier run' : 'Live';
      hear(id, (_kind, batch, dropped) => {
        running -= batch.filter(([, t]) => t === null).length;
        add(batch.filter(([, t]) => t !== null).map(([source, t]) => ({ source, text: t.replace(ANSI, '') })));
        if (dropped) add([{ source: 0, text: `… ${dropped} lines skipped: too many at once` }]);
        if (!running && !previous.checked) { state.textContent = 'Ended'; if (!lines.length) out.replaceChildren(empty('The log is empty.')); }
      });
    } catch (err) {
      if (mine === turn) { state.textContent = ''; out.replaceChildren(empty(clean(err))); }
    }
  }
  function end() { if (id) { listeners.delete(id); ctx.api.kube('stop', id).catch(() => {}); id = 0; } }
  previous.addEventListener('change', start);
  times.addEventListener('change', start);
  size.addEventListener('change', () => { tail = Number(size.value); start(); });
  wrap.addEventListener('change', () => out.classList.toggle('wrap', wrap.checked));
  filter.addEventListener('input', () => { out.replaceChildren(...lines.filter(match).map(draw)); out.scrollTop = out.scrollHeight; });
  start();
  return { dispose: () => { turn++; end(); } };
}

// ---- one object as text ----
export function kubeYamlTool(body, ctx, { context, resource, namespace, name, writable }) {
  let editor = null;
  let diff = null;
  let revealed = false;
  let loaded = '';
  const bar = el('div', { className: 'tool-bar' });
  const main = el('div', { className: 'kube-yaml' });
  body.append(bar, main);
  const secret = resource.kind === 'Secret';
  const clear = () => { editor?.destroy(); diff?.destroy(); editor = diff = null; main.replaceChildren(); };

  function edit(text) {
    clear();
    const fixed = !writable || (secret && !revealed);
    editor = new EditorView({ doc: text, parent: main, extensions: [basicSetup, yaml(), vscodeDark, EditorState.readOnly.of(fixed), EditorView.updateListener.of((u) => { if (u.docChanged) review.disabled = u.state.doc.toString() === loaded; })] });
    const review = button({ text: 'Review changes', primary: true, run: () => check() });
    review.disabled = text === loaded;
    bar.replaceChildren(el('small', { className: 'summary', textContent: `${context}${!writable ? ', read-only' : ''}` }), el('span', { className: 'spacer' }),
      ...[secret && !revealed && button({ icon: 'eye', text: 'Show values', title: 'This is written to the audit log', run: () => { revealed = true; load(); } }), button({ icon: 'copy', title: 'Copy', run: () => ctx.api.copyText(editor.state.doc.toString()) }), button({ icon: 'refresh', title: 'Reload from the cluster', run: () => load() }), !fixed && review].filter(Boolean));
  }
  // The cluster checks the edit and says what it would become, before anything is saved.
  async function check() {
    const text = editor.state.doc.toString();
    ctx.report('Checking…');
    let result;
    try { result = await ctx.api.kube('preview', context, resource, namespace, name, text); } catch (err) { return ctx.report(clean(err)); }
    ctx.report('');
    clear();
    const extensions = [lineNumbers(), yaml(), vscodeDark, EditorState.readOnly.of(true)];
    diff = new MergeView({ a: { doc: result.before, extensions }, b: { doc: result.after, extensions }, parent: main, collapseUnchanged: { margin: 3, minSize: 6 } });
    bar.replaceChildren(el('strong', { textContent: result.before === result.after ? 'This changes nothing' : `What will change on ${context}` }), el('span', { className: 'spacer' }), button({ text: 'Back', run: () => edit(text) }),
      button({ text: 'Save to cluster', primary: true, run: async () => {
        try { await ctx.api.kube('save', context, resource, namespace, name, text); ctx.report(`Saved ${name}`); load(); } catch (err) { ctx.report(clean(err)); edit(text); }
      } }));
  }
  const load = async () => {
    try {
      loaded = (await ctx.api.kube('object', context, resource, namespace, name, revealed)).yaml;
      edit(loaded);
    } catch (err) {
      clear();
      main.replaceChildren(empty(clean(err)));
    }
  };
  load();
  return { dispose: clear };
}

export function kubeTextTool(body, ctx, { text }) {
  const main = el('div', { className: 'kube-yaml' });
  body.append(main);
  const editor = new EditorView({ doc: text, parent: main, extensions: [basicSetup, yaml(), vscodeDark, EditorState.readOnly.of(true)] });
  return { dispose: () => editor.destroy() };
}
