// Windows that shape commits: interactive rebase, the commit composer, and staging single lines.
import { codicon, fileIcon } from './icons.mjs';
import { button, clean, el, empty, hunkView, into } from './gitui.mjs';

const ACTIONS = { pick: 'Keep', reword: 'Reword', squash: 'Squash into previous', fixup: 'Squash, drop message', drop: 'Drop' };

export function rebaseTool(body, ctx, { base }) {
  let plan = null;
  let steps = [];
  const list = el('ol', { className: 'steps' });
  const note = el('p', { className: 'note', hidden: true });
  const start = button({ text: 'Start rebase', primary: true, run });
  body.append(el('p', { className: 'intro', textContent: 'Oldest first. Drag to reorder, or use Alt+Up and Alt+Down on a commit.' }), note, list,
    el('div', { className: 'tool-foot' }, button({ text: 'Reset', run: () => load() }), el('span', { className: 'spacer' }), start));

  const load = () => into(list, async () => {
    start.disabled = true;
    plan = await ctx.git('rebasePlan', base);
    steps = plan.commits.map((c) => ({ ...c, action: 'pick', text: c.message }));
    const pushed = steps.filter((s) => s.pushed).length;
    note.hidden = !pushed;
    note.textContent = pushed ? `${pushed} of these commits ${pushed === 1 ? 'is' : 'are'} already pushed. Rewriting them means a force push, and anyone using the branch has to re-sync.` : '';
    if (!steps.length) return empty('There are no commits after that one.');
    return rows();
  });

  function check() {
    const first = steps.find((s) => s.action !== 'drop');
    const problem = !first ? 'At least one commit must stay' : /squash|fixup/.test(first.action) ? 'The first commit has nothing before it to be squashed into'
      : steps.some((s) => s.action === 'reword' && !s.text.trim()) ? 'A message is empty' : '';
    start.disabled = !!problem || !steps.length;
    start.title = problem;
  }

  function rows() {
    check();
    return steps.map((step, i) => {
      const select = el('select', { title: 'What to do with this commit' }, ...Object.entries(ACTIONS).map(([value, text]) => el('option', { value, textContent: text })));
      select.value = step.action;
      select.setAttribute('aria-label', `Action for ${step.subject}`);
      select.addEventListener('change', () => { step.action = select.value; redraw(i); });
      const row = el('li', { className: `step ${step.action}`, tabIndex: 0, draggable: true, title: step.hash.slice(0, 7) }, codicon('gripper'), select,
        el('span', { className: 'name', textContent: step.subject }), el('small', { textContent: `${step.author} ${step.hash.slice(0, 7)}` }));
      row.dataset.hash = step.hash;
      row.addEventListener('keydown', (e) => {
        if (!e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
        e.preventDefault();
        move(i, i + (e.key === 'ArrowUp' ? -1 : 1));
      });
      row.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', String(i)); e.dataTransfer.effectAllowed = 'move'; });
      row.addEventListener('dragover', (e) => { e.preventDefault(); row.classList.add('over'); });
      row.addEventListener('dragleave', () => row.classList.remove('over'));
      row.addEventListener('drop', (e) => { e.preventDefault(); move(Number(e.dataTransfer.getData('text/plain')), i); });
      if (step.action !== 'reword' && step.action !== 'squash') return row;
      const text = el('textarea', { value: step.text, rows: Math.min(8, step.text.split('\n').length + 1) });
      text.setAttribute('aria-label', `Message for ${step.subject}`);
      text.addEventListener('input', () => { step.text = text.value; check(); });
      row.draggable = false; // so text can be selected
      row.append(text);
      return row;
    });
  }
  function redraw(focus) {
    list.replaceChildren(...rows());
    list.children[focus]?.focus();
  }
  function move(from, to) {
    if (!(from >= 0) || to < 0 || to >= steps.length || from === to) return;
    steps.splice(to, 0, ...steps.splice(from, 1));
    redraw(to);
  }

  async function run() {
    const dropped = steps.filter((s) => s.action === 'drop').length;
    const pushed = steps.some((s) => s.pushed);
    const about = [`Rewrite ${steps.length} commits?`, dropped && `${dropped} will be dropped.`, pushed && 'Some are already pushed.', 'You can undo this afterwards.'].filter(Boolean).join(' ');
    if (!(await ctx.confirm(about, { ok: 'Rebase', danger: !!dropped || pushed }))) return;
    const ok = await ctx.act('Rebase', () => ctx.git('rebaseRun', plan.base, steps.map((s) => ({ hash: s.hash, action: s.action, message: s.text }))));
    if (ok || ctx.state()?.operation === 'rebase') ctx.close();
    if (!ok && ctx.state()?.operation === 'rebase') ctx.report('The rebase stopped on a conflict. Resolve it, stage the files, then press Continue in source control');
  }
  load();
  return {};
}

// Choose single lines of one file to stage, or to take back out.
export function linesTool(body, ctx, { path, staged }) {
  let data = null;
  let picked = new Set();
  let anchor = null;
  const list = el('div', { className: 'hunks' });
  const go = button({ text: staged ? 'Unstage selected' : 'Stage selected', primary: true, run: () => send([...picked].map((k) => k.split(':').map(Number))) });
  const count = el('small');
  body.append(el('p', { className: 'intro', textContent: 'Click the changed lines you want; Shift+click selects a range.' }), list, el('div', { className: 'tool-foot' }, count, el('span', { className: 'spacer' }), go));

  const changed = (h) => data.hunks[h].lines.flatMap((l, i) => (l.type === ' ' ? [] : [[h, i]]));
  function mark() {
    for (const row of list.querySelectorAll('.hunk-line')) row.update?.();
    go.disabled = !picked.size;
    count.textContent = picked.size ? `${picked.size} line${picked.size > 1 ? 's' : ''} selected` : '';
  }
  const load = () => into(list, async () => {
    data = await ctx.git('hunks', path, staged);
    picked = new Set();
    anchor = null;
    queueMicrotask(mark);
    if (!data.hunks.length) return empty(staged ? 'Nothing is staged here.' : 'No unstaged text changes here.');
    return data.hunks.map((hunk, h) => el('section', { className: 'hunk' },
      el('header', {}, el('small', { textContent: `Line ${hunk.newStart}${hunk.context ? `  ${hunk.context}` : ''}` }), el('span', { className: 'spacer' }), button({ text: staged ? 'Unstage hunk' : 'Stage hunk', run: () => send(changed(h)) })),
      hunkView(hunk, {
        selected: (i) => picked.has(`${h}:${i}`),
        pick: (i, range) => {
          const on = !picked.has(`${h}:${i}`);
          const [from, to] = range && anchor?.[0] === h ? [Math.min(anchor[1], i), Math.max(anchor[1], i)] : [i, i];
          for (const [, l] of changed(h)) if (l >= from && l <= to) picked[on || range ? 'add' : 'delete'](`${h}:${l}`);
          anchor = [h, i];
          mark();
        },
      })));
  });
  async function send(lines) {
    if (lines.length) await ctx.act(staged ? 'Unstage lines' : 'Stage lines', () => ctx.git('stageLines', path, lines, data.mark, staged));
    load();
  }
  load();
  return { refresh: load };
}

// Turns everything uncommitted into several commits.
export function composeTool(body, ctx) {
  let work = null;
  let commits = [{ message: '' }];
  let place = new Map(); // "path\0hunk" -> commit number, missing: leave uncommitted
  let stale = false;
  const left = el('div', { className: 'compose-commits' });
  const right = el('div', { className: 'hunks' });
  const go = button({ text: 'Create commits', primary: true, run });
  const split = button({ icon: 'sparkle', text: 'Suggest a split', run: suggest });
  const count = el('small');
  const note = el('p', { className: 'note', hidden: true }, 'Files changed since this was opened. ', button({ text: 'Reload', run: () => load() }));
  body.append(note, el('div', { className: 'compose' }, left, right), el('div', { className: 'tool-foot' }, split, count, el('span', { className: 'spacer' }), go));

  const all = () => work?.files.flatMap((f) => f.hunks.map((_h, hunk) => ({ path: f.path, hunk, key: `${f.path}\0${hunk}` }))) ?? [];
  function check() {
    const used = commits.map((_c, i) => [...place.values()].filter((v) => v === i).length);
    const rest = all().length - place.size;
    count.textContent = rest ? `${rest} change${rest > 1 ? 's' : ''} will stay uncommitted` : 'Everything is assigned';
    go.disabled = !place.size || commits.some((c, i) => used[i] && !c.message.trim());
    split.hidden = !ctx.aiShown();
    [...left.querySelectorAll('.compose-commit small')].forEach((n, i) => { n.textContent = `${used[i]} change${used[i] === 1 ? '' : 's'}`; });
  }

  function drawCommits() {
    left.replaceChildren(...commits.map((c, i) => {
      const text = el('textarea', { value: c.message, rows: 3, placeholder: `Message for commit ${i + 1}` });
      text.setAttribute('aria-label', `Message for commit ${i + 1}`);
      text.addEventListener('input', () => { c.message = text.value; check(); });
      return el('div', { className: 'compose-commit' }, el('header', {}, el('strong', { textContent: `Commit ${i + 1}` }), el('small'), el('span', { className: 'spacer' }),
        button({ text: 'Add the rest', run: () => { for (const p of all()) if (!place.has(p.key)) place.set(p.key, i); drawFiles(); check(); } }),
        commits.length > 1 && button({ icon: 'close', title: 'Remove this commit', run: () => {
          commits.splice(i, 1);
          place = new Map([...place].filter(([, v]) => v !== i).map(([k, v]) => [k, v > i ? v - 1 : v]));
          drawAll();
        } })), text);
    }), button({ icon: 'add', text: 'Add a commit', run: () => { commits.push({ message: '' }); drawAll(); } }));
  }

  const chooser = (value, title, set) => {
    const select = el('select', { title }, el('option', { value: '', textContent: 'Leave' }), ...commits.map((_c, i) => el('option', { value: i, textContent: `Commit ${i + 1}` })));
    select.setAttribute('aria-label', title);
    if (value === 'mixed') select.prepend(el('option', { value: 'mixed', textContent: 'Mixed', disabled: true }));
    select.value = value ?? '';
    select.addEventListener('change', () => set(select.value === '' ? null : Number(select.value)));
    return select;
  };
  const put = (key, to) => (to === null ? place.delete(key) : place.set(key, to));

  function drawFiles() {
    right.replaceChildren(...(work.files.length ? work.files.map((f) => {
      const keys = f.hunks.map((_h, i) => `${f.path}\0${i}`);
      const values = new Set(keys.map((k) => place.get(k) ?? null));
      return el('section', { className: 'hunk' },
        el('header', {}, fileIcon(f.path), el('strong', { textContent: f.path }), el('span', { className: `badge git-${f.status}`, textContent: f.status }), el('span', { className: 'spacer' }),
          chooser(values.size > 1 ? 'mixed' : [...values][0], `Commit for ${f.path}`, (to) => { for (const k of keys) put(k, to); drawFiles(); check(); })),
        ...f.hunks.map((h, i) => el('div', { className: 'compose-hunk' },
          f.hunks.length > 1 && el('div', { className: 'hunk-pick' }, el('small', { textContent: `Line ${h.newStart}  ${h.context}` }), el('span', { className: 'spacer' }),
            chooser(place.get(keys[i]), `Commit for ${f.path} line ${h.newStart}`, (to) => { put(keys[i], to); drawFiles(); check(); })),
          h.lines.length ? hunkView(h) : el('small', { className: 'empty', textContent: f.status === 'D' ? 'Deleted file' : 'Binary file, or only its mode changed' }))));
    }) : [empty('Nothing to commit.')]));
  }
  const drawAll = () => { drawCommits(); if (work) drawFiles(); check(); };

  const load = () => into(right, async () => {
    const next = await ctx.git('composeRead');
    work = next;
    stale = false;
    note.hidden = true;
    const keys = new Set(all().map((p) => p.key));
    for (const k of [...place.keys()]) if (!keys.has(k)) place.delete(k);
    queueMicrotask(drawAll);
    return null;
  });

  async function suggest() {
    const groups = await ctx.ai('split');
    if (!groups) return;
    commits = groups.map((g) => ({ message: g.message }));
    place = new Map(groups.flatMap((g, i) => g.parts.map((p) => [`${p.path}\0${p.hunk}`, i])));
    await load();
  }
  async function run() {
    const ready = commits.map((c, i) => ({ message: c.message, parts: all().filter((p) => place.get(p.key) === i).map(({ path, hunk }) => ({ path, hunk })) })).filter((c) => c.parts.length);
    if (!(await ctx.confirm(`Create ${ready.length} commit${ready.length > 1 ? 's' : ''}?`, { ok: 'Commit' }))) return;
    const ok = await ctx.act('Compose commits', () => ctx.git('composeCommit', work.head, Object.fromEntries(work.files.map((f) => [f.path, f.mark])), ready));
    if (ok) { commits = [{ message: '' }]; place = new Map(); }
    load().catch((err) => ctx.report(clean(err)));
  }
  drawCommits();
  load();
  return {
    // Keep what is being arranged; only say that the files moved on.
    refresh: () => { if (place.size || commits.some((c) => c.message)) { stale = true; note.hidden = !stale; } else load(); },
  };
}
