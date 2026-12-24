// The MCP window: servers (saved, or listed by the project), what each offers, and a form to call a tool. A person chooses and presses
// the button; no model is involved anywhere. Everything a server sends is shown as text (or as a picture of a few safe kinds).
import { codicon } from './icons.mjs';
import { button, clean, el, empty } from './gitui.mjs';

const STATE = { idle: ['circle-large-outline', 'Not connected'], connecting: ['sync', 'Connecting…'], ready: ['pass', 'Connected'] };
const first = (text) => String(text ?? '').split('\n').find((l) => l.trim()) ?? '';
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ---- a form made from a tool's input schema ----
const kindOf = (prop) => {
  const types = [].concat(prop?.type ?? []).filter((t) => t !== 'null');
  if (Array.isArray(prop?.enum) && prop.enum.length && prop.enum.every((v) => ['string', 'number', 'boolean'].includes(typeof v))) return 'enum';
  if (types.length !== 1) return 'json';
  if (['boolean', 'integer', 'number', 'string'].includes(types[0])) return types[0];
  if (types[0] === 'array' && ['string', 'integer', 'number'].includes(prop.items?.type) && !prop.items.enum) return 'list';
  return 'json';
};
const BIG_TEXT = /text|content|body|code|query|prompt|message|description|sql|script|command|input/i;

// One input. read() gives the value, undefined to leave it out, or throws a sentence.
function field(name, prop = {}, required, ids) {
  const kind = kindOf(prop);
  const id = `${ids}-${name}`.replace(/[^\w-]/g, '_');
  const label = el('label', { htmlFor: id, className: 'mcp-label' }, el('span', { textContent: prop.title || name }), required ? el('b', { textContent: ' *', title: 'Required' }) : '');
  const hint = [prop.description, kind === 'list' ? 'One value on each line' : '', kind === 'json' ? 'JSON' : ''].filter(Boolean).join('. ');
  const mistake = el('small', { className: 'mcp-mistake', role: 'alert' });
  const wrap = el('div', { className: 'mcp-field' }, label);
  const need = () => { if (required) throw new Error('This is required'); return undefined; };
  let read;
  if (kind === 'boolean') {
    const box = el('input', { type: 'checkbox', id, checked: prop.default === true });
    wrap.className = 'mcp-field check';
    wrap.replaceChildren(box, label);
    read = () => (box.checked ? true : (required || prop.default === true ? false : undefined));
  } else if (kind === 'enum') {
    const group = el('div', { className: 'mcp-radios', role: 'radiogroup' });
    group.setAttribute('aria-labelledby', label.id ||= `${id}-l`);
    const options = required ? prop.enum : [undefined, ...prop.enum];
    options.forEach((v, n) => {
      const radio = el('input', { type: 'radio', name: id, id: `${id}-${n}`, checked: v === undefined ? prop.default === undefined : v === prop.default });
      radio.dataset.value = v === undefined ? '' : JSON.stringify(v);
      group.append(el('label', { className: 'mcp-radio' }, radio, el('span', { textContent: v === undefined ? '(none)' : String(v) })));
    });
    if (required && prop.default === undefined) group.querySelector('input').checked = false;
    read = () => { const on = group.querySelector('input:checked'); return on && on.dataset.value ? JSON.parse(on.dataset.value) : need(); };
    wrap.append(group);
  } else if (kind === 'integer' || kind === 'number') {
    const input = el('input', { type: 'number', id, step: kind === 'integer' ? '1' : 'any', value: prop.default ?? '' });
    if (prop.minimum !== undefined) input.min = prop.minimum;
    if (prop.maximum !== undefined) input.max = prop.maximum;
    read = () => {
      if (input.value.trim() === '') return need();
      const n = Number(input.value);
      if (!Number.isFinite(n)) throw new Error('This is not a number');
      if (kind === 'integer' && !Number.isInteger(n)) throw new Error('This must be a whole number');
      if (prop.minimum !== undefined && n < prop.minimum) throw new Error(`This must be at least ${prop.minimum}`);
      if (prop.maximum !== undefined && n > prop.maximum) throw new Error(`This must be at most ${prop.maximum}`);
      return n;
    };
    wrap.append(input);
  } else if (kind === 'string' && (prop.maxLength > 200 || (prop.maxLength === undefined && BIG_TEXT.test(name)) || prop.format === 'multiline')) {
    const area = el('textarea', { id, rows: 3, value: prop.default ?? '', spellcheck: false });
    read = () => (area.value === '' ? need() : area.value);
    wrap.append(area);
  } else if (kind === 'string') {
    const input = el('input', { type: 'text', id, value: prop.default ?? '', spellcheck: false });
    if (prop.maxLength) input.maxLength = prop.maxLength;
    read = () => {
      if (input.value === '') return need();
      if (prop.minLength && input.value.length < prop.minLength) throw new Error(`This must be at least ${prop.minLength} characters`);
      return input.value;
    };
    wrap.append(input);
  } else {
    // A list of plain values, or anything with a shape of its own, is typed in as it is: one value a line, or JSON.
    const area = el('textarea', { id, rows: kind === 'list' ? 3 : 4, spellcheck: false, value: prop.default === undefined ? '' : kind === 'list' ? prop.default.join('\n') : JSON.stringify(prop.default, null, 2) });
    read = () => {
      const raw = area.value;
      if (!raw.trim()) return need();
      if (kind === 'list') {
        return raw.split('\n').filter((l) => l.trim()).map((l) => {
          if (prop.items.type === 'string') return l;
          const n = Number(l);
          if (!Number.isFinite(n) || (prop.items.type === 'integer' && !Number.isInteger(n))) throw new Error(`"${l}" is not a ${prop.items.type === 'integer' ? 'whole ' : ''}number`);
          return n;
        });
      }
      try { return JSON.parse(raw); } catch { throw new Error('This is not valid JSON'); }
    };
    wrap.append(area);
  }
  if (hint) wrap.append(el('small', { className: 'mcp-hint', textContent: hint }));
  wrap.append(mistake);
  return { node: wrap, name, read: () => { mistake.textContent = ''; try { return read(); } catch (err) { mistake.textContent = err.message; throw err; } } };
}

