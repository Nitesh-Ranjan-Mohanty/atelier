// The Timeline: what happened to the file in front, newest first. Saves made in the app (local history) and
// commits that touched it (from git) are one list; click one to see how it differs from the file now, and bring an
// earlier save back with the arrow.
import { codicon } from './icons.mjs';

const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);

/** "just now", "5 minutes ago", "3 days ago", or the date for something older. */
export function ago(time, now = Date.now()) {
  const s = Math.max(0, Math.round((now - time) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  if (d < 31) return `${d} day${d === 1 ? '' : 's'} ago`;
  return new Date(time).toISOString().slice(0, 10);
}

/**
 * The entries to show, local saves and commits together, newest first. A save that happened at the same moment as
 * a commit's time is still its own entry.
 * @param {{ id: string, time: number }[]} local
 * @param {{ hash: string, subject: string, author: string, time: number }[]} commits
 */
export function merge(local, commits) {
  return [
    ...local.map((e) => ({ kind: 'local', id: e.id, time: e.time, label: 'Saved', detail: '', size: e.size })),
    ...commits.map((c) => ({ kind: 'commit', id: c.hash, time: c.time, label: c.subject, detail: c.author, hash: c.hash })),
  ].sort((a, b) => b.time - a.time);
}

/**
 * @param {{ list: HTMLElement, title: HTMLElement, load: () => Promise<{ path: string, entries: ReturnType<typeof merge> } | null>,
 *   onCommit: (path: string, hash: string) => void, onLocal: (path: string, entry: any) => void, onRestore: (path: string, entry: any) => void }} deps
 */
export function createTimeline({ list, title, load, onCommit, onLocal, onRestore }) {
  let turn = 0;
  async function refresh() {
    const mine = ++turn;
    const found = await load().catch(() => null);
    if (mine !== turn) return;
    if (!found) {
      title.textContent = '';
      list.replaceChildren(el('li', { className: 'empty', textContent: 'Open a file to see its timeline' }));
      return;
    }
    title.textContent = found.path.slice(found.path.lastIndexOf('/') + 1);
    if (!found.entries.length) {
      list.replaceChildren(el('li', { className: 'empty', textContent: 'Nothing has happened to this file yet. Each save is kept here.' }));
      return;
    }
    list.replaceChildren(...found.entries.map((entry) => {
      const li = el('li', { tabIndex: 0, title: entry.kind === 'commit' ? entry.hash.slice(0, 7) : new Date(entry.time).toLocaleString() });
      li.setAttribute('role', 'listitem');
      li.append(codicon(entry.kind === 'commit' ? 'git-commit' : 'history'), el('span', { className: 'what', textContent: entry.label }), el('small', { textContent: `${entry.detail ? `${entry.detail}, ` : ''}${ago(entry.time)}` }));
      const open = () => (entry.kind === 'commit' ? onCommit(found.path, entry.hash) : onLocal(found.path, entry));
      li.addEventListener('click', open);
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
      if (entry.kind === 'local') {
        const restore = el('button', { type: 'button', title: 'Restore this version' });
        restore.append(codicon('discard'));
        restore.setAttribute('aria-label', `Restore the version saved ${ago(entry.time)}`);
        restore.addEventListener('click', (e) => { e.stopPropagation(); onRestore(found.path, entry); });
        li.append(restore);
      }
      return li;
    }));
  }
  return { refresh };
}
