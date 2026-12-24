// The database window: connections, tables, rows that can be edited, and SQL.
import { EditorView, keymap } from '@codemirror/view';
import { Compartment, Prec } from '@codemirror/state';
import { basicSetup } from 'codemirror';
import { sql as sqlLanguage, PostgreSQL, SQLite } from '@codemirror/lang-sql';
import { editorTheme } from './theme.mjs';
import { codicon } from './icons.mjs';
import { button, clean, clickable, el, empty, into } from './gitui.mjs';

const PAGE = 200;
const HISTORY = 100;
const ident = (name) => (/^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name.replaceAll('"', '""')}"`);
const amount = (n) => (n < 0 ? '' : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

function toCsv(columns, rows) {
  // A leading =, + , - or @ would run as a formula in a spreadsheet.
  const cell = (v) => {
    if (v === null) return '';
    const s = /^[=+\-@\t]/.test(v) && !/^-?\d+(\.\d+)?$/.test(v) ? `'${v}` : v;
    return /[",\n\r]/.test(s) || s === '' ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [columns, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
}
const toJson = (columns, rows) => JSON.stringify(rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i]]))), null, 2);

// Rows as a table. edit: { canEdit(row, column), value(row, column), state(row), change(row, column) }.
function grid(columns, rows, { order, onSort, onFollow, follows = [], edit, types = {} } = {}) {
  const head = el('tr', {}, el('th', { className: 'no', textContent: '' }), ...columns.map((c) => {
    const th = el('th', { title: types[c] ?? c });
    const label = el(onSort ? 'button' : 'span', { textContent: `${c}${order?.name === c ? (order.down ? ' ↓' : ' ↑') : ''}` });
    if (onSort) label.addEventListener('click', () => onSort(c));
    th.append(label);
    return th;
  }));
  const body = rows.map((row, r) => el('tr', { className: edit?.state(row) ?? '' }, el('td', { className: 'no', textContent: r + 1 }), ...columns.map((c, i) => {
    const value = edit ? edit.value(row, i) : row[i];
    const td = el('td', { className: `${value === null ? 'null' : ''}${edit?.changed(row, i) ? ' changed' : ''}`, textContent: value === null ? 'NULL' : value === undefined ? 'default' : value, title: value ?? '' });
    td.tabIndex = -1;
    td.dataset.r = r;
    td.dataset.c = i;
    const link = follows.find((f) => f.column === c);
    if (link && value !== null && value !== undefined) td.append(button({ icon: 'arrow-right', title: `Show ${link.table} ${value}`, className: 'follow', run: () => onFollow(link, value) }));
    if (edit) td.addEventListener('dblclick', () => edit.change(row, i, td));
    return td;
  })));
  if (body[0]) body[0].children[1].tabIndex = 0;
  const table = el('table', { className: 'db-grid' }, el('thead', {}, head), el('tbody', {}, ...body));
  table.setAttribute('role', 'grid');
  table.addEventListener('keydown', (e) => {
    const td = e.target.closest('td[data-c]');
    if (!td || e.target.tagName === 'INPUT') return;
    const step = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
    if (step) {
      e.preventDefault();
      const next = table.querySelector(`td[data-r="${Number(td.dataset.r) + step[0]}"][data-c="${Number(td.dataset.c) + step[1]}"]`);
      if (next) { td.tabIndex = -1; next.tabIndex = 0; next.focus(); }
    } else if ((e.key === 'Enter' || e.key === 'F2') && edit) {
      e.preventDefault();
      edit.change(rows[td.dataset.r], Number(td.dataset.c), td);
    }
  });
  table.addEventListener('click', (e) => e.target.closest('td[data-c]')?.focus());
  // The cell last used is the selected one: keys start there and "delete row" means its row.
  table.addEventListener('focusin', (e) => {
    const td = e.target.closest('td[data-c]');
    if (!td) return;
    for (const other of table.querySelectorAll('td[tabindex="0"]')) if (other !== td) other.tabIndex = -1;
    td.tabIndex = 0;
  });
  return table;
}