// The arguments of a tool, as a form, or as JSON typed in whole. read() returns the arguments or throws.
function argumentsForm(schema, ids) {
  const props = schema?.properties && typeof schema.properties === 'object' ? schema.properties : {};
  const required = new Set(Array.isArray(schema?.required) ? schema.required : []);
  const fields = Object.entries(props).slice(0, 60).map(([name, prop]) => field(name, prop, required.has(name), ids));
  const form = el('div', { className: 'mcp-form' }, ...fields.map((f) => f.node));
  if (!fields.length) form.append(el('p', { className: 'mcp-hint', textContent: 'This tool takes no arguments.' }));
  const json = el('textarea', { className: 'mcp-json', rows: 6, spellcheck: false, value: '{}', hidden: true });
  json.setAttribute('aria-label', 'Arguments as JSON');
  let raw = false;
  const mode = el('div', { className: 'mcp-seg', role: 'group', 'aria-label': 'How to give the arguments' });
  const draw = () => mode.replaceChildren(...[['Form', false], ['JSON', true]].map(([text, on]) => {
    const b = el('button', { type: 'button', textContent: text, className: raw === on ? 'on' : '' });
    b.setAttribute('aria-pressed', String(raw === on));
    b.addEventListener('click', () => {
      if (raw === on) return;
      if (on) { try { json.value = JSON.stringify(collect(), null, 2); } catch { /* the form is not valid yet: start from what is there */ } }
      raw = on;
      form.hidden = on;
      json.hidden = !on;
      draw();
    });
    return b;
  }));
  const collect = () => {
    const args = {};
    let bad = null;
    for (const f of fields) {
      try { const v = f.read(); if (v !== undefined) args[f.name] = v; } catch (err) { bad ??= f; }
    }
    if (bad) { bad.node.querySelector('input, textarea')?.focus(); throw new Error('Some arguments need attention'); }
    return args;
  };
  draw();
  return {
    node: el('div', {}, ...(fields.length ? [mode] : []), form, json),
    read() {
      if (!raw) return collect();
      let value;
      try { value = JSON.parse(json.value || '{}'); } catch { throw new Error('The arguments are not valid JSON'); }
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('The arguments must be a JSON object');
      return value;
    },
  };
}

