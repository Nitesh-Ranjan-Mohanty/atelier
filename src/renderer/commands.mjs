// Every command in one place: the palette lists them and the keyboard runs them.
import { fuzzy } from './explorer.mjs';

const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);

export function keyOf(e) {
  const name = e.code.startsWith('Key') ? e.code.slice(3) : e.code.startsWith('Digit') ? e.code.slice(5)
    : { Backquote: '`', Comma: ',', Period: '.', Slash: '/', Backslash: '\\' }[e.code] ?? e.key;
  return [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Meta', name].filter(Boolean).join('+');
}

export function createCommands() {
  const commands = [];
  let overrides = {};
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

  const keyFor = (c) => overrides[c.id] ?? c.key ?? '';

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
    else if (e.key === 'Enter' && shown[selected]) return run(shown[selected]);
    else return;
    e.preventDefault();
    draw();
  });
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });

  // Capture phase, so a binding works from inside an editor too.
  window.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]')) return;
    const key = keyOf(e);
    if (!/^(Ctrl|Alt|Meta)\+|^F\d/.test(key)) return;
    const command = commands.find((c) => keyFor(c) === key);
    // In a terminal, keys belong to the shell unless the command says otherwise.
    if (!command || (e.target.closest?.('.term') && !command.inTerminal)) return;
    e.preventDefault();
    e.stopPropagation();
    command.run();
  }, true);

  return {
    add: (...list) => commands.push(...list),
    all: () => commands.map((c) => ({ id: c.id, title: c.title, key: c.key ?? '' })),
    setOverrides: (next) => { overrides = next; },
    keyFor,
    // Whether the terminal should leave this key to the app.
    takes: (e) => commands.some((c) => c.inTerminal && keyFor(c) === keyOf(e)),
    open: () => { input.value = ''; selected = 0; draw(); dialog.showModal(); input.focus(); },
  };
}
