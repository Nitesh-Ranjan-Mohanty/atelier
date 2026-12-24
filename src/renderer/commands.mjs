// Every command in one place: the palette lists them and the keyboard runs them.
import { fuzzy } from './explorer.mjs';
import { eventKey, resolveBindings } from './keybindings.mjs';

const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);

export const keyOf = eventKey;

export function createCommands() {
  const commands = [];
  let legacy = {}; // the older `keybindings` setting
  let entries = []; // the person's keybindings.json
  let resolved = { bindings: [], problems: [] };
  let contextOf = () => false; // for the conditions the keyboard cannot tell from the event: debugging
  const rebind = () => { resolved = resolveBindings(commands, legacy, entries); };
  const dialog = el('dialog', { id: 'palette' });
  dialog.setAttribute('aria-label', 'Command palette');
  const input = el('input', { placeholder: 'Type a command', spellcheck: false });
  input.setAttribute('aria-label', 'Command');
  const list = el('ul');
  list.setAttribute('role', 'listbox');
  dialog.append(input, list);
  document.body.append(dialog);
  let shown = [];
  let selected = 0;

  // The shortcut shown for a command: its first binding.
  const keyFor = (c) => resolved.bindings.find((b) => b.id === c.id)?.key ?? '';
  // A binding can be limited to where the key is pressed: 'editor' (in a code editor) or '!editor', or to
  // whether a program is being debugged.
  const allowed = (when, e) => {
    if (!when) return true;
    if (when === 'debugging' || when === '!debugging') return contextOf('debugging') === (when === 'debugging');
    const inEditor = !!e.target?.closest?.('.cm-editor');
    return when === 'editor' ? inEditor : !inEditor;
  };

  function draw() {
    const q = input.value.trim();
    shown = q ? commands.map((c) => ({ c, m: fuzzy(q, c.title) })).filter((x) => x.m).sort((a, b) => b.m.score - a.m.score).map((x) => x.c) : commands;
    selected = Math.min(selected, Math.max(shown.length - 1, 0));
    list.replaceChildren(...shown.map((c, i) => {
      const li = el('li', { className: i === selected ? 'selected' : '' });
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', i === selected);
      li.append(el('span', { textContent: c.title }), el('kbd', { textContent: keyFor(c) }));
      li.addEventListener('click', () => run(c));
      return li;
    }));
    list.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  }

  function run(command) {
    dialog.close();
    command.run();
  }

  input.addEventListener('input', () => { selected = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') selected = Math.min(selected + 1, shown.length - 1);
    else if (e.key === 'ArrowUp') selected = Math.max(selected - 1, 0);
    else if (e.key === 'Enter' && shown[selected]) {
      // The key must not go on to press whatever button gets focus when the palette closes.
      e.preventDefault();
      return run(shown[selected]);
    }
    else return;
    e.preventDefault();
    draw();
  });
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });

  // Capture phase, so a binding works from inside an editor too.
  window.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]')) return;
    const key = keyOf(e);
    if (!/^(Ctrl|Alt|Meta)\+|^(Shift\+)?F\d/.test(key)) return;
    // The last binding wins, so what the person wrote beats what the app came with.
    const hit = resolved.bindings.findLast((b) => b.key === key && allowed(b.when, e));
    const command = hit && commands.find((c) => c.id === hit.id);
    // In a terminal, keys belong to the shell unless the command says otherwise.
    if (!command || (e.target.closest?.('.term') && !command.inTerminal)) return;
    e.preventDefault();
    e.stopPropagation();
    command.run();
  }, true);

  return {
    add: (...list) => { commands.push(...list); rebind(); },
    /** Tells the keyboard what is true now (debugging), for bindings with a condition on it. */
    context: (fn) => { contextOf = fn; },
    all: () => commands.map((c) => ({ id: c.id, title: c.title, key: c.key ?? '', when: c.when ?? '' })),
    // Every shortcut now in force, and what was wrong in the files that set them.
    bindings: () => resolved.bindings,
    problems: () => resolved.problems,
    setEntries: (next) => { entries = Array.isArray(next) ? next : []; rebind(); },
    has: (id) => commands.some((c) => c.id === id),
    run: (id) => commands.find((c) => c.id === id)?.run(),
    setOverrides: (next) => { legacy = next ?? {}; rebind(); },
    keyFor,
    // Whether the terminal should leave this key to the app.
    takes: (e) => { const key = keyOf(e); return resolved.bindings.some((b) => b.key === key && commands.find((c) => c.id === b.id)?.inTerminal); },
    open: (initial = '') => { input.value = initial; selected = 0; draw(); dialog.showModal(); input.focus(); },
  };
}