// ---- what came back ----
function resultView(result, { copy, read } = {}) {
  const box = el('div', { className: 'mcp-result' });
  const parts = [];
  const head = el('div', { className: `mcp-result-head${result.isError ? ' bad' : ''}` }, codicon(result.isError ? 'error' : 'pass'),
    el('strong', { textContent: result.isError ? 'The tool reported an error' : 'Done' }), el('small', { textContent: result.ms !== undefined ? ` in ${result.ms < 1000 ? `${result.ms} ms` : `${(result.ms / 1000).toFixed(1)} s`}` : '' }));
  box.append(head);
  const blocks = result.content ?? (result.messages ?? []).map((m) => ({ ...m, role: m.role }));
  for (const b of blocks) {
    if (b.role) box.append(el('small', { className: 'mcp-role', textContent: b.role }));
    if (b.type === 'image') box.append(el('img', { className: 'mcp-image', src: `data:${b.mimeType};base64,${b.data}`, alt: 'An image the tool returned' }));
    else if (b.type === 'link') {
      const row = el('div', { className: 'mcp-link' }, codicon('link'), el('span', { textContent: `${b.name ? `${b.name}: ` : ''}${b.uri}`, title: b.description }));
      if (read) row.append(button({ text: 'Read it', title: 'Ask the server for this resource', run: () => read(b.uri) }));
      box.append(row);
    } else if (b.type === 'other') box.append(el('p', { className: 'mcp-note', textContent: b.note }));
    else {
      if (b.uri) box.append(el('small', { className: 'mcp-note', textContent: `${b.uri}${b.mimeType ? ` (${b.mimeType})` : ''}` }));
      if (b.text !== undefined) { box.append(el('pre', { className: 'mcp-pre', textContent: b.text })); parts.push(b.text); }
      if (b.note) box.append(el('p', { className: 'mcp-note', textContent: b.note }));
      if (b.text === undefined && !b.note && b.type !== 'text') box.append(el('p', { className: 'mcp-note', textContent: 'Nothing to show' }));
    }
  }
  if (!blocks.length && !result.structured) box.append(el('p', { className: 'mcp-note', textContent: 'The server returned no content' }));
  if (result.structured) {
    const text = JSON.stringify(result.structured, null, 2);
    parts.push(text);
    box.append(el('details', { className: 'mcp-structured' }, el('summary', { textContent: 'Structured result' }), el('pre', { className: 'mcp-pre', textContent: text })));
  }
  if (result.structuredNote) box.append(el('p', { className: 'mcp-note', textContent: result.structuredNote }));
  if (parts.length && copy) head.append(el('span', { className: 'spacer' }), button({ icon: 'copy', text: 'Copy', title: 'Copy the text of the answer', run: () => copy(parts.join('\n\n')) }));
  return box;
}

const chip = (text, title = '') => el('span', { className: 'mcp-chip', textContent: text, title });

