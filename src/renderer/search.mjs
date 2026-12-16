// The search view in the sidebar.
import { codicon, fileIcon } from './icons.mjs';

const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);

export function createSearch({ input, include, toggles, summary, list, api, onPick }) {
  let timer;
  let latest = 0;

  function row(path, match) {
    const li = el('li', { className: 'match', title: `${path}:${match.line}` });
    const text = el('span', { className: 'text' });
    const before = match.preview.slice(0, match.at).replace(/^\s+/, '');
    text.append(before, el('mark', { textContent: match.preview.slice(match.at, match.at + match.length) }),
      match.preview.slice(match.at + match.length));
    li.append(text, el('small', { textContent: match.line }));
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
      el('small', { textContent: path.slice(0, Math.max(slash, 0)) }), el('span', { className: 'count', textContent: matches.length }));
    const children = el('ul');
    children.append(...matches.map((m) => row(path, m)));
    head.addEventListener('click', () => {
      children.hidden = !children.hidden;
      chevron.className = `codicon codicon-chevron-${children.hidden ? 'right' : 'down'}`;
    });
    li.append(head, children);
    return li;
  }

  async function run() {
    clearTimeout(timer);
    const mine = ++latest;
    const query = input.value;
    const options = { include: include.value };
    for (const [name, button] of Object.entries(toggles)) options[name] = button.getAttribute('aria-pressed') === 'true';
    if (!query) list.replaceChildren();
    summary.textContent = query ? 'Searching…' : '';
    let result;
    try {
      result = await api.search(query, options);
    } catch (err) {
      result = { error: err.message };
    }
    if (mine !== latest || result.cancelled) return;
    if (result.error) {
      list.replaceChildren();
      summary.textContent = result.error.replace(/^.*?Error: /, '');
      return;
    }
    list.replaceChildren(...result.files.map(group));
    if (!query) return;
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : word.endsWith('ch') ? 'es' : 's'}`;
    summary.textContent = !result.count ? 'No results'
      : `${plural(result.count, 'match')} in ${plural(result.files.length, 'file')}${result.truncated ? ' (first ones only; narrow the search)' : ''}`;
  }

  const later = () => { clearTimeout(timer); timer = setTimeout(run, 300); };
  for (const box of [input, include]) {
    box.addEventListener('input', later);
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });
  }
  for (const button of Object.values(toggles)) {
    button.addEventListener('click', () => {
      button.setAttribute('aria-pressed', button.getAttribute('aria-pressed') !== 'true');
      run();
    });
  }

  return {
    focus: (text) => {
      if (text && text !== input.value) { input.value = text; run(); }
      input.select();
    },
    reset: () => {
      latest++;
      clearTimeout(timer);
      input.value = '';
      include.value = '';
      summary.textContent = '';
      list.replaceChildren();
    },
  };
}
