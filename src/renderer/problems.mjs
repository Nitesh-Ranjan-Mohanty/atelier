// The Problems view: every error, warning and note the language servers and tasks have reported, for
// open files and the rest of the project, grouped by file. Clicking one goes to the line.
import { codicon, fileIcon } from './icons.mjs';

const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);
const SEVERITY = { 1: 'error', 2: 'warning', 3: 'info', 4: 'info' };
const LABEL = { error: 'Errors', warning: 'Warnings', info: 'Notes' };
const ICON = { error: 'error', warning: 'warning', info: 'info' };

/** Counts by kind, for a badge or the status line. */
export function count(all) {
  const out = { error: 0, warning: 0, info: 0 };
  for (const list of all.values()) for (const d of list) out[SEVERITY[d.severity] ?? 'error']++;
  return out;
}

export function createProblems({ list, summary, filters, badge, onStatus, onPick, onFiles }) {
  // path -> diagnostics, kept apart by who reported them so a task finishing does not erase a server's.
  const groups = new Map(); // group -> Map(path -> diagnostics)
  const shown = { error: true, warning: true, info: true };
  const open = new Set(); // files folded away
  let selected = -1;
  let rows = [];

  const merged = () => {
    const all = new Map();
    for (const files of groups.values()) for (const [path, diags] of files) all.set(path, [...(all.get(path) ?? []), ...diags]);
    return all;
  };

  function draw() {
    const all = merged();
    const totals = count(all);
    const sum = totals.error + totals.warning + totals.info;
    summary.textContent = sum ? `${totals.error} error${totals.error === 1 ? '' : 's'}, ${totals.warning} warning${totals.warning === 1 ? '' : 's'}${totals.info ? `, ${totals.info} note${totals.info === 1 ? '' : 's'}` : ''}` : 'No problems found in the files the language servers have read.';
    badge.hidden = !sum;
    badge.textContent = sum > 99 ? '99+' : String(sum);
    badge.title = `${totals.error} errors, ${totals.warning} warnings`;
    // Enough contrast for the number in both: white on a deep red, dark on amber.
    badge.style.background = totals.error ? '#c72e2e' : '#cca700';
    badge.style.color = totals.error ? '#fff' : '#1f1f1f';
    onStatus(totals);
    // The explorer marks files and folders that have errors or warnings.
    onFiles?.(Object.fromEntries([...all].map(([path, diags]) => [path, { errors: diags.filter((d) => (SEVERITY[d.severity] ?? 'error') === 'error').length, warnings: diags.filter((d) => SEVERITY[d.severity] === 'warning').length }])));

    const files = [...all].map(([path, diags]) => [path, diags.filter((d) => shown[SEVERITY[d.severity] ?? 'error'])]).filter(([, d]) => d.length)
      .sort(([a, x], [b, y]) => (y.some((d) => d.severity === 1) - x.some((d) => d.severity === 1)) || (a < b ? -1 : 1));
    rows = [];
    const nodes = [];
    for (const [path, diags] of files) {
      const head = el('li', { className: 'file' });
      const folded = open.has(path);
      head.append(codicon(folded ? 'chevron-right' : 'chevron-down'), fileIcon(path), el('span', { className: 'name', textContent: path.slice(path.lastIndexOf('/') + 1) }),
        el('small', { textContent: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '' }), el('small', { textContent: String(diags.length), style: 'margin-left:auto' }));
      head.addEventListener('click', () => { folded ? open.delete(path) : open.add(path); draw(); });
      nodes.push(head);
      if (folded) continue;
      for (const d of [...diags].sort((a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character)) {
        const row = el('li', { className: rows.length === selected ? 'selected' : '' });
        row.title = d.message;
        const kind = SEVERITY[d.severity] ?? 'error';
        row.append(codicon(ICON[kind]), el('span', { className: 'name', textContent: d.message.split('\n')[0] }),
          el('small', { textContent: `${d.source ? `${d.source} ` : ''}[${d.range.start.line + 1}, ${d.range.start.character + 1}]` }));
        const at = rows.length;
        row.addEventListener('click', () => { selected = at; go(d, path); draw(); });
        row.style.paddingLeft = '34px';
        rows.push({ d, path });
        nodes.push(row);
      }
    }
    list.replaceChildren(...nodes);
    for (const [kind, button] of Object.entries(filters)) {
      button.setAttribute('aria-pressed', shown[kind]);
      button.textContent = `${LABEL[kind]} ${totals[kind]}`;
    }
  }

  const go = (d, path) => onPick(path, { line: d.range.start.line + 1, col: d.range.start.character, length: Math.max(0, d.range.end.line === d.range.start.line ? d.range.end.character - d.range.start.character : 0) });
  for (const [kind, button] of Object.entries(filters)) button.addEventListener('click', () => { shown[kind] = !shown[kind]; draw(); });
  list.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Enter') return;
    e.preventDefault();
    if (e.key === 'Enter') { if (rows[selected]) go(rows[selected].d, rows[selected].path); return; }
    selected = Math.max(0, Math.min(rows.length - 1, selected + (e.key === 'ArrowDown' ? 1 : -1)));
    draw();
    list.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  });

  return {
    /** What a language server (or a task, under its own group) says about one file; an empty list clears it. */
    set(path, diagnostics, group = 'language') {
      if (!groups.has(group)) groups.set(group, new Map());
      if (diagnostics.length) groups.get(group).set(path, diagnostics);
      else groups.get(group).delete(path);
      draw();
    },
    clearGroup(group) { groups.delete(group); draw(); },
    reset() { groups.clear(); open.clear(); selected = -1; draw(); },
    counts: () => count(merged()),
    draw,
  };
}