export function dbTool(body, ctx) {
  const db = (op, ...args) => ctx.api.db(op, ...args);
  const top = el('div', { className: 'tool-bar' });
  const nav = el('nav', { className: 'db-nav', hidden: true });
  nav.setAttribute('aria-label', 'Tables');
  const main = el('div', { className: 'db-main' });
  body.append(top, el('div', { className: 'db-body' }, nav, main));

  let at = null; // the connection in use
  const dialect = () => (at?.kind === 'sqlite' ? SQLite : PostgreSQL);
  let tree = null;
  let turn = 0;
  let editors = [];
  let pending = 0; // unsaved row changes
  let runs = 0;
  let sqlText = '';

  const dispose = () => { for (const e of editors) e.destroy(); editors = []; };
  const report = (err) => ctx.report(clean(err));
  const leaveRows = async () => !pending || ctx.confirm(`Discard ${pending} unsaved row change${pending > 1 ? 's' : ''}?`, { ok: 'Discard', danger: true });

  // ---- connections ----
  async function connections() {
    if (!(await leaveRows())) return;
    turn++;
    pending = 0;
    at = null;
    dispose();
    nav.hidden = true;
    top.replaceChildren(el('strong', { textContent: 'Database connections' }), el('small', { className: 'summary', textContent: 'Postgres and SQLite' }), el('span', { className: 'spacer' }), button({ icon: 'add', text: 'New connection', primary: true, run: () => form() }));
    await into(main, async () => {
      const list = await db('list');
      if (!list.length) return empty('No connections yet. Add one to begin.');
      return el('ul', { className: 'tool-list' }, ...list.map((c) => {
        const row = clickable(el('li', { className: 'kube-context' }, codicon('database'), el('div', {}, el('strong', { textContent: c.name }), el('small', { textContent: c.kind === 'sqlite' ? c.file : `${c.user}@${c.host}:${c.port}/${c.database}` })),
          button({ icon: 'edit', title: `Edit ${c.name}`, run: () => form(c) }),
          button({ icon: 'trash', title: `Delete ${c.name}`, run: async () => { if (await ctx.confirm(`Delete the connection "${c.name}" and its saved password? The database is not touched.`, { ok: 'Delete', danger: true })) { await db('remove', c.id); connections(); } } })), () => open(c));
        row.dataset.connection = c.name;
        return row;
      }));
    });
  }

  function form(c = {}) {
    const field = (label, value, type = 'text', hint = '') => {
      const input = el('input', { type, value: value ?? '', placeholder: hint, autocomplete: 'off', spellcheck: false });
      input.setAttribute('aria-label', label);
      return [input, el('label', { className: 'db-field' }, el('span', { textContent: label }), input)];
    };
    const kind = el('select', {}, ...[['postgres', 'PostgreSQL server'], ['sqlite', 'SQLite file']].map(([v, t]) => el('option', { value: v, textContent: t })));
    kind.setAttribute('aria-label', 'Type');
    kind.value = c.kind ?? 'postgres';
    kind.disabled = !!c.id; // a connection keeps its kind
    const [name, a] = field('Name', c.name, 'text', 'e.g. local nga');
    const [file, sqliteFile] = field('File', c.file, 'text', '/path/to/data.db');
    const [host, b] = field('Host', c.host ?? 'localhost');
    const [port, d] = field('Port', c.port ?? 5432, 'number');
    const [database, f] = field('Database', c.database ?? 'postgres');
    const [user, g] = field('User', c.user ?? 'postgres');
    const [password, h] = field('Password', '', 'password', c.id ? 'unchanged' : '');
    const ssl = el('select', {}, ...[['disable', 'No encryption'], ['require', 'Encrypted'], ['verify', 'Encrypted and certificate checked']].map(([v, t]) => el('option', { value: v, textContent: t })));
    ssl.setAttribute('aria-label', 'Encryption');
    ssl.value = c.ssl ?? 'disable';
    const error = el('p', { className: 'bad' });
    const server = [b, d, f, g, h, el('label', { className: 'db-field' }, el('span', { textContent: 'Encryption' }), ssl)];
    const node = el('form', { className: 'connect db-form' }, el('h2', { textContent: c.id ? `Edit ${c.name}` : 'New connection' }), el('label', { className: 'db-field' }, el('span', { textContent: 'Type' }), kind), a, sqliteFile, ...server, error,
      el('div', { className: 'pull-actions' }, el('button', { className: 'text primary', textContent: 'Save' }), button({ text: 'Cancel', run: connections })));
    const shape = () => { sqliteFile.hidden = kind.value !== 'sqlite'; for (const row of server) row.hidden = kind.value === 'sqlite'; };
    kind.addEventListener('change', shape);
    shape();
    node.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const { kept } = await db('save', kind.value === 'sqlite' ? { kind: 'sqlite', id: c.id, name: name.value, file: file.value }
          : { id: c.id, name: name.value, host: host.value, port: port.value, database: database.value, user: user.value, password: password.value, ssl: ssl.value });
        ctx.report(kept ? 'Connection saved' : 'Saved. This system has no keyring, so the password is forgotten when the app closes');
        connections();
      } catch (err) {
        error.textContent = clean(err);
      }
    });
    main.replaceChildren(node);
    name.focus();
  }

  async function open(c) {
    const mine = ++turn;
    main.replaceChildren(empty(`Connecting to ${c.name}…`));
    try {
      const found = await db('tree', c.id);
      if (mine !== turn) return;
      at = c;
      tree = found;
      drawTop();
      drawNav();
      query();
    } catch (err) {
      if (mine === turn) main.replaceChildren(el('div', { className: 'connect' }, el('p', { className: 'bad', textContent: clean(err) }), el('div', { className: 'pull-actions' }, button({ text: 'Try again', primary: true, run: () => open(c) }), button({ text: 'Edit', run: () => form(c) }), button({ text: 'Back', run: connections }))));
    }
  }

  const local = () => ['localhost', '127.0.0.1', '::1'].includes(at.host);
  function drawTop() {
    const lock = !at.writable ? button({ icon: 'lock', text: 'Read-only', title: at.lockable ? 'Allow changes until the app closes' : 'Your organisation decides this', className: 'kube-lock', run: async () => {
      if (!at.lockable) return ctx.report('Your organisation decides which databases can be changed');
      // A forwarded port makes any database look local, so say what is really known.
      if (at.kind === 'sqlite') { if (!(await ctx.confirm(`Allow changes to the file ${at.file} until the app closes? Changes are written to it at once, and a copy is not made.`, { ok: 'Allow', danger: true }))) return; }
      else if (local()) { if (!(await ctx.confirm(`Allow changes to "${at.name}" until the app closes? Check this is not a forwarded port to a shared database.`, { ok: 'Allow', danger: true }))) return; }
      else if ((await ctx.ask(`This is ${at.host}. Type ${at.name} to allow changes`)) !== at.name) return ctx.report('That was not the name, so nothing changed');
      at.writable = await db('unlock', at.id, true);
      ctx.report(`Changes to ${at.name} are allowed until the app closes`);
      drawTop();
    } }) : button({ icon: 'unlock', text: 'Changes allowed', title: 'Make it read-only again', className: 'kube-lock open', run: async () => { if (!(await leaveRows())) return; pending = 0; at.writable = await db('unlock', at.id, false); ctx.report(`${at.name} is read-only again`); drawTop(); query(); } });
    top.replaceChildren(button({ icon: 'database', text: at.name, title: 'Switch connection', run: connections }), el('small', { textContent: `${at.kind === 'sqlite' ? 'SQLite' : 'Postgres'} ${tree.version.split(' ')[0]}` }), lock, el('span', { className: 'spacer' }),
      button({ icon: 'new-file', text: 'SQL', title: 'Write a query', run: async () => { if (await leaveRows()) query(); } }),
      button({ icon: 'law', title: 'Changes made to this database', run: () => ctx.open('dbaudit', { database: at.name }) }),
      button({ icon: 'refresh', title: 'Reload the table list', run: async () => { try { tree = await db('tree', at.id); drawNav(); } catch (err) { report(err); } } }));
  }

  function drawNav() {
    nav.hidden = false;
    const filter = el('input', { type: 'search', placeholder: 'Filter tables', spellcheck: false });
    filter.setAttribute('aria-label', 'Filter tables');
    const list = el('div', { className: 'db-tables' });
    const draw = () => {
      const q = filter.value.toLowerCase();
      list.replaceChildren(...tree.schemas.map((s) => {
        const tables = s.tables.filter((t) => !q || `${s.name}.${t.name}`.toLowerCase().includes(q));
        if (q && !tables.length) return null;
        return el('details', { open: !!q || s.name === 'public' || tree.schemas.length < 4 }, el('summary', { textContent: `${s.name} (${s.tables.length})` }), ...tables.map((t) => {
          const b = el('button', { className: 'kube-entry', title: `${s.name}.${t.name}${t.rows >= 0 ? `, about ${t.rows} rows` : ''}` }, codicon(t.view ? 'eye' : 'table'), el('span', { textContent: t.name }), el('small', { textContent: amount(t.view ? -1 : t.rows) }));
          b.dataset.table = `${s.name}.${t.name}`;
          b.addEventListener('click', async () => { if (await leaveRows()) table(s.name, t.name); });
          return b;
        }));
      }).filter(Boolean));
    };
    filter.addEventListener('input', draw);
    nav.replaceChildren(filter, list);
    draw();
  }

  // ---- one table ----
  async function table(schema, name, state = {}) {
    const mine = ++turn;
    dispose();
    pending = 0;
    for (const b of nav.querySelectorAll('.kube-entry')) { if (b.dataset.table === `${schema}.${name}`) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); }
    let { tab = 'data', where = '', match = null, order = '', down = false, offset = 0 } = state;
    const again = (more) => table(schema, name, { tab, where, match, order, down, offset, ...more });
    const bar = el('div', { className: 'tool-bar' });
    const out = el('div', { className: 'db-out', tabIndex: 0 });
    const foot = el('div', { className: 'tool-foot' });
    main.replaceChildren(bar, out, foot);
    await into(out, async () => {
      const info = await db('describe', at.id, schema, name);
      const keys = info.columns.filter((c) => c.key).map((c) => c.name);
      const sorted = order || keys[0] || '';
      const data = tab === 'data' ? await db('page', at.id, schema, name, { where, match, order: sorted, down, offset, limit: PAGE }) : null;
      if (mine !== turn) return null;
      const tabs = ['data', 'structure'].map((id) => {
        const b = button({ text: id === 'data' ? 'Data' : 'Structure', run: async () => { if (await leaveRows()) again({ tab: id }); } });
        b.setAttribute('aria-pressed', tab === id);
        return b;
      });
      const filter = el('input', { type: 'search', value: where, placeholder: 'WHERE  e.g. total > 100 and status = \'open\'', spellcheck: false });
      filter.setAttribute('aria-label', 'Filter rows with SQL');
      filter.addEventListener('keydown', async (e) => { if (e.key === 'Enter' && await leaveRows()) again({ where: filter.value, match: null, offset: 0 }); });
      bar.replaceChildren(el('strong', { textContent: `${schema}.${name}` }), ...tabs, ...(tab === 'data' ? [filter] : [el('span', { className: 'spacer' })]),
        match ? el('span', { className: 'pill' }, `${match.column} = ${match.value}`, button({ icon: 'close', title: 'Show all rows', run: () => again({ match: null, offset: 0 }) })) : '');
      if (tab === 'structure') {
        foot.replaceChildren();
        const simple = (heads, rows) => el('table', {}, el('thead', {}, el('tr', {}, ...heads.map((h) => el('th', { textContent: h })))), el('tbody', {}, ...rows.map((r) => el('tr', {}, ...r.map((v) => el('td', { textContent: v }))))));
        return el('div', { className: 'db-structure' }, simple(['Column', 'Type', 'Empty allowed', 'Default', 'Key'], info.columns.map((c) => [c.name, c.type, c.nullable ? 'yes' : 'no', c.default ?? '', c.key ? 'primary' : ''])),
          el('h2', { textContent: 'Constraints' }), info.constraints.length ? simple(['Name', 'Rule'], info.constraints.map((c) => [c.name, c.definition])) : empty('None.'),
          el('h2', { textContent: 'Indexes' }), info.indexes.length ? el('pre', { textContent: info.indexes.join(';\n\n') }) : empty('None.'));
      }
      return rowsView(info, keys, data, { schema, name, again, sorted, down, offset, where, match, foot, out });
    });
  }

  function rowsView(info, keys, data, { schema, name, again, sorted, down, offset, foot, out }) {
    const col = data.columns;
    const meta = col.map((c) => info.columns.find((x) => x.name === c));
    const edits = new Map(); // row -> { type, set }
    const rows = data.rows.map((r) => r);
    const editable = at.writable && keys.length > 0;
    const save = button({ text: 'Review and save', primary: true, run: review });
    const undo = button({ text: 'Discard', run: () => { edits.clear(); rows.splice(0, rows.length, ...data.rows); redraw(); } });
    const note = el('small', { className: 'summary' });
    const holder = el('div');
    const value = (row, i) => { const e = edits.get(row); return e?.set && col[i] in e.set ? e.set[col[i]] : row[i]; };

    const edit = !editable ? null : {
      value,
      state: (row) => ({ delete: 'gone', insert: 'added' }[edits.get(row)?.type] ?? ''),
      changed: (row, i) => edits.get(row)?.type === 'update' && col[i] in edits.get(row).set,
      change(row, i, td) {
        if (meta[i]?.generated || edits.get(row)?.type === 'delete') return ctx.report('That value is set by the database');
        const current = value(row, i);
        const input = el('input', { value: current ?? '', spellcheck: false });
        input.setAttribute('aria-label', `New value for ${col[i]}`);
        const nul = button({ text: 'NULL', title: 'Set to NULL', run: () => finish(null) });
        nul.addEventListener('pointerdown', (e) => e.preventDefault());
        let done = false;
        function finish(next) {
          if (done) return;
          done = true;
          if (next !== undefined && next !== current) {
            const e = edits.get(row) ?? { type: 'update', set: {} };
            if (e.type === 'update' && next === row[i]) delete e.set[col[i]];
            else e.set[col[i]] = next;
            if (e.type === 'update' && !Object.keys(e.set).length) edits.delete(row);
            else edits.set(row, e);
          }
          redraw(td.dataset.r, td.dataset.c);
        }
        input.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Enter') finish(input.value);
          else if (e.key === 'Escape') finish(undefined);
        });
        input.addEventListener('blur', () => finish(current === null && !input.value ? undefined : input.value));
        td.replaceChildren(input, ...(meta[i]?.nullable ? [nul] : []));
        input.focus();
        input.select();
      },
    };

    function redraw(r, c) {
      pending = edits.size;
      note.textContent = pending ? `${pending} row${pending > 1 ? 's' : ''} changed, not saved` : `${rows.length ? offset + 1 : 0}–${offset + rows.length}${data.more ? ' of more' : ''}`;
      save.hidden = undo.hidden = !pending;
      holder.replaceChildren(grid(col, rows, {
        order: { name: sorted, down }, types: Object.fromEntries(info.columns.map((x) => [x.name, x.type])), edit, follows: info.links,
        onSort: async (column) => { if (await leaveRows()) again({ order: column, down: sorted === column && !down, offset: 0 }); },
        onFollow: async (link, v) => { if (await leaveRows()) table(link.schema, link.table, { match: { column: link.to, value: v } }); },
      }), rows.length ? '' : empty('No rows.'));
      if (r !== undefined) holder.querySelector(`td[data-r="${r}"][data-c="${c}"]`)?.focus();
    }

    async function review() {
      const list = [...edits].map(([row, e]) => ({
        type: e.type, set: e.set,
        key: e.type === 'insert' ? undefined : Object.fromEntries(keys.map((k) => [k, row[col.indexOf(k)]])),
        old: e.type === 'update' ? Object.fromEntries(Object.keys(e.set).map((k) => [k, row[col.indexOf(k)]])) : undefined,
      }));
      const statements = await db('reviewStatements', at.id, schema, name, list).catch((err) => (report(err), null));
      if (!statements) return;
      const readable = statements.map((s) => s.text.replace(/[$?](\d+)/g, (_m, n) => (s.values[n - 1] === null ? 'NULL' : `'${String(s.values[n - 1]).replaceAll("'", "''")}'`))).join(';\n');
      const shown = readable.length > 1500 ? `${readable.slice(0, 1500)}\n…` : readable;
      if (!(await ctx.confirm(`Save to "${at.name}"?\n\n${shown}`, { ok: 'Save', danger: list.some((e) => e.type === 'delete') }))) return;
      try {
        await db('apply', at.id, schema, name, list);
        ctx.report(`Saved ${list.length} row change${list.length > 1 ? 's' : ''}`);
        pending = 0;
        again({});
      } catch (err) {
        report(err);
      }
    }

    const actions = !editable ? [el('small', { className: 'calm', textContent: !keys.length ? 'No primary key, so rows cannot be edited here.' : 'Read-only. Allow changes to edit rows.' })] : [
      button({ icon: 'add', text: 'Row', title: 'Add a row', run: () => { const row = col.map(() => undefined); rows.push(row); edits.set(row, { type: 'insert', set: {} }); redraw(rows.length - 1, 0); } }),
      button({ icon: 'trash', text: 'Row', title: 'Delete the selected row', run: () => {
        const r = holder.querySelector('td[tabindex="0"]')?.dataset.r;
        const row = rows[r];
        if (!row) return;
        const e = edits.get(row);
        if (e?.type === 'insert') { rows.splice(r, 1); edits.delete(row); } else if (e?.type === 'delete') edits.delete(row); else edits.set(row, { type: 'delete' });
        redraw(r, 0);
      } }),
    ];
    foot.replaceChildren(...actions, undo, save, el('span', { className: 'spacer' }), note,
      button({ text: 'CSV', title: 'Copy these rows as CSV', run: () => { ctx.api.copyText(toCsv(col, data.rows)); ctx.report('Copied as CSV'); } }),
      button({ text: 'JSON', title: 'Copy these rows as JSON', run: () => { ctx.api.copyText(toJson(col, data.rows)); ctx.report('Copied as JSON'); } }),
      button({ icon: 'chevron-left', title: 'Previous rows', run: async () => { if (offset && await leaveRows()) again({ offset: Math.max(0, offset - PAGE) }); } }),
      button({ icon: 'chevron-right', title: 'Next rows', run: async () => { if (data.more && await leaveRows()) again({ offset: offset + PAGE }); } }));
    redraw();
    out.replaceChildren(holder);
    return null;
  }

  // ---- SQL ----
  const historyKey = () => `db-history-${at.id}`;
  const history = () => { try { return JSON.parse(localStorage.getItem(historyKey())) ?? []; } catch { return []; } };
  const remember = (text) => localStorage.setItem(historyKey(), JSON.stringify([text, ...history().filter((h) => h !== text)].slice(0, HISTORY)));

  // Every table and column, for completion.
  function names() {
    const out = {};
    for (const [schema, table, column] of tree.columns) {
      for (const key of [`${schema}.${table}`, ...(schema === 'public' || (at?.kind === 'sqlite' && schema === 'main') ? [table] : [])]) (out[key] ??= []).push(column);
    }
    return out;
  }

  function query(text = sqlText) {
    turn++;
    dispose();
    pending = 0;
    for (const b of nav.querySelectorAll('.kube-entry')) b.removeAttribute('aria-current');
    const holder = el('div', { className: 'db-sql' });
    const out = el('div', { className: 'db-out', tabIndex: 0 });
    const note = el('small', { className: 'summary' });
    note.setAttribute('role', 'status');
    let result = null;
    let running = 0;
    const runButton = button({ icon: 'play', text: 'Run', primary: true, title: 'Run the selection, or everything (Ctrl+Enter)', run: () => run() });
    const stop = button({ icon: 'debug-stop', text: 'Stop', run: () => db('cancel', running) });
    stop.hidden = true;
    const bar = el('div', { className: 'tool-bar' }, runButton, stop,
      button({ text: 'Explain', title: 'Show how the database will run it', run: () => plan(false) }), button({ text: 'Analyze', title: 'Run it read-only and measure each step', run: () => plan(true) }),
      button({ icon: 'history', title: 'Earlier queries', run: async () => {
        const pick = await ctx.ask('Earlier queries', history().map((h) => ({ label: h.replace(/\s+/g, ' ').slice(0, 120), value: h })));
        if (pick) editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: pick } });
      } }), note, el('span', { className: 'spacer' }),
      button({ text: 'CSV', title: 'Copy the results as CSV', run: () => { if (result) { ctx.api.copyText(toCsv(result.columns, result.rows)); ctx.report('Copied as CSV'); } } }),
      button({ text: 'JSON', title: 'Copy the results as JSON', run: () => { if (result) { ctx.api.copyText(toJson(result.columns, result.rows)); ctx.report('Copied as JSON'); } } }));
    main.replaceChildren(bar, holder, out);

    const language = new Compartment();
    const editor = new EditorView({ doc: text, parent: holder, extensions: [
      Prec.highest(keymap.of([{ key: 'Mod-Enter', run: () => { run(); return true; } }])), basicSetup, editorTheme(),
      language.of(sqlLanguage({ dialect: dialect(), schema: names(), upperCaseKeywords: false })),
      EditorView.updateListener.of((u) => { if (u.docChanged) sqlText = u.state.doc.toString(); }),
    ] });
    editors.push(editor);
    editor.focus();

    const chosen = () => { const { from, to } = editor.state.selection.main; return (from === to ? editor.state.doc.toString() : editor.state.sliceDoc(from, to)).trim(); };
    const show = (err) => out.replaceChildren(el('p', { className: 'bad db-error', textContent: clean(err) }));

    async function run() {
      const statement = chosen();
      if (!statement || running) return;
      try {
        if (at.writable) {
          const check = await db('preview', at.id, statement);
          if (!check.reads) {
            const effect = check.count === null ? '' : ` It changes ${check.count.toLocaleString()} row${check.count === 1 ? '' : 's'}.`;
            const all = check.sweeping ? ' It has no WHERE, or removes a whole object.' : '';
            if (!(await ctx.confirm(`Run this on "${at.name}"?${effect}${all}`, { ok: 'Run', danger: check.sweeping || check.count > 100 }))) return;
          }
        }
        running = ++runs;
        stop.hidden = false;
        runButton.disabled = true;
        note.textContent = 'Running…';
        const found = await db('query', at.id, statement, running);
        remember(statement);
        result = found.columns.length ? found : null;
        note.textContent = `${found.columns.length ? `${found.rows.length}${found.more ? '+' : ''} rows` : `${found.command ?? 'Done'}, ${found.count ?? 0} rows`} in ${found.ms} ms`;
        out.replaceChildren(found.columns.length ? grid(found.columns, found.rows) : empty('Done.'), found.more ? el('p', { className: 'intro', textContent: 'Only the first 1,000 rows are shown.' }) : '');
        if (/^\s*(create|drop|alter)\b/i.test(statement)) { tree = await db('tree', at.id); drawNav(); editor.dispatch({ effects: language.reconfigure(sqlLanguage({ dialect: dialect(), schema: names(), upperCaseKeywords: false })) }); }
      } catch (err) {
        note.textContent = '';
        show(err);
      } finally {
        running = 0;
        stop.hidden = true;
        runButton.disabled = false;
      }
    }
    async function plan(analyze) {
      const statement = chosen();
      if (!statement) return;
      note.textContent = 'Planning…';
      try {
        const found = await db('plan', at.id, statement, analyze);
        const total = found.Plan['Total Cost'] || 1;
        // SQLite has no costs, only the steps it takes.
        const costed = found.Plan['Total Cost'] !== undefined;
        const node = (p) => el('li', {}, el('div', {}, el('strong', { textContent: p['Node Type'] }), p['Relation Name'] ? ` on ${p['Relation Name']}` : '', p['Index Name'] ? ` using ${p['Index Name']}` : '',
          costed && el('small', { textContent: ` cost ${p['Total Cost']}, about ${p['Plan Rows']} rows${analyze ? `; actually ${p['Actual Rows']} rows in ${p['Actual Total Time']} ms` : ''}` }),
          costed && el('i', { className: 'db-cost', style: `width:${Math.max(2, (p['Total Cost'] / total) * 120)}px` }), p.Filter ? el('small', { className: 'db-filter', textContent: `Filter: ${p.Filter}` }) : ''),
        p.Plans ? el('ul', {}, ...p.Plans.map(node)) : '');
        note.textContent = !costed ? 'Query plan' : analyze ? `Ran in ${found['Execution Time']} ms` : 'Estimated plan';
        out.replaceChildren(el('ul', { className: 'db-plan' }, node(found.Plan)));
      } catch (err) {
        note.textContent = '';
        show(err);
      }
    }
  }

  connections();
  return { dispose: () => { turn++; dispose(); } };
}
