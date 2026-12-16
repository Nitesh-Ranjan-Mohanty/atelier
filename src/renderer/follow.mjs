// Follow mode: watch for files changed since it was switched on (by an agent, a formatter, you),
// open them, highlight what changed and let each change be kept or undone.

import { confirmBox } from './ask.mjs';

const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);
const AUTO_OPEN = 20;
const lf = (text) => text.replaceAll('\r\n', '\n');

export function createFollow({ api, cards, openFile, jump, save, reload, discardFile, bar, button, report }) {
  const $ = (id) => bar.querySelector(`#${id}`);
  let base = null; // snapshot taken when following started
  let kept = new Map(); // path -> content accepted since then
  let before = new Map(); // path -> content in the snapshot, null if it was not there
  let pending = new Map(); // path -> 'A', 'M' or 'D'
  let seen = new Set();
  let timer;
  let running = false;
  let queued = false;

  async function original(path) {
    if (kept.has(path)) return kept.get(path);
    if (!before.has(path)) before.set(path, await api.git('followBefore', base, path));
    return before.get(path);
  }

  function clearReview(card) {
    if (card.reviewing === undefined) return;
    card.reviewing = undefined;
    card.setReview(null);
    card.el.querySelector('.review-bar')?.remove();
  }

  function fileBar(card, path) {
    if (card.el.querySelector('.review-bar')) return;
    const row = el('div', { className: 'review-bar' });
    const keep = el('button', { textContent: 'Keep file' });
    const undo = el('button', { textContent: 'Undo file' });
    keep.addEventListener('click', () => keepFile(path).then(check));
    undo.addEventListener('click', () => undoFile(path).then(check));
    row.append(el('span', { textContent: 'Changed since you started following' }), keep, undo);
    card.body.before(row);
  }

  function review(card, text) {
    fileBar(card, card.id);
    if (card.reviewing === text) return;
    card.reviewing = text;
    card.setReview(text, {
      onKeep: (next) => { card.reviewing = next; kept.set(card.id, next); check(); },
      onUndo: () => setTimeout(() => save(card).then(check)),
    });
  }

  async function keepFile(path) {
    const card = cards.get(path);
    const change = pending.get(path);
    if (card?.editor) kept.set(path, card.editor.state.doc.toString());
    else if (change === 'D') kept.set(path, null);
    else kept.set(path, lf((await api.read(path)).text));
    if (card) clearReview(card);
  }

  async function undoFile(path) {
    const text = await original(path);
    const card = cards.get(path);
    if (card?.dirty) { report(`${path} has unsaved edits of yours; save or close it first`); return; }
    if (text === null) {
      // It did not exist: to the trash, where it can be recovered.
      await discardFile(path);
      return;
    }
    if (!kept.has(path)) await api.git('followRestore', base, path);
    else {
      if (pending.get(path) === 'D') await api.create(path, false);
      await api.write(path, text, null);
    }
    await reload();
  }

  function draw() {
    const n = pending.size;
    $('follow-summary').textContent = n ? `${n} file${n > 1 ? 's' : ''} to review` : 'Following: no changes yet';
    $('follow-keep').disabled = $('follow-undo').disabled = !n;
    $('follow-files').replaceChildren(...[...pending].map(([path, change]) => {
      const li = el('li', { textContent: `${path.slice(path.lastIndexOf('/') + 1)}${change === 'D' ? ' (deleted)' : change === 'A' ? ' (new)' : ''}`, title: path, tabIndex: 0 });
      li.dataset.path = path;
      const go = async () => {
        if (change === 'D') {
          if (await confirmBox(`${path} was deleted. Restore it?`, { ok: 'Restore' })) { await undoFile(path); check(); }
          return;
        }
        await openFile(path);
        if (cards.has(path)) jump(cards.get(path));
      };
      li.addEventListener('click', go);
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
      return li;
    }));
  }

  async function scan() {
    const mine = base;
    const changes = await api.git('followChanges', base);
    await reload();
    const next = new Map();
    let newest = null;
    for (const { path, status } of changes) {
      const was = await original(path);
      if (base !== mine) return;
      if (status === 'D') {
        if (was !== null) next.set(path, 'D');
        continue;
      }
      let card = cards.get(path);
      if (!card && !seen.has(path) && seen.size < AUTO_OPEN) {
        seen.add(path);
        await openFile(path);
        card = cards.get(path);
        if (card) newest = card;
      }
      let now;
      try {
        now = card?.editor ? card.editor.state.doc.toString() : lf((await api.read(path)).text);
      } catch {
        now = null; // binary or too large to compare here
      }
      if (now !== null && was !== null && lf(was) === now) {
        if (card) clearReview(card);
        continue;
      }
      next.set(path, was === null ? 'A' : 'M');
      if (card?.editor && !card.dirty) review(card, lf(was ?? ''));
    }
    // Files that went back to how they were.
    for (const card of cards.values()) if (card.editor && !next.has(card.id)) clearReview(card);
    pending = next;
    draw();
    if (newest) jump(newest);
  }

  // One scan at a time; a request during a scan runs another after it.
  async function check() {
    if (!base) return;
    if (running) { queued = true; return; }
    running = true;
    try {
      do {
        queued = false;
        await scan();
      } while (queued && base);
    } catch (err) {
      report(`Follow mode: ${err.message.split('\n')[0]}`);
    } finally {
      running = false;
    }
  }

  async function start() {
    try {
      base = await api.git('snapshotTree');
    } catch {
      report('Follow mode needs a trusted folder with a git repository');
      return;
    }
    kept = new Map(); before = new Map(); pending = new Map(); seen = new Set();
    bar.hidden = false;
    button.setAttribute('aria-pressed', 'true');
    draw();
    timer = setInterval(check, 1500);
    report('Following changes from now on');
  }

  function stop() {
    if (!base) return;
    base = null;
    clearInterval(timer);
    for (const card of cards.values()) if (card.editor) clearReview(card);
    bar.hidden = true;
    button.setAttribute('aria-pressed', 'false');
  }

  $('follow-keep').addEventListener('click', async () => {
    for (const path of [...pending.keys()]) await keepFile(path).catch((err) => report(err.message));
    check();
  });
  $('follow-undo').addEventListener('click', async () => {
    if (!(await confirmBox(`Undo every change to ${pending.size} file(s) since you started following? New files go to the trash.`, { ok: 'Undo all', danger: true }))) return;
    for (const path of [...pending.keys()]) await undoFile(path).catch((err) => report(`${path}: ${err.message}`));
    check();
  });
  $('follow-stop').addEventListener('click', stop);

  return {
    start,
    stop,
    toggle: () => (base ? stop() : start()),
    // Your own saves are not something to review, unless the file already has pending changes.
    saved: (path, text) => { if (base && !pending.has(path)) kept.set(path, text); },
  };
}
