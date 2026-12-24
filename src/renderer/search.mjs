// The search view in the sidebar: search, replace in files, and lists of places from elsewhere
// (such as references from a language server).
import { codicon, fileIcon } from './icons.mjs';

const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : word.endsWith('ch') ? 'es' : 's'}`;

/**
 * @param {{ input: HTMLInputElement, include: HTMLInputElement, exclude: HTMLInputElement, replacement: HTMLInputElement, replaceAll: HTMLElement,
 *   undo: HTMLElement, toggles: Record<string, HTMLElement>, summary: HTMLElement, list: HTMLElement, api: any,
 *   onPick: Function, unsaved: () => string[], onReplaced: () => void, confirm: (text: string, options?: object) => Promise<boolean>,
 *   excludeGlobs?: () => string[], openPaths?: () => string[], clear?: HTMLElement, collapse?: HTMLElement }} deps
 */
export function createSearch({ input, include, exclude, replacement, replaceAll, undo, toggles, summary, list, api, onPick, unsaved, onReplaced, confirm, excludeGlobs = () => [], openPaths = () => [], clear, collapse }) {
  let timer;
  let latest = 0;
  let busy = false;
  let last = null; // what the list on screen was searched for: { query, options, result }

  const wantsReplace = () => replacement.value !== '';
  const showing = () => list.classList.toggle('replacing', wantsReplace() && !!last);

  // Replaces the chosen matches, or every match when there is no target list.
  async function replaceIn(targets, wording) {
    if (busy || !last) return;
    busy = true;
    list.setAttribute('aria-busy', 'true');
    const { query, options } = last;
    try {
      const result = await api.replace(query, options, replacement.value, targets, unsaved());
      const skipped = result.skipped.length ? ` ${plural(result.skipped.length, 'file')} left alone (${[...new Set(result.skipped.map((s) => s.reason))].join('; ')}).` : '';
      summary.textContent = result.count ? `Replaced ${plural(result.count, 'match')} in ${plural(result.files, 'file')}${wording}.${skipped}` : `Nothing was replaced.${skipped}`;
      undo.hidden = !result.files;
      onReplaced();
    } catch (err) {
      summary.textContent = err.message.replace(/^.*?Error: /, '');
    } finally {
      busy = false;
    }
    last = null;
    await run({ keepSummary: true });
  }

  async function replaceEverything() {
    clearTimeout(timer);
    await run(); // so the question is about what is really in the box
    if (!last?.result.count) return;
    const { count, files } = last.result;
    const left = files.filter((f) => unsaved().includes(f.path)).length;
    const text = replacement.value;
    const message = `Replace ${last.result.truncated ? 'more than ' : ''}${plural(count, 'match')} in ${last.result.truncated ? 'many files' : plural(files.length, 'file')} with ${text ? `"${text}"` : 'nothing'}?`
      + `${left ? ` ${plural(left, 'file')} with unsaved changes will be skipped.` : ''} Undo is offered straight afterwards.`;
    if (await confirm(message, { ok: 'Replace', danger: true })) await replaceIn(null, '');
  }

  const action = (title, icon, run) => {
    const button = el('button', { title, className: 'row-action' });
    button.append(codicon(icon));
    button.addEventListener('click', (e) => { e.stopPropagation(); run(); });
    return button;
  };

  function row(path, match) {
    const li = el('li', { className: 'match', title: `${path}:${match.line}` });
    const text = el('span', { className: 'text' });
    const before = match.preview.slice(0, match.at).replace(/^\s+/, '');
    const found = match.preview.slice(match.at, match.at + match.length);
    text.append(before, el('mark', { textContent: found, className: match.replacement === undefined ? '' : 'old' }));
    if (match.replacement !== undefined) text.append(el('ins', { textContent: match.replacement }));
    text.append(match.preview.slice(match.at + match.length));
    li.append(text, el('small', { textContent: match.line }),
      action('Replace this match', 'replace', () => replaceIn([{ path, matches: [{ line: match.line, col: match.col, length: match.length }] }], '')));
    li.tabIndex = 0;
    li.addEventListener('keydown', (e) => { if (e.key === 'Enter') li.click(); });
    li.addEventListener('click', () => {
      list.querySelector('.selected')?.classList.remove('selected');
      li.classList.add('selected');
      onPick(path, match);
    });
    return li;
  }

  function group({ path, matches }) {
    const slash = path.lastIndexOf('/');
    const li = el('li');
    const head = el('div', { className: 'file', title: path });
    const chevron = codicon('chevron-down');
    head.append(chevron, fileIcon(path), el('span', { className: 'name', textContent: path.slice(slash + 1) }),
      el('small', { textContent: path.slice(0, Math.max(slash, 0)) }), el('span', { className: 'count', textContent: matches.length }),
      action('Replace in this file', 'replace-all', () => replaceIn([{ path }], ` in ${path}`)));
    const children = el('ul');
    children.append(...matches.map((m) => row(path, m)));
    head.addEventListener('click', () => {
      children.hidden = !children.hidden;
      chevron.className = `codicon codicon-chevron-${children.hidden ? 'right' : 'down'}`;
    });
    li.append(head, children);
    return li;
  }

  const describe = (result) => (!result.count ? 'No results'
    : `${plural(result.count, 'match')} in ${plural(result.files.length, 'file')}${result.truncated ? ' (first ones only; narrow the search)' : ''}`);

  async function run({ keepSummary = false } = {}) {
    clearTimeout(timer);
    const mine = ++latest;
    list.setAttribute('aria-busy', 'true'); // clicks on rows are ignored until the list is current
    const query = input.value;
    const options = { include: include.value };
    for (const [name, button] of Object.entries(toggles)) options[name] = button.getAttribute('aria-pressed') === 'true';
    // The settings' exclusions go with the ones typed, unless the toggle for them is off.
    options.exclude = [exclude?.value ?? '', ...(options.ignoreFiles === false ? [] : excludeGlobs())].map((s) => s.trim()).filter(Boolean).join(',');
    if (options.openOnly) options.only = openPaths();
    const asked = { ...options };
    if (wantsReplace()) options.replace = replacement.value;
    list.classList.remove('static');
    if (!query) list.replaceChildren();
    if (!keepSummary) summary.textContent = query ? 'Searching…' : '';
    let result;
    try {
      result = await api.search(query, options);
    } catch (err) {
      result = { error: err.message };
    }
    if (mine !== latest || result.cancelled) return;
    list.setAttribute('aria-busy', 'false');
    if (result.error) {
      last = null;
      list.replaceChildren();
      summary.textContent = result.error.replace(/^.*?Error: /, '');
      return;
    }
    // What a later replace searches for is what produced this list, not whatever is typed since.
    last = query ? { query, options: asked, result } : null;
    if (query && result.count) remember(query);
    list.replaceChildren(...result.files.map(group));
    showing();
    if (!query) return;
    if (!keepSummary) summary.textContent = describe(result);
  }

  // What was searched for before, with the arrow keys in the box, as in VS Code.
  const KEY = 'search-history';
  let past = [];
  try { past = JSON.parse(localStorage.getItem(KEY) ?? '[]').filter((s) => typeof s === 'string'); } catch { past = []; }
  let at = -1;
  const remember = (query) => {
    past = [query, ...past.filter((q) => q !== query)].slice(0, 30);
    at = -1;
    try { localStorage.setItem(KEY, JSON.stringify(past)); } catch { /* a full store is not a reason to stop searching */ }
  };
  input.addEventListener('keydown', (e) => {
    if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.altKey || e.ctrlKey || !past.length) return;
    e.preventDefault();
    at = Math.max(-1, Math.min(past.length - 1, at + (e.key === 'ArrowUp' ? 1 : -1)));
    input.value = at < 0 ? '' : past[at];
    later();
  });
  clear?.addEventListener('click', () => { input.value = ''; exclude.value = ''; run(); input.focus(); });
  collapse?.addEventListener('click', () => {
    const groups = [...list.querySelectorAll(':scope > li > ul')];
    const open = groups.some((g) => !g.hidden);
    for (const g of groups) { g.hidden = open; g.previousElementSibling?.querySelector('.codicon')?.classList.replace(open ? 'codicon-chevron-down' : 'codicon-chevron-right', open ? 'codicon-chevron-right' : 'codicon-chevron-down'); }
  });

  const later = () => { clearTimeout(timer); timer = setTimeout(run, 300); };
  for (const box of [input, include, exclude].filter(Boolean)) {
    box.addEventListener('input', later);
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });
  }
  replacement.addEventListener('input', () => { showing(); later(); });
  replacement.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.ctrlKey && e.altKey) { e.preventDefault(); replaceEverything(); }
    else if (e.key === 'Enter') run();
  });
  replaceAll.addEventListener('click', replaceEverything);
  undo.addEventListener('click', async () => {
    try {
      const { restored, skipped } = await api.undoReplace();
      summary.textContent = `Put back ${plural(restored.length, 'file')}${skipped.length ? `; ${plural(skipped.length, 'file')} changed since and were left as they are` : ''}`;
      onReplaced();
    } catch (err) {
      summary.textContent = err.message.replace(/^.*?Error: /, '');
    }
    undo.hidden = true;
    last = null;
    await run({ keepSummary: true });
  });
  for (const button of Object.values(toggles)) {
    button.addEventListener('click', () => {
      button.setAttribute('aria-pressed', button.getAttribute('aria-pressed') !== 'true');
      run();
    });
  }

  return {
    focus: (text, folder) => {
      // "Find in folder" limits the search to it.
      if (folder !== undefined) { include.value = folder ? `${folder}/**` : ''; run(); }
      if (text && text !== input.value) { input.value = text; run(); }
      input.select();
    },
    // A list of places from somewhere else, such as references; the next search replaces it.
    show: (label, result) => {
      latest++;
      clearTimeout(timer);
      last = null;
      list.classList.add('static');
      list.classList.remove('replacing');
      list.setAttribute('aria-busy', 'false');
      list.replaceChildren(...result.files.map(group));
      summary.textContent = `${label}: ${describe(result)}${result.outside ? `; ${plural(result.outside, 'place')} outside the folder not shown` : ''}`;
    },
    reset: () => {
      latest++;
      clearTimeout(timer);
      last = null;
      input.value = '';
      include.value = '';
      if (exclude) exclude.value = '';
      replacement.value = '';
      undo.hidden = true;
      summary.textContent = '';
      list.classList.remove('static', 'replacing');
      list.replaceChildren();
    },
  };
}