export function mcpTool(body, { api, confirm, settings }) {
  let status = null;
  let selected = localStorage.getItem('mcp.selected') ?? null;
  let detail = null; // what the connected server offers
  let tab = 'tools';
  let picked = null;
  let editing = null; // { id?, spec } while the form is open
  let problem = '';
  let disposed = false;
  const busy = new Set();
  const ids = `mcp${Math.floor(Math.random() * 1e6)}`;

  // Not a <nav> element: the window's own style for those is a 35 px bar.
  const nav = el('div', { className: 'mcp-nav', role: 'navigation' });
  nav.setAttribute('aria-label', 'MCP servers');
  const main = el('div', { className: 'mcp-main' });
  body.append(el('div', { className: 'mcp-body' }, nav, main));

  const copy = (text) => api.copyText(text);
  const server = () => status?.servers.find((s) => s.id === selected) ?? null;

  async function load() {
    try {
      status = await api.mcp('status');
    } catch (err) {
      problem = clean(err);
      status = status ?? { enabled: false, servers: [], problems: [] };
    }
    if (disposed) return;
    const s = server();
    if (selected && !s) selected = null;
    if (s?.state === 'ready') { try { detail = await api.mcp('detail', s.id); } catch { detail = null; } } else detail = null;
    if (disposed) return;
    drawNav();
    drawMain();
  }
  const off = api.onMcp(() => load());

  // ---- the list of servers ----
  function drawNav() {
    nav.replaceChildren();
    const head = el('div', { className: 'mcp-nav-head' }, el('strong', { textContent: 'Servers' }), el('span', { className: 'spacer' }),
      button({ icon: 'add', title: 'Add a server', run: () => { editing = { spec: { name: '', type: 'stdio', command: '', args: [], env: {}, cwd: '', url: '', headers: {} } }; selected = null; drawNav(); drawMain(); } }));
    nav.append(head);
    const list = el('ul', { className: 'mcp-servers' });
    for (const s of status?.servers ?? []) {
      const [icon, word] = STATE[s.state] ?? STATE.idle;
      const row = el('button', { type: 'button', title: s.line, className: `mcp-server${s.id === selected && !editing ? ' on' : ''} ${s.state}` },
        el('span', { className: 'mcp-state', title: word }, codicon(icon), el('span', { className: 'mcp-sr', textContent: word })),
        el('span', { className: 'mcp-server-text' }, el('strong', { textContent: s.name }), el('small', { textContent: s.summary })),
        ...(s.source === 'project' ? [chip('Project', 'Listed in .mcp.json in this folder')] : []));
      row.setAttribute('aria-current', String(s.id === selected && !editing));
      row.addEventListener('click', () => { selected = s.id; editing = null; picked = null; problem = ''; localStorage.setItem('mcp.selected', s.id); load(); });
      list.append(el('li', {}, row));
    }
    if (!list.children.length) list.append(el('li', { className: 'mcp-none', textContent: 'No servers yet. Add one with the plus.' }));
    nav.append(list);
    for (const p of status?.problems ?? []) nav.append(el('p', { className: 'mcp-note warn' }, codicon('warning'), p));
    nav.append(el('p', { className: 'mcp-note' }, codicon('info'), `The project's servers come from ${status?.projectFile ?? '.mcp.json'} and start only when you approve them.`));
  }

  // ---- adding and editing a server ----
  function editor() {
    const { spec } = editing;
    let kind = spec.type;
    const input = (value, props = {}) => el('input', { type: 'text', value, spellcheck: false, ...props });
    const lines = (value, props = {}) => el('textarea', { rows: 3, value, spellcheck: false, ...props });
    const name = input(spec.name, { placeholder: 'A name for it', maxLength: 60 });
    const command = input(spec.command, { placeholder: 'npx, node, python3 or a full path' });
    const args = lines((spec.args ?? []).join('\n'), { placeholder: 'One argument on each line' });
    const env = lines(Object.entries(spec.env ?? {}).map(([k, v]) => `${k}=${v}`).join('\n'), { placeholder: 'NAME=value, one on each line. ${TOKEN} uses the environment' });
    const cwd = input(spec.cwd ?? '', { placeholder: 'Folder to run in (empty: this project, else your home)' });
    const url = input(spec.url ?? '', { placeholder: 'https://example.com/mcp' });
    const headers = lines(Object.entries(spec.headers ?? {}).map(([k, v]) => `${k}: ${v}`).join('\n'), { placeholder: 'Authorization: Bearer ${TOKEN}, one on each line' });
    const mistake = el('p', { className: 'mcp-mistake', role: 'alert' });
    const stdioBox = el('div', { className: 'mcp-form' }, ...[['Program', command], ['Arguments', args], ['Environment', env], ['Folder', cwd]].map(([t, c]) => el('label', { className: 'mcp-field' }, el('span', { className: 'mcp-label', textContent: t }), c)));
    const httpBox = el('div', { className: 'mcp-form' }, ...[['Address', url], ['Headers', headers]].map(([t, c]) => el('label', { className: 'mcp-field' }, el('span', { className: 'mcp-label', textContent: t }), c)));
    const seg = el('div', { className: 'mcp-seg', role: 'group', 'aria-label': 'Kind of server' });
    const draw = () => {
      stdioBox.hidden = kind !== 'stdio';
      httpBox.hidden = kind !== 'http';
      seg.replaceChildren(...[['A program on this computer', 'stdio'], ['A web address', 'http']].map(([text, k]) => {
        const b = el('button', { type: 'button', textContent: text, className: kind === k ? 'on' : '' });
        b.setAttribute('aria-pressed', String(kind === k));
        b.addEventListener('click', () => { kind = k; draw(); });
        return b;
      }));
    };
    draw();
    const parse = (text, sep) => Object.fromEntries(text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const i = l.indexOf(sep); return i < 0 ? [l, ''] : [l.slice(0, i).trim(), l.slice(i + sep.length).trim()]; }));
    const save = async () => {
      mistake.textContent = '';
      try {
        const next = kind === 'stdio'
          ? { name: name.value, command: command.value, args: args.value.split('\n').filter((l) => l.length), env: parse(env.value, '='), cwd: cwd.value }
          : { name: name.value, url: url.value, headers: parse(headers.value, ':') };
        const id = await api.mcp('save', { ...next, id: editing.id });
        selected = id;
        editing = null;
        localStorage.setItem('mcp.selected', id);
        await load();
      } catch (err) {
        mistake.textContent = clean(err);
      }
    };
    return el('div', { className: 'mcp-edit' }, el('h3', { textContent: editing.id ? 'Edit server' : 'Add a server' }),
      el('label', { className: 'mcp-field' }, el('span', { className: 'mcp-label', textContent: 'Name' }), name), seg, stdioBox, httpBox,
      el('p', { className: 'mcp-hint', textContent: 'A program is started when you connect, and stopped when you disconnect. Put a token in the environment and write ${NAME} here, so it is not saved in this file.' }),
      mistake, el('div', { className: 'mcp-actions' }, button({ text: 'Save', primary: true, run: save }), button({ text: 'Cancel', run: () => { editing = null; drawNav(); drawMain(); } })));
  }

  // ---- the chosen server ----
  async function connect(s) {
    problem = '';
    let approval;
    if (s.source === 'project') {
      const note = Object.keys(s.spec.env ?? {}).length ? ` It is given: ${Object.entries(s.spec.env).map(([k, v]) => `${k}=${v}`).join(', ')}.` : '';
      if (!(await confirm(`${s.name} is listed in ${status.projectFile} in this folder. Connecting starts: ${s.line}.${note} Only do this if you trust this project.`, { ok: 'Start it', danger: true }))) return;
      approval = s.approval;
    }
    busy.add(s.id);
    drawMain();
    try {
      await api.mcp('connect', s.id, approval);
    } catch (err) {
      problem = clean(err);
    }
    busy.delete(s.id);
    await load();
  }

  function header(s) {
    const [icon, word] = STATE[s.state] ?? STATE.idle;
    const bar = el('div', { className: 'mcp-head' }, el('h3', { textContent: s.name }), el('span', { className: `mcp-state ${s.state}` }, codicon(icon), ` ${word}`), el('span', { className: 'spacer' }));
    if (s.state === 'ready') bar.append(button({ text: 'Disconnect', run: async () => { try { await api.mcp('disconnect', s.id); } catch (err) { problem = clean(err); } await load(); } }));
    else bar.append(button({ text: busy.has(s.id) ? 'Connecting…' : 'Connect', primary: true, run: () => connect(s) }));
    if (s.source === 'yours') {
      bar.append(button({ icon: 'edit', title: 'Edit', run: () => { editing = { id: s.id, spec: s.spec }; drawNav(); drawMain(); } }),
        button({ icon: 'trash', title: 'Remove this server', run: async () => { if (await confirm(`Remove ${s.name}? It is disconnected and forgotten.`, { ok: 'Remove', danger: true })) { await api.mcp('remove', s.id); selected = null; await load(); } } }));
    }
    return bar;
  }

  function drawMain() {
    main.replaceChildren();
    if (!status) { main.append(empty('Loading…')); return; }
    if (!status.enabled) { main.append(el('div', { className: 'mcp-intro' }, el('h3', { textContent: 'MCP is turned off' }), el('p', { textContent: 'It is turned off in settings or by your organization.' }))); return; }
    if (editing) { main.append(editor()); return; }
    const s = server();
    if (!s) {
      main.append(el('div', { className: 'mcp-intro' }, el('h3', { textContent: 'MCP servers' }),
        el('p', { textContent: 'An MCP server offers tools, such as "search tickets" or "check a pipeline". Connect to one, choose a tool, fill in its form and press Call. You decide what is called and with what; no AI is involved.' }),
        el('p', { textContent: 'A server that runs a program is started on this computer, with the same rights as a terminal you open. Only connect to servers you trust. Every connection and call is written to the audit log, names only, never what was sent or answered.' }),
        ...(problem ? [el('p', { className: 'mcp-mistake', role: 'alert', textContent: problem })] : [])));
      return;
    }
    main.append(header(s));
    const info = s.error || problem;
    if (info) main.append(el('p', { className: 'mcp-mistake', role: 'alert' }, codicon('error'), ` ${info}`));
    if (s.state !== 'ready') {
      main.append(el('div', { className: 'mcp-intro' }, el('p', { className: 'mcp-code', textContent: s.line }),
        ...(s.type === 'stdio' && !status.stdioAllowed ? [el('p', { className: 'mcp-note warn' }, codicon('warning'), 'Servers that run a program are not allowed here, because terminals are turned off.')] : []),
        el('p', { textContent: s.state === 'connecting' ? 'Connecting…' : s.source === 'project' ? 'Connecting asks you first, because this server is started by a file in the project.' : 'Not connected. Connect to see what it offers.' })));
      return;
    }
    if (!detail) { main.append(empty('Loading what the server offers…')); return; }
    const meta = el('p', { className: 'mcp-meta' }, `${detail.server.title || detail.server.name || 'Server'}${detail.server.version ? ` ${detail.server.version}` : ''} · protocol ${detail.protocolVersion}`);
    main.append(meta);
    if (detail.instructions) main.append(el('details', { className: 'mcp-instructions' }, el('summary', { textContent: 'What the server says about itself' }), el('p', { textContent: detail.instructions })));
    for (const w of detail.warnings ?? []) main.append(el('p', { className: 'mcp-note warn' }, codicon('warning'), w));
    const tabs = el('div', { className: 'mcp-tabs', role: 'tablist' });
    const labelled = [['tools', 'Tools', detail.tools.length], ['resources', 'Resources', detail.resources.length], ['prompts', 'Prompts', detail.prompts.length], ['log', 'Log', null]];
    for (const [id, text, n] of labelled) {
      const b = el('button', { type: 'button', role: 'tab', className: tab === id ? 'on' : '' }, text, n === null ? '' : el('em', { textContent: String(n) }));
      b.setAttribute('aria-selected', String(tab === id));
      b.addEventListener('click', () => { tab = id; picked = null; drawMain(); });
      tabs.append(b);
    }
    main.append(tabs);
    main.append(tab === 'log' ? logView(s) : browser(s));
  }

  function logView(s) {
    const pre = el('pre', { className: 'mcp-pre mcp-log', textContent: detail.logs.length ? detail.logs.join('\n') : 'The server has not written anything.' });
    return el('div', { className: 'mcp-logbox' }, el('p', { className: 'mcp-hint', textContent: 'What the server wrote to its error output, and the log messages it sent.' }), pre,
      button({ text: 'Look again', run: async () => { try { detail = await api.mcp('detail', s.id); } catch { /* disconnected */ } drawMain(); } }));
  }

  // The items of one kind, and the chosen one's form and answer.
  function browser(s) {
    const items = tab === 'tools' ? detail.tools : tab === 'resources' ? detail.resources : detail.prompts;
    const key = (i) => (tab === 'resources' ? i.uri : i.name);
    const search = el('input', { type: 'search', placeholder: `Search ${tab}`, className: 'mcp-search' });
    search.setAttribute('aria-label', `Search ${tab}`);
    const list = el('ul', { className: 'mcp-items' });
    const panel = el('div', { className: 'mcp-panel' });
    const drawList = () => {
      const q = search.value.trim().toLowerCase();
      list.replaceChildren(...items.filter((i) => !q || `${i.name} ${i.title ?? ''} ${i.description} ${i.uri ?? ''}`.toLowerCase().includes(q)).map((i) => {
        const row = el('button', { type: 'button', className: `mcp-item${picked === key(i) ? ' on' : ''}` }, el('strong', { textContent: i.title || i.name }), el('small', { textContent: first(i.description) || i.uri || '' }));
        row.setAttribute('aria-current', String(picked === key(i)));
        row.addEventListener('click', () => { picked = key(i); drawList(); drawPanel(); });
        return el('li', {}, row);
      }));
      if (!list.children.length) list.append(el('li', { className: 'mcp-none', textContent: items.length ? 'Nothing matches.' : `This server offers no ${tab}.` }));
    };
    const drawPanel = () => {
      const item = items.find((i) => key(i) === picked);
      panel.replaceChildren(item ? (tab === 'tools' ? toolPanel(s, item) : tab === 'resources' ? resourcePanel(s, item) : promptPanel(s, item)) : el('p', { className: 'mcp-hint', textContent: `Choose one of the ${tab} to see it.` }));
    };
    search.addEventListener('input', drawList);
    drawList();
    drawPanel();
    return el('div', { className: 'mcp-browser' }, el('div', { className: 'mcp-listbox' }, search, list), panel);
  }

  // Runs a request, showing that it is running and then its answer or why it failed.
  function runner(area, label, work) {
    const go = button({ text: label, primary: true, run: async () => {
      go.disabled = true;
      area.replaceChildren(el('p', { className: 'mcp-note' }, codicon('sync'), ' Waiting for the server…'));
      try {
        area.replaceChildren(resultView(await work(), { copy, read: (uri) => readInto(area, uri) }));
      } catch (err) {
        area.replaceChildren(el('p', { className: 'mcp-mistake', role: 'alert' }, codicon('error'), ` ${clean(err)}`));
      }
      go.disabled = false;
    } });
    return go;
  }
  const readInto = async (area, uri) => {
    const s = server();
    try { area.replaceChildren(resultView(await api.mcp('read', s.id, uri), { copy })); } catch (err) { area.replaceChildren(el('p', { className: 'mcp-mistake', role: 'alert', textContent: clean(err) })); }
  };

  function toolPanel(s, tool) {
    const form = argumentsForm(tool.inputSchema, `${ids}-${tool.name}`);
    const area = el('div', { className: 'mcp-answer', ariaLive: 'polite' });
    const hints = [tool.annotations.readOnlyHint && chip('Read only', 'The server says this tool does not change anything'), tool.annotations.destructiveHint === true && !tool.annotations.readOnlyHint && chip('Destructive', 'The server says this tool can destroy or overwrite things')].filter(Boolean);
    const go = runner(area, 'Call', () => api.mcp('call', s.id, tool.name, form.read()));
    return el('div', {}, el('h4', { textContent: tool.title || tool.name }), ...(tool.title ? [el('p', { className: 'mcp-code', textContent: tool.name })] : []), ...(hints.length ? [el('div', { className: 'mcp-chips' }, ...hints)] : []),
      ...(tool.description ? [el('p', { className: 'mcp-description', textContent: tool.description })] : []), form.node, el('div', { className: 'mcp-actions' }, go), area);
  }

  function resourcePanel(s, resource) {
    const area = el('div', { className: 'mcp-answer', ariaLive: 'polite' });
    return el('div', {}, el('h4', { textContent: resource.name || resource.uri }), el('p', { className: 'mcp-code', textContent: resource.uri }), ...(resource.mimeType ? [el('div', { className: 'mcp-chips' }, chip(resource.mimeType))] : []),
      ...(resource.description ? [el('p', { className: 'mcp-description', textContent: resource.description })] : []), el('div', { className: 'mcp-actions' }, runner(area, 'Read', () => api.mcp('read', s.id, resource.uri))), area);
  }

  function promptPanel(s, prompt) {
    const fields = prompt.arguments.map((a) => field(a.name, { type: 'string', description: a.description }, a.required, `${ids}-p-${prompt.name}`));
    const area = el('div', { className: 'mcp-answer', ariaLive: 'polite' });
    const read = () => {
      const args = {};
      let bad = false;
      for (const f of fields) { try { const v = f.read(); if (v !== undefined) args[f.name] = v; } catch { bad = true; } }
      if (bad) throw new Error('Some arguments need attention');
      return args;
    };
    return el('div', {}, el('h4', { textContent: prompt.name }), ...(prompt.description ? [el('p', { className: 'mcp-description', textContent: prompt.description })] : []),
      el('div', { className: 'mcp-form' }, ...fields.map((f) => f.node)), el('div', { className: 'mcp-actions' }, runner(area, 'Get the prompt', () => api.mcp('prompt', s.id, prompt.name, read()))), area);
  }

  load();
  return { dispose() { disposed = true; off?.(); } };
}
