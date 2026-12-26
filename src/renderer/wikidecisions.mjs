// The Decision log: every decision page of the wiki in one table, with its status, what it replaced or was replaced by, and the
// debate behind it. A status can be changed here, and a decision can be marked as replacing an earlier one.
import wikilib from '../shared/wikilib.js';
import { codicon } from './icons.mjs';

const { statusesFor, decisionMarkdown } = wikilib;

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
};
const STATES = ['proposed', 'accepted', 'rejected', 'superseded'];

/**
 * @param {HTMLElement} body
 * @param {{ api: any, wiki: any, openPath: (path: string) => void, popup: (event: any, items: any[]) => void, setStatus: (path: string, status: string) => Promise<void>,
 *   replaces: (path: string) => void, newDecision: () => void, report: (text: string) => void }} ctx
 */
export function decisionsTool(body, { api, wiki, openPath, popup, setStatus, replaces, newDecision, report }) {
  let filter = 'all';
  const bar = el('div', { className: 'wkd-bar', role: 'group' });
  bar.setAttribute('aria-label', 'Show decisions that are');
  const table = el('table', { className: 'wkd-table' });
  table.setAttribute('aria-label', 'Decisions');
  const note = el('p', { className: 'wkd-empty', hidden: true });
  const scroll = el('div', { className: 'wkd-scroll' }, table);
  const page = el('div', { className: 'wkd' }, bar, scroll, note);
  body.append(page);

  const link = (path, text) => {
    const b = el('button', { type: 'button', className: 'wkd-link', textContent: text });
    b.addEventListener('click', () => openPath(path));
    return b;
  };
  const titleOf = (rel) => wiki.index.pages.find((p) => p.rel === rel)?.title ?? rel;

  function draw() {
    const rows = wiki.decisions();
    const count = (s) => (s === 'all' ? rows.length : rows.filter((r) => r.status === s).length);
    const buttons = ['all', ...STATES].map((s) => {
      const b = el('button', { type: 'button', className: 'wkd-filter', textContent: `${s === 'all' ? 'All' : s[0].toUpperCase() + s.slice(1)} ${count(s)}` });
      b.setAttribute('aria-pressed', String(filter === s));
      b.addEventListener('click', () => { filter = s; draw(); });
      return b;
    });
    const make = el('button', { type: 'button', className: 'text primary' }, codicon('add'), 'New decision');
    make.addEventListener('click', newDecision);
    const copy = el('button', { type: 'button', className: 'text', title: 'Copy the log as a Markdown table' }, codicon('copy'), 'Copy as Markdown');
    copy.addEventListener('click', async () => { await api.copyText(decisionMarkdown(rows)); report('The decision log is copied as a Markdown table'); });
    bar.replaceChildren(...buttons, el('span', { className: 'spacer' }), make, copy);

    const shown = filter === 'all' ? rows : rows.filter((r) => r.status === filter);
    note.hidden = shown.length > 0;
    note.textContent = rows.length ? 'No decision has that status.' : `No decisions yet. Decisions are pages in ${wiki.folder}/Decisions, or any page with "type: decision". Agent Code Factory writes one when it resolves a motion.`;
    scroll.hidden = shown.length === 0;
    const head = el('thead', {}, el('tr', {}, ...['#', 'Decision', 'Status', 'Date', 'Related'].map((h) => el('th', { scope: 'col', textContent: h }))));
    const rowsOut = shown.map((r) => {
      const statusButton = el('button', { type: 'button', className: `wk-status s-${r.status}` }, r.status, codicon('chevron-down'));
      statusButton.setAttribute('aria-label', `Status of ${r.title}: ${r.status}. Change it`);
      statusButton.addEventListener('click', (e) => popup(e, [
        ...statusesFor('decision').filter((s) => s !== 'superseded' && s !== r.status).map((s) => [`Mark as ${s}`, () => setStatus(r.path, s)]),
        ['Replaces an earlier decision…', () => replaces(r.path)],
      ]));
      const related = el('td', {},
        r.supersedes ? el('div', {}, 'Replaces ', link(`${wiki.folder}/${r.supersedes}`, titleOf(r.supersedes))) : null,
        r.supersededBy ? el('div', {}, 'Replaced by ', link(`${wiki.folder}/${r.supersededBy}`, titleOf(r.supersededBy))) : null,
        r.session ? el('div', {}, 'Debate: ', link(`${wiki.folder}/${r.session}`, r.session.replace(/\/index\.md$|\.md$/g, '').split('/').pop())) : null);
      return el('tr', {}, el('td', { className: 'num', textContent: r.number === null ? '' : String(r.number).padStart(4, '0') }),
        el('td', {}, link(r.path, r.title), r.labels.length ? el('span', { className: 'wkd-labels', textContent: r.labels.join(', ') }) : null),
        el('td', {}, statusButton), el('td', { className: 'date', textContent: r.date }), related);
    });
    table.replaceChildren(head, el('tbody', {}, ...rowsOut));
  }

  const stop = wiki.onChange(draw);
  wiki.refresh();
  draw();
  return { dispose: stop, show: () => {} };
}
