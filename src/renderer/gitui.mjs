// Pieces shared by the git windows.
import { codicon, fileIcon } from './icons.mjs';

export const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
};
export const nameOf = (p) => p.slice(p.lastIndexOf('/') + 1);
export const dirOf = (p) => p.slice(0, Math.max(p.lastIndexOf('/'), 0));
export const clean = (err) => err.message.replace(/^Error invoking[^:]*: (Error: )?/, '').split('\n').filter(Boolean).slice(0, 2).join(' ');

export function ago(time) {
  const seconds = Math.max(0, (Date.now() - time) / 1000);
  for (const [size, unit] of [[31536000, 'year'], [2592000, 'month'], [604800, 'week'], [86400, 'day'], [3600, 'hour'], [60, 'minute']]) {
    const n = Math.floor(seconds / size);
    if (n) return `${n} ${unit}${n > 1 ? 's' : ''} ago`;
  }
  return 'just now';
}

// A button with an icon, words, or both.
export function button({ icon, text, title, primary, run, className = '' }) {
  const node = el('button', { type: 'button', className: `${text ? 'text' : ''}${primary ? ' primary' : ''} ${className}`.trim() }, icon && codicon(icon), text);
  if (title) node.title = title;
  node.addEventListener('click', (e) => { e.stopPropagation(); run(e); });
  return node;
}

// Makes a row work with Enter as well as a click.
export function clickable(node, run) {
  node.tabIndex = 0;
  node.addEventListener('click', run);
  node.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === node) run(e); });
  return node;
}

export function fileRow(file, run) {
  const row = el('li', { className: `row git-${file.status}`, title: file.path }, fileIcon(file.path),
    el('span', { className: 'name', textContent: nameOf(file.path) }), el('small', { textContent: dirOf(file.path) }),
    file.added !== undefined && changes(file.added, file.removed), el('span', { className: 'badge', textContent: file.status }));
  return clickable(row, run);
}
export const changes = (added, removed) => el('span', { className: 'delta' }, el('b', { className: 'plus', textContent: `+${added}` }), ' ', el('b', { className: 'minus', textContent: `−${removed}` }));

// Text with issue keys and web addresses as links. rules: "ABC- https://tracker/browse/ABC-<num>".
export function linkify(text, rules, open) {
  const links = rules.flatMap((rule) => {
    const [prefix, url] = rule.trim().split(/\s+/);
    return prefix && /^https?:\/\//.test(url ?? '') ? [{ prefix, url }] : [];
  });
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(['(https?:\\/\\/[^\\s<>"\']+[^\\s<>"\'.,;:)\\]])', ...links.map((l) => `(?<![\\w-])(${escape(l.prefix)}\\d+)\\b`)].join('|'), 'g');
  const out = document.createDocumentFragment();
  let at = 0;
  for (const m of text.matchAll(pattern)) {
    const rule = links.find((l, i) => m[i + 2] !== undefined);
    const url = rule ? rule.url.replaceAll('<num>', m[0].slice(rule.prefix.length)) : m[0];
    out.append(text.slice(at, m.index), clickable(el('a', { className: 'link', textContent: m[0], title: url }), (e) => { e.stopPropagation(); open(url); }));
    at = m.index + m[0].length;
  }
  out.append(text.slice(at));
  return out;
}

export const empty = (text) => el('p', { className: 'empty', textContent: text });

// Runs work and shows progress or the failure in its place.
export async function into(node, work) {
  const turn = node.turn = (node.turn ?? 0) + 1;
  node.setAttribute('aria-busy', 'true');
  try {
    const content = await work();
    if (node.turn === turn && content) node.replaceChildren(...[content].flat());
  } catch (err) {
    if (node.turn === turn) node.replaceChildren(empty(clean(err)));
  } finally {
    if (node.turn === turn) node.removeAttribute('aria-busy');
  }
}

// One hunk as lines. pick(index, line) makes the changed lines selectable.
export function hunkView(hunk, { selected, pick } = {}) {
  let oldLine = hunk.oldStart;
  let newLine = hunk.newStart;
  return el('div', { className: 'hunk-lines' }, ...hunk.lines.map((line, i) => {
    const row = el('div', { className: `hunk-line ${line.type === '+' ? 'added' : line.type === '-' ? 'removed' : ''}` },
      el('span', { className: 'no', textContent: line.type === '+' ? '' : oldLine }), el('span', { className: 'no', textContent: line.type === '-' ? '' : newLine }),
      el('span', { className: 'sign', textContent: line.type }), el('span', { className: 'code', textContent: line.text || ' ' }));
    if (line.type !== '+') oldLine++;
    if (line.type !== '-') newLine++;
    if (pick && line.type !== ' ') {
      const mark = () => { row.classList.toggle('picked', selected(i)); row.setAttribute('aria-checked', selected(i)); };
      row.setAttribute('role', 'checkbox');
      clickable(row, (e) => { pick(i, e.shiftKey); });
      row.update = mark;
      mark();
    }
    return row;
  }));
}
