// Quick Open (Ctrl+P): one box that finds a file, goes to a line, a symbol or a command, by what you
// type first, as VS Code's does:
//   name            files, the ones you used last first
//   name:12:5       that file at that line and column
//   :12             that line in the file in front
//   @name           a symbol in the file in front        (:  groups them in VS Code; here @ alone lists them)
//   #name           a symbol anywhere in the project
//   >name           a command
import { fuzzy } from './explorer.mjs';
import { fileIcon } from './icons.mjs';

const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);

/**
 * What a typed query asks for.
 * @param {string} text
 * @returns {{ mode: 'files' | 'line' | 'commands' | 'symbols' | 'workspace', term: string, line?: number, col?: number }}
 */
export function parseQuery(text) {
  if (text.startsWith('>')) return { mode: 'commands', term: text.slice(1).trim() };
  if (text.startsWith('@')) return { mode: 'symbols', term: text.slice(1).trim() };
  if (text.startsWith('#')) return { mode: 'workspace', term: text.slice(1).trim() };
  const place = /:(\d+)(?::(\d+))?\s*$/.exec(text);
  const at = place && { line: Number(place[1]), col: place[2] ? Number(place[2]) : 1 };
  if (text.startsWith(':')) return { mode: 'line', term: '', ...(at ?? {}) };
  return { mode: 'files', term: (place ? text.slice(0, place.index) : text).trim(), ...(at ?? {}) };
}

/**
 * Files to offer: with nothing typed, the ones last used and then the rest; otherwise the best fuzzy
 * matches, with a nudge for files that were used recently.
 * @param {string[]} files
 * @param {string[]} recent most recent first
 * @param {string} term
 * @param {number} [limit]
 * @returns {{ path: string, at: number[], recent: boolean }[]}
 */
export function rankFiles(files, recent, term, limit = 60) {
  const used = new Map(recent.map((p, i) => [p, i]));
  if (!term) {
    const first = recent.filter((p) => files.includes(p)).map((path) => ({ path, at: [], recent: true }));
    const rest = files.filter((p) => !used.has(p)).map((path) => ({ path, at: [], recent: false }));
    return [...first, ...rest].slice(0, limit);
  }
  const scored = [];
  for (const path of files) {
    const m = fuzzy(term, path);
    if (!m) continue;
    const rank = used.get(path);
    scored.push({ path, at: m.at, recent: rank !== undefined, score: m.score + (rank === undefined ? 0 : Math.max(0, 8 - rank)) });
  }
  return scored.sort((a, b) => b.score - a.score || a.path.length - b.path.length || (a.path < b.path ? -1 : 1)).slice(0, limit).map(({ score, ...rest }) => rest);
}

/**
 * @param {{ files: () => Promise<string[]>, recent: () => string[], open: (path: string, place?: { line: number, col: number }) => void,
 *   goToLine: (line: number, col: number) => void, commands: (term: string) => void, symbols: (term: string) => void,
 *   workspaceSymbols: (term: string) => void, hasEditor: () => boolean }} deps
 */
export function createQuickOpen({ files, recent, open, goToLine, commands, symbols, workspaceSymbols, hasEditor }) {
  const dialog = el('dialog', { id: 'quickopen', className: 'pick' });
  dialog.setAttribute('aria-label', 'Quick open');
  const input = el('input', { spellcheck: false, placeholder: 'Go to file (type : for a line, @ for a symbol, # for the project, > for commands)' });
  input.setAttribute('aria-label', 'Go to file');
  const list = el('ul');
  list.setAttribute('role', 'listbox');
  dialog.append(input, list);
  document.body.append(dialog);

  let all = [];
  let shown = [];
  let selected = 0;
  let hint = '';

  function draw() {
    const q = parseQuery(input.value);
    if (q.mode === 'files') {
      shown = rankFiles(all, recent(), q.term).map((m) => ({ ...m, run: () => open(m.path, q.line ? { line: q.line, col: q.col ?? 1 } : undefined) }));
      hint = shown.length ? '' : 'No file matches';
    } else if (q.mode === 'line') {
      shown = [];
      hint = !hasEditor() ? 'Open a file first' : q.line ? `Press Enter to go to line ${q.line}${q.col > 1 ? `, column ${q.col}` : ''}` : 'Type a line number';
    } else {
      shown = [];
      hint = q.mode === 'commands' ? 'Press Enter to search commands' : q.mode === 'symbols' ? 'Press Enter to list symbols in this file' : 'Press Enter to search symbols in the project';
    }
    selected = Math.min(selected, Math.max(shown.length - 1, 0));
    list.replaceChildren(...shown.map((m, i) => {
      const li = el('li', { className: i === selected ? 'selected' : '' });
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(i === selected));
      const slash = m.path.lastIndexOf('/');
      const name = el('span', { className: 'name' });
      const text = m.path.slice(slash + 1);
      const offset = slash + 1;
      for (let k = 0; k < text.length; k++) {
        const hit = m.at.includes(offset + k);
        name.append(hit ? el('mark', { textContent: text[k] }) : text[k]);
      }
      li.append(fileIcon(m.path), name, el('small', { textContent: m.path.slice(0, Math.max(slash, 0)) }));
      if (m.recent && !input.value.trim()) li.append(el('em', { textContent: 'recently opened' }));
      li.addEventListener('click', () => accept(i));
      return li;
    }));
    if (!shown.length && hint) list.replaceChildren(el('li', { className: 'hint', textContent: hint }));
    list.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  }

  function accept(i = selected) {
    const q = parseQuery(input.value);
    if (q.mode === 'line') {
      if (!q.line || !hasEditor()) return;
      dialog.close();
      return goToLine(q.line, q.col ?? 1);
    }
    if (q.mode === 'commands') { dialog.close(); return commands(q.term); }
    if (q.mode === 'symbols') { dialog.close(); return symbols(q.term); }
    if (q.mode === 'workspace') { dialog.close(); return workspaceSymbols(q.term); }
    const m = shown[i];
    if (!m) return;
    dialog.close();
    m.run();
  }

  input.addEventListener('input', () => { selected = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') selected = Math.min(selected + 1, shown.length - 1);
    else if (e.key === 'ArrowUp') selected = Math.max(selected - 1, 0);
    else if (e.key === 'Enter') { e.preventDefault(); return accept(); }
    else return;
    e.preventDefault();
    draw();
  });
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });

  return {
    /** @param {string} [initial] text to start with, such as ':' for go to line */
    async show(initial = '') {
      all = await files().catch(() => all);
      input.value = initial;
      selected = 0;
      draw();
      if (!dialog.open) dialog.showModal();
      input.focus();
      input.setSelectionRange(initial.length, initial.length);
    },
  };
}
