// The keyboard shortcuts window: every command with its shortcuts, searchable. Click the pencil and press
// the keys you want; a clash with another command is shown. Changes are kept in keybindings.json, as in VS Code.
import { conflictsOf, entriesFor, eventKey, isModifierOnly, normalizeKey } from './keybindings.mjs';

const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);
const icon = (name) => Object.assign(document.createElement('i'), { className: `codicon codicon-${name}` });
const WHEN_TEXT = { '': 'Anywhere', editor: 'In an editor', '!editor': 'Outside editors' };

/**
 * Rows to show for a search: the words must be in the command's title, its id, a shortcut or "user" /
 * "default". Typing a shortcut such as ctrl+p finds the commands on it.
 * @param {{ id: string, title: string, key: string, when: string, source: string }[]} rows
 */
export function filterRows(rows, query) {
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  const asKey = normalizeKey(q);
  const words = q.split(/\s+/);
  return rows.filter((r) => (asKey && r.key === asKey) || words.every((w) => `${r.title} ${r.id} ${r.key} ${r.source}`.toLowerCase().includes(w)));
}

/**
 * @param {{ commands: any, api: any, report: (text: string) => void, openJson: () => void, locked: () => boolean }} deps
 */
export function createShortcuts({ commands, api, report, openJson, locked }) {
  const dialog = el('dialog', { id: 'shortcuts' });
  dialog.setAttribute('aria-label', 'Keyboard shortcuts');
  document.body.append(dialog);
  let query = '';
  let recording = null; // { id, old: binding | null, key: string | null, when: string }

  const titles = () => new Map(commands.all().map((c) => [c.id, c.title]));

  // One row for each shortcut; a command with none gets one empty row, so it can be given one.
  function rowsNow() {
    const names = titles();
    const rows = [];
    for (const c of commands.all()) {
      const mine = commands.bindings().filter((b) => b.id === c.id);
      if (!mine.length) rows.push({ id: c.id, title: c.title, key: '', when: '', source: '', binding: null });
      for (const b of mine) rows.push({ id: c.id, title: c.title, key: b.key, when: b.when, source: b.source, binding: b });
      // Another shortcut for a command that has one: a row of its own to press the keys in.
      if (recording && !recording.old && recording.id === c.id && mine.length) rows.push({ id: c.id, title: c.title, key: '', when: '', source: '', binding: null });
    }
    rows.sort((a, b) => a.title.localeCompare(b.title));
    return { rows, names };
  }

  async function apply(bindings) {
    const entries = entriesFor(commands.all(), bindings);
    try {
      const saved = await api.saveKeys(entries);
      commands.setEntries(saved);
    } catch (err) {
      report(String(err.message).replace(/^.*?Error: /, ''));
    }
    draw();
  }

  const same = (a, b) => a.id === b.id && a.key === b.key && a.when === b.when;

  function draw() {
    const { rows, names } = rowsNow();
    const clashes = conflictsOf(commands.bindings());
    const readOnly = locked();
    const body = el('tbody');
    for (const row of filterRows(rows, query)) {
      const tr = el('tr');
      const editing = recording && row.binding === recording.old && row.id === recording.id;
      const command = el('td', { textContent: row.title });
      command.title = row.id;
      const key = el('td', { className: 'key' });
      if (editing) {
        const text = recording.key ?? 'Press the keys you want, then Enter (Esc to cancel)';
        key.append(el('kbd', { className: 'recording', textContent: text, tabIndex: 0 }));
        const other = recording.key ? clashesWith(recording.key, recording.when, recording.id) : [];
        if (other.length) key.append(el('small', { className: 'clash', textContent: ` Also used by ${other.map((id) => names.get(id) ?? id).join(', ')}` }));
      } else if (row.key) {
        key.append(el('kbd', { textContent: row.key }));
        const others = (clashes.get(row.key) ?? []).filter((id) => id !== row.id);
        if (others.length) {
          const warn = icon('warning');
          warn.title = `Also used by ${others.map((id) => names.get(id) ?? id).join(', ')}`;
          warn.setAttribute('role', 'img');
          warn.setAttribute('aria-label', warn.title);
          key.append(warn);
        }
      }
      const when = el('td', { textContent: row.key || editing ? WHEN_TEXT[editing ? recording.when : row.when] ?? row.when : '' });
      if (editing) {
        const select = el('select');
        select.setAttribute('aria-label', 'Where the shortcut applies');
        select.append(...Object.entries(WHEN_TEXT).map(([v, t]) => el('option', { value: v, textContent: t })));
        select.value = recording.when;
        select.addEventListener('change', () => { recording.when = select.value; draw(); });
        when.replaceChildren(select);
      }
      const source = el('td', { textContent: row.source === 'user' ? 'User' : row.source === 'setting' ? 'Settings' : row.source ? 'Default' : '' });
      const actions = el('td', { className: 'row-actions' });
      const add = (title, name, run) => {
        const b = el('button', { type: 'button', title });
        b.append(icon(name));
        b.setAttribute('aria-label', `${title}: ${row.title}`);
        b.addEventListener('click', run);
        actions.append(b);
      };
      if (!readOnly) {
        if (editing) {
          add('Save this shortcut', 'check', () => finish());
          add('Cancel', 'close', () => { recording = null; draw(); });
        } else {
          add(row.key ? 'Change the shortcut' : 'Give it a shortcut', 'edit', () => { recording = { id: row.id, old: row.binding, key: null, when: row.binding?.when ?? '' }; draw(); dialog.querySelector('kbd.recording')?.focus(); });
          if (row.key) add('Add another shortcut', 'add', () => { recording = { id: row.id, old: null, key: null, when: '' }; draw(); });
          if (row.binding) add('Remove', 'trash', () => apply(commands.bindings().filter((b) => !same(b, row.binding))));
          if (row.source === 'user' || row.source === 'setting') add('Back to the default', 'discard', () => apply(withDefault(row.id)));
        }
      }
      tr.append(command, key, when, source, actions);
      if (editing) tr.className = 'editing';
      body.append(tr);
    }
    const table = el('table');
    table.setAttribute('aria-label', 'Keyboard shortcuts');
    const head = el('thead');
    head.innerHTML = '<tr><th>Command</th><th>Shortcut</th><th>Where</th><th>Set by</th><th><span class="sr-only">Actions</span></th></tr>';
    table.append(head, body);
    const holder = dialog.querySelector('.shortcut-list');
    if (holder) holder.replaceChildren(table);
    const note = dialog.querySelector('.shortcut-note');
    if (note) note.textContent = commands.problems().join(' · ');
    // Keys go to what has focus, and the table was just made again.
    if (recording && !dialog.querySelector('select:focus')) dialog.querySelector('kbd.recording')?.focus();
  }

  // The commands other than this one that already have this shortcut where this one applies.
  function clashesWith(key, when, id) {
    return [...new Set(commands.bindings().filter((b) => b.key === key && b.id !== id && (b.when === when || !b.when || !when)).map((b) => b.id))];
  }

  // What a command's shortcuts are with the person's changes to it taken away.
  function withDefault(id) {
    const defaults = commands.all().find((c) => c.id === id);
    const others = commands.bindings().filter((b) => b.id !== id);
    const key = normalizeKey(defaults?.key);
    return key ? [...others, { id, key, when: defaults.when ?? '', source: 'default' }] : others;
  }

  async function finish() {
    if (!recording?.key) { recording = null; draw(); return; }
    const { id, old, key, when } = recording;
    recording = null;
    const rest = commands.bindings().filter((b) => !(old && same(b, old)));
    await apply([...rest, { id, key, when, source: 'user' }]);
  }

  dialog.addEventListener('keydown', (e) => {
    if (!recording) return;
    if (e.target.tagName === 'SELECT') return;
    e.preventDefault();
    e.stopPropagation();
    if (isModifierOnly(e)) return;
    const key = eventKey(e);
    if (key === 'Escape' && !recording.key) { recording = null; draw(); return; }
    if (key === 'Enter' && recording.key) { finish(); return; }
    recording.key = key;
    draw();
    dialog.querySelector('kbd.recording')?.focus();
  }, true);

  async function open(initial = '') {
    const { entries, error } = await api.keys();
    commands.setEntries(entries);
    query = initial;
    recording = null;
    const search = el('input', { type: 'search', placeholder: 'Search commands, or press a shortcut such as ctrl+p', spellcheck: false, value: query });
    search.setAttribute('aria-label', 'Search keyboard shortcuts');
    search.addEventListener('input', () => { query = search.value; draw(); });
    const head = el('div', { className: 'shortcut-head' });
    const json = el('button', { type: 'button', className: 'text', textContent: 'keybindings.json', title: 'Edit the shortcuts as text' });
    json.addEventListener('click', () => { dialog.close(); openJson(); });
    const reset = el('button', { type: 'button', className: 'text', textContent: 'Reset all', title: 'Take away every change you made' });
    reset.addEventListener('click', async () => { if (!locked()) { recording = null; await apply(commands.all().flatMap((c) => { const key = normalizeKey(c.key); return key ? [{ id: c.id, key, when: c.when ?? '', source: 'default' }] : []; })); } });
    const close = el('button', { type: 'button', textContent: 'Close', className: 'primary' });
    close.addEventListener('click', () => dialog.close());
    head.append(el('h2', { textContent: 'Keyboard shortcuts' }), search, json, reset);
    const list = el('div', { className: 'shortcut-list' });
    const note = el('p', { className: 'shortcut-note error' });
    if (error) note.textContent = error;
    const foot = el('div', { className: 'actions' });
    if (locked()) foot.append(el('small', { textContent: 'Set by your organisation, so they cannot be changed here. ' }));
    foot.append(close);
    dialog.replaceChildren(head, list, note, foot);
    draw();
    if (error) note.textContent = [error, ...commands.problems()].join(' · ');
    dialog.showModal();
    search.focus();
  }

  return { open };
}
