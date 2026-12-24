// Source control: changes, commit graph, file history, branches, stashes and tags.
import { EditorView, lineNumbers } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { createCompare } from './compare.mjs';
import { editorTheme } from './theme.mjs';
import { codicon, fileIcon } from './icons.mjs';
import { langOf } from './editor.mjs';
import { lanes } from './gitgraph.mjs';
import { ask, popup, confirmBox } from './ask.mjs';
import { ago, clean, dirOf, nameOf } from './gitui.mjs';
import { drawLanes, refBadges } from './graphview.mjs';

const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);

// Both sides, or inline, with next and previous change: see compare.mjs.
export function createDiff(path, { before, after }, parent) {
  return createCompare(parent, { path, before, after });
}

export function createScm({ view, menu, api, onDiff, onOpen, onChanged, onMoved, onTool, onFolder, onAi, currentFile, report, extras = () => ({}) }) {
  const $ = (selector) => view.querySelector(selector);
  const message = $('#commit-message');
  const commitButton = $('#commit');
  const amend = $('#amend');
  const git = (op, ...args) => api.git(op, ...args);
  let state = null;
  let drawn = '';
  let signature = '';
  let reported = '';
  let history = { commits: [], branches: [], stashes: [], tags: [] };
  let limit = 100;
  let fileShown = '';
  let busy = false;
  const open = new Set(); // expanded commits

  // Run one operation at a time, say how it went, then show the new state.
  async function act(label, work) {
    if (busy) return report('Git is still working');
    busy = true;
    view.classList.add('working');
    report(`${label}…`);
    try {
      await work();
      report(`${label}: done`);
      return true;
    } catch (err) {
      report(`${label} failed: ${clean(err)}`);
      return false;
    } finally {
      busy = false;
      view.classList.remove('working');
      await refresh();
      onChanged();
    }
  }

  // ---- sections ----
  const sections = {};
  for (const section of view.querySelectorAll('.scm-section')) {
    const name = section.dataset.name;
    const head = section.querySelector('.scm-head');
    const toggle = head.querySelector('.section-title');
    const set = (folded) => {
      section.classList.toggle('folded', folded);
      toggle.setAttribute('aria-expanded', !folded);
      toggle.querySelector('.codicon').className = `codicon codicon-chevron-${folded ? 'right' : 'down'}`;
    };
    const saved = localStorage.getItem(`scm-${name}`);
    set(saved ? saved === 'folded' : section.classList.contains('folded'));
    toggle.addEventListener('click', () => {
      set(!section.classList.contains('folded'));
      localStorage.setItem(`scm-${name}`, section.classList.contains('folded') ? 'folded' : 'open');
    });
    sections[name] = { section, list: section.querySelector('ul'), count: head.querySelector('.count') };
  }
  function fill(name, rows) {
    sections[name].list.replaceChildren(...rows);
    sections[name].count.textContent = rows.length || '';
  }

  const action = (icon, title, run) => {
    const button = el('button', { title });
    button.append(codicon(icon));
    button.addEventListener('click', (e) => { e.stopPropagation(); run(e); });
    return button;
  };
  function item({ icon, name, detail, actions = [], badge, title, onClick, menuItems }) {
    const li = el('li', { className: 'row', title, tabIndex: 0 });
    li.append(icon, el('span', { className: 'name', textContent: name }), el('small', { textContent: detail ?? '' }), ...actions);
    if (badge) li.append(el('span', { className: 'badge', textContent: badge }));
    if (onClick) {
      li.addEventListener('click', onClick);
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === li) onClick(); });
    }
    if (menuItems) li.addEventListener('contextmenu', (e) => popup(menu, e, menuItems()));
    return li;
  }

  // ---- changes ----
  async function discard(change) {
    const untracked = change.index === '?';
    const warning = untracked ? `Move the new file "${change.path}" to the trash?` : `Discard your changes to "${change.path}"? A copy is kept under Recovery.`;
    if (await confirmBox(warning, { ok: untracked ? 'Move to trash' : 'Discard', danger: true })) act('Discard', () => api.discard(change.path, untracked));
  }

  function changeRow(change, group) {
    const staged = group === 'staged';
    const letter = change.conflict ? 'C' : change.index === '?' ? 'U' : staged ? change.index : change.work;
    const show = () => (change.conflict ? onOpen(change.path) : onDiff({ path: change.path, from: change.from, kind: staged ? 'staged' : 'unstaged' }));
    const li = item({
      icon: fileIcon(change.path), name: nameOf(change.path), detail: dirOf(change.path), badge: letter, title: change.path, onClick: show,
      actions: [
        change.conflict && action('git-merge', 'Resolve in the merge editor', () => onTool('merge', { path: change.path })),
        action('go-to-file', 'Open file', () => onOpen(change.path)),
        !change.conflict && change.index !== '?' && action('list-selection', staged ? 'Unstage single lines' : 'Stage single lines', () => onTool('lines', { path: change.path, staged })),
        group === 'changes' && action('discard', 'Discard changes', () => discard(change)),
        staged ? action('remove', 'Unstage', () => act('Unstage', () => git('unstage', change.path)))
          : action('add', 'Stage', () => act('Stage', () => git('stage', change.path))),
      ].filter(Boolean),
      menuItems: () => [change.conflict && ['Resolve in the merge editor', () => onTool('merge', { path: change.path })], ['Open changes', show], ['Open file', () => onOpen(change.path)], ['File history', () => showFile(change.path, true)], ['Visual file history', () => onTool('history', { path: change.path })],
        ['Copy path', () => api.copyText(change.path)]],
    });
    li.classList.add('change', `git-${letter}`);
    li.dataset.path = change.path;
    return li;
  }

  function drawChanges() {
    const all = state?.changes ?? [];
    const conflicts = all.filter((c) => c.conflict);
    const staged = all.filter((c) => !c.conflict && c.index !== ' ' && c.index !== '?');
    const unstaged = all.filter((c) => !c.conflict && c.work !== ' ');
    for (const [name, rows] of [['conflicts', conflicts], ['staged', staged], ['changes', unstaged]]) fill(name, rows.map((c) => changeRow(c, name)));
    sections.conflicts.section.hidden = !conflicts.length;
    sections.staged.section.hidden = !staged.length;
    const commitAll = !staged.length && !!unstaged.length && !amend.checked;
    commitButton.disabled = !!conflicts.length || (!staged.length && !unstaged.length && !amend.checked);
    commitButton.querySelector('span').textContent = amend.checked ? 'Amend commit' : commitAll ? 'Commit all' : 'Commit';
    commitButton.dataset.all = commitAll ? '1' : '';
  }

  function drawBar() {
    $('#branch-name').textContent = state ? state.branch || `detached at ${state.head.slice(0, 7)}` : '';
    $('#behind').textContent = state?.behind || '';
    $('#ahead').textContent = state?.ahead || '';
    $('#git-pull').setAttribute('aria-label', `Pull${state?.behind ? `, ${state.behind} behind` : ''}`);
    $('#git-push').setAttribute('aria-label', `Push${state?.ahead ? `, ${state.ahead} ahead` : ''}`);
    $('#operation').hidden = !state?.operation || state.operation === 'bisect';
    $('#op-skip').hidden = state?.operation === 'merge';
    drawBisect();
    $('#operation span').textContent = state?.operation ? `A ${state.operation} is in progress` : '';
  }

  // ---- bisect ----
  // Finding the commit that broke something: each commit is marked good or bad until one is left.
  async function drawBisect() {
    const bar = $('#bisect');
    const bisecting = state?.operation === 'bisect' ? await git('bisectState').catch(() => null) : null;
    bar.hidden = !bisecting?.active;
    if (!bisecting?.active) return;
    const label = bisecting.done ? `${bisecting.culprit.slice(0, 7)} is the first bad commit: ${bisecting.culpritSubject}`
      : bisecting.bad && bisecting.good.length ? `Bisecting: about ${bisecting.steps} more ${bisecting.steps === 1 ? 'step' : 'steps'}. Testing ${bisecting.head.slice(0, 7)}: ${bisecting.subject}`
        : 'Mark this commit good or bad to begin';
    bar.querySelector('span').textContent = label;
    bar.querySelector('span').title = label;
    for (const b of bar.querySelectorAll('[data-verdict]')) b.hidden = bisecting.done;
  }
  for (const button of view.querySelectorAll('#bisect [data-verdict]')) {
    // Marking the last commit does not move HEAD, so the panel would not notice; the bar is drawn again after each answer.
    button.addEventListener('click', async () => {
      await act(`Mark ${button.dataset.verdict}`, async () => {
        const { culprit } = await git('bisectMark', button.dataset.verdict);
        if (culprit) report(`Found it: ${culprit.slice(0, 7)} is the first bad commit`);
      });
      await drawBisect();
    });
  }
  $('#bisect-stop').addEventListener('click', async () => { await act('Stop bisecting', () => git('bisectReset')); await drawBisect(); });
  $('#git-init').addEventListener('click', () => extras().init());

  // ---- history ----
  const commitMenu = (c) => () => [
    ['Copy commit id', () => api.copyText(c.hash)],
    ['Copy message', () => api.copyText(c.subject)],
    ['Create branch here…', async () => { const n = await ask('New branch name'); if (n) act('Create branch', () => git('createBranch', n, c.hash)); }],
    ['Create tag here…', async () => { const n = await ask('New tag name'); if (n) act('Create tag', () => git('createTag', n, c.hash)); }],
    ['Check out this commit', () => act('Check out', () => git('checkout', c.hash))],
    ['Cherry-pick onto current branch', () => act('Cherry-pick', () => git('cherryPick', c.hash))],
    ['Compare with current branch', () => onTool('compare', { from: c.hash, to: 'HEAD' })],
    ['Edit the commits after this…', () => onTool('rebase', { base: c.hash })],
    c.parents.length === 1 && ['Edit from this commit on…', () => onTool('rebase', { base: c.parents[0] })],
    ['New worktree here…', async () => { const n = await ask('New branch name for the worktree'); if (n) addWorktree(n, { create: true, from: c.hash }); }],
    ['Copy as patch', async () => { api.copyText(await git('patchOf', c.hash)); report('Patch copied'); }],
    ['Save as patch file', () => savePatch(c.hash)],
    ['Revert', () => act('Revert', () => git('revert', c.hash))],
    ['Reset to here, keep changes staged', async () => (await confirmBox(`Move ${state.branch || 'HEAD'} to ${c.hash.slice(0, 7)}?`, { ok: 'Reset' })) && act('Reset', () => git('reset', c.hash, 'soft'))],
    ['Reset to here, keep changes', async () => (await confirmBox(`Move ${state.branch || 'HEAD'} to ${c.hash.slice(0, 7)}?`, { ok: 'Reset' })) && act('Reset', () => git('reset', c.hash, 'mixed'))],
    ['Reset to here, DISCARD all changes', async () => (await confirmBox(`Discard every uncommitted change and move to ${c.hash.slice(0, 7)}? A copy is kept under Recovery.`, { ok: 'Discard and reset', danger: true })) && act('Reset', () => git('reset', c.hash, 'hard'))],
  ];

  async function expand(c, li) {
    if (open.delete(c.hash)) {
      li.nextElementSibling?.classList.contains('commit-files') && li.nextElementSibling.remove();
      return;
    }
    open.add(c.hash);
    await filesUnder(c, li);
  }

  async function filesUnder(c, li) {
    const { message: body, files } = await git('details', c.hash);
    if (!open.has(c.hash) || !li.isConnected || li.nextElementSibling?.classList.contains('commit-files')) return;
    const holder = el('li', { className: 'commit-files' });
    const list = el('ul');
    holder.append(el('p', { textContent: body }), el('small', { textContent: `${c.author} <${c.email}> · ${new Date(c.time).toLocaleString()} · ${c.hash.slice(0, 7)}` }), list);
    list.append(...files.map((f) => {
      const row = item({
        icon: fileIcon(f.path), name: nameOf(f.path), detail: dirOf(f.path), badge: f.status, title: f.path,
        onClick: () => onDiff({ path: f.path, from: f.from, kind: c.hash }),
      });
      row.classList.add(`git-${f.status}`);
      return row;
    }));
    li.after(holder);
  }

  function commitRow(c, row, width) {
    const li = item({
      icon: row ? drawLanes(row, width) : codicon('git-commit'), name: c.subject, detail: `${c.author}, ${ago(c.time)}`,
      title: `${c.hash.slice(0, 7)} ${c.subject}\n${c.author}, ${new Date(c.time).toLocaleString()}`,
      onClick: () => expand(c, li).catch((err) => report(clean(err))), menuItems: commitMenu(c),
    });
    li.classList.add('commit');
    li.dataset.hash = c.hash;
    li.querySelector('.name').before(...refBadges(c.refs));
    return li;
  }

  function drawCommits() {
    const q = $('#commit-filter').value.trim().toLowerCase();
    const matches = history.commits.filter((c) => !q || `${c.subject} ${c.author} ${c.hash} ${c.refs.join(' ')}`.toLowerCase().includes(q));
    const rows = q ? [] : lanes(matches);
    const width = Math.min(8, Math.max(1, ...rows.map((r) => r.width)));
    const list = matches.map((c, i) => commitRow(c, rows[i], width));
    if (history.commits.length >= limit) {
      const more = el('li', { className: 'more', textContent: 'Load more commits', tabIndex: 0 });
      more.addEventListener('click', async () => { limit += 200; history.commits = await git('log', { limit }); drawCommits(); });
      list.push(more);
    }
    sections.commits.list.replaceChildren(...list);
    sections.commits.count.textContent = history.commits.length;
    for (const li of sections.commits.list.querySelectorAll('.commit')) {
      if (open.has(li.dataset.hash)) filesUnder(history.commits.find((c) => c.hash === li.dataset.hash), li).catch(() => {});
    }
  }

  async function showFile(path = currentFile(), force = false) {
    if (!state || !path || (path === fileShown && !force)) return;
    fileShown = path;
    if (force) sections.file.section.classList.contains('folded') && sections.file.section.querySelector('.section-title').click();
    const commits = await git('log', { file: path, limit: 100 }).catch(() => []);
    if (fileShown !== path) return;
    $('#file-name').textContent = nameOf(path);
    fill('file', commits.map((c) => item({
      icon: codicon('git-commit'), name: c.subject, detail: `${c.author}, ${ago(c.time)}`, title: c.hash.slice(0, 7),
      onClick: () => onDiff({ path, kind: c.hash }), menuItems: commitMenu(c),
    })));
  }

  // ---- branches, stashes, tags ----
  async function removeBranch(name) {
    if (!(await confirmBox(`Delete branch "${name}"?`, { ok: 'Delete', danger: true }))) return;
    let unmerged = false;
    await act('Delete branch', () => git('deleteBranch', name, false).catch((err) => { unmerged = /not fully merged/.test(err.message); throw err; }));
    if (unmerged && (await confirmBox(`"${name}" has commits that are not merged anywhere. Delete it anyway? You can undo this right afterwards.`, { ok: 'Delete anyway', danger: true }))) act('Delete branch', () => git('deleteBranch', name, true));
  }
  // Branch work beyond switching: renaming, publishing, what a branch follows, the remote's copy, a detached checkout.
  const branchTools = {
    async rename(name) {
      const to = await ask(`Rename "${name}" to`, null, name);
      if (to && to !== name) act('Rename branch', () => git('renameBranch', name, to));
    },
    async publish(name) {
      const remotes = await git('remotes');
      let remote;
      if (remotes.length > 1) {
        remote = await ask('Publish to which remote?', remotes.map((r) => ({ label: r, value: r })));
        if (!remote) return;
      }
      act('Publish branch', () => git('publishBranch', remote, name));
    },
    async follow(name) {
      const remote = history.branches.filter((b) => b.remote);
      if (!remote.length) return report('There are no remote branches. Fetch first');
      const up = await ask(`Make "${name}" follow`, remote.map((b) => ({ label: b.name, value: b.name })));
      if (up) act('Follow a remote branch', () => git('setUpstream', name, up));
    },
    unfollow: (name) => act('Stop following the remote branch', () => git('unsetUpstream', name)),
    async deleteRemote(fullName) {
      const slash = fullName.indexOf('/');
      const remote = fullName.slice(0, slash);
      const branch = fullName.slice(slash + 1);
      if (await confirmBox(`Delete "${branch}" from ${remote}? Other people lose it too.`, { ok: 'Delete from remote', danger: true })) act('Delete remote branch', () => git('deleteRemoteBranch', remote, branch));
    },
    detach: (name) => act(`Check out ${name} (no branch)`, () => git('checkoutDetached', name)),
  };
  const goTo = (b) => act(`Switch to ${b.name}`, () => git('switchBranch', b.name, { remote: b.remote }));
  const mergeIn = async (name) => (await confirmBox(`Merge "${name}" into ${state.branch}?`, { ok: 'Merge' })) && act('Merge', () => git('merge', name));

  function drawRefs() {
    fill('branches', history.branches.map((b) => {
      const li = item({
        icon: codicon(b.current ? 'check' : b.remote ? 'cloud' : 'git-branch'), name: b.name, detail: b.track || ago(b.time), title: b.upstream || b.name,
        actions: b.current ? [] : [action('arrow-swap', 'Switch', () => goTo(b)), action('git-merge', 'Merge into current', () => mergeIn(b.name))],
        menuItems: () => [!b.current && ['Switch', () => goTo(b)], !b.current && ['Merge into current', () => mergeIn(b.name)],
          !b.current && ['Rebase current onto this', () => rebaseOnto(b.name)], !b.current && ['Compare with current', () => onTool('compare', { from: 'HEAD', to: b.name })],
          !b.current && ['Open in a new worktree', () => addWorktree(b.name)],
          !b.remote && ['Rename…', () => branchTools.rename(b.name)],
          !b.remote && (b.upstream ? ['Stop following ' + b.upstream, () => branchTools.unfollow(b.name)] : ['Publish branch', () => branchTools.publish(b.name)]),
          !b.remote && ['Follow a remote branch…', () => branchTools.follow(b.name)],
          !b.current && ['Check out, with no branch', () => branchTools.detach(b.name)],
          ['Copy name', () => api.copyText(b.name)], !b.current && !b.remote && ['Delete…', () => removeBranch(b.name)],
          b.remote && ['Delete from the remote…', () => branchTools.deleteRemote(b.name)]],
      });
      li.classList.toggle('current', b.current);
      li.dataset.branch = b.name;
      return li;
    }));
    fill('stashes', history.stashes.map((s) => item({
      icon: codicon('archive'), name: s.subject, detail: ago(s.time), onClick: () => onDiffStash(s),
      actions: [
        action('check', 'Apply', () => act('Apply stash', () => git('stashApply', s.index))),
        action('arrow-up', 'Pop', () => act('Pop stash', () => git('stashPop', s.index))),
        action('trash', 'Drop', async () => (await confirmBox(`Delete stash "${s.subject}"? A copy is kept under Recovery.`, { ok: 'Delete', danger: true })) && act('Drop stash', () => git('stashDrop', s.index))),
      ],
    })));
    fill('tags', history.tags.map((t) => item({
      icon: codicon('tag'), name: t,
      actions: [action('trash', 'Delete tag', async () => (await confirmBox(`Delete tag "${t}"?`, { ok: 'Delete', danger: true })) && act('Delete tag', () => git('deleteTag', t)))],
    })));
  }
  // ---- worktrees, patches, rebase ----
  const rebaseOnto = async (name) => (await confirmBox(`Rebase ${state.branch} onto "${name}"? You can undo this afterwards.`, { ok: 'Rebase' })) && act('Rebase', () => git('rebaseOnto', name));
  async function addWorktree(branch, options) {
    let dir;
    if (await act('Create worktree', async () => { dir = await git('worktreeAdd', branch, options); }) && await confirmBox(`The worktree is ready in ${dir}. Open it now?`, { ok: 'Open', cancel: 'Stay here' })) onFolder(dir);
  }
  async function removeWorktree(w) {
    const warning = w.changes ? `It has ${w.changes} uncommitted change${w.changes > 1 ? 's' : ''} that will be deleted for good. ` : '';
    if (await confirmBox(`Remove the worktree ${w.path}? ${warning}Its branch stays.`, { ok: 'Remove', danger: true })) act('Remove worktree', () => git('worktreeRemove', w.path, !!w.changes));
  }
  function drawWorktrees(list) {
    fill('worktrees', list.map((w) => {
      const li = item({
        icon: codicon(w.locked ? 'lock' : w.current ? 'check' : 'worktree'), name: w.branch || w.head.slice(0, 7), title: w.path,
        detail: w.missing ? 'folder is missing' : w.changes ? `${w.changes} uncommitted` : nameOf(w.path),
        onClick: () => !w.current && !w.missing && onFolder(w.path),
        actions: w.main || w.current ? [] : [action('trash', 'Remove worktree', () => removeWorktree(w))],
        menuItems: () => [!w.current && !w.missing && ['Open', () => onFolder(w.path)], ['Copy path', () => api.copyText(w.path)],
          !w.main && [w.locked ? 'Unlock' : 'Lock against removal', () => act(w.locked ? 'Unlock' : 'Lock', () => git('worktreeLock', w.path, !w.locked))]],
      });
      li.classList.toggle('current', w.current);
      li.dataset.worktree = w.branch;
      return li;
    }));
  }
  async function savePatch(id) {
    await act('Save patch', async () => { const file = await api.savePatch(id); queueMicrotask(() => setTimeout(() => report(`Patch saved to ${file}`), 400)); });
  }
  async function applyPatch() {
    const patch = await api.readClipboard();
    if (!/^diff --git /m.test(patch)) return report('Copy a patch first; the clipboard has none');
    const files = patch.match(/^diff --git /gm).length;
    if (await confirmBox(`Apply the patch on the clipboard to ${files} file${files > 1 ? 's' : ''}? It is not committed.`, { ok: 'Apply' })) act('Apply patch', () => git('patchApply', patch));
  }

  async function onDiffStash(s) {
    const { files } = await git('details', s.hash);
    const path = files.length === 1 ? files[0].path : await ask('Show which file?', files.map((f) => ({ label: f.path, detail: f.status, value: f.path })));
    if (path) onDiff({ path, kind: s.hash });
  }

  // ---- refresh ----
  // One refresh runs at a time (each spawns several git processes). A call made meanwhile
  // is folded into a single follow-up run, so a slow repository cannot pile them up.
  let running = null;
  let again = false;
  function refresh() {
    if (running) { again = true; return running; }
    running = (async () => {
      try {
        do { again = false; await refreshOnce(); } while (again);
      } finally {
        running = null;
      }
    })();
    return running;
  }
  async function refreshOnce() {
    state = (await api.git('snapshot').catch(() => null)) ?? null;
    const next = JSON.stringify(state);
    if (next !== drawn) {
      drawn = next;
      $('#scm-summary').textContent = !state ? 'No git repository here, or the folder is not trusted.' : state.changes.length ? '' : 'No changes.';
      view.classList.toggle('no-repo', !state);
      $('#git-init').hidden = !!state;
      const badge = document.getElementById('scm-badge');
      badge.hidden = !state?.changes.length;
      badge.textContent = state?.changes.length ?? '';
      // The number on the icon is part of the button's spoken name.
      const count = state?.changes.length;
      document.getElementById('show-scm').setAttribute('aria-label', `Source control (Ctrl+Shift+G)${count ? `, ${count} changes` : ''}`);
      drawChanges();
      drawBar();
    }
    const moved = !!state && state.signature !== signature;
    if (moved) {
      signature = state.signature;
      const [commits, branches, stashes, tags, trees] = await Promise.all([git('log', { limit }), git('branches'), git('stashes'), git('tags'), git('worktrees').catch(() => [])]);
      history = { commits, branches, stashes, tags };
      drawCommits();
      drawRefs();
      drawWorktrees(trees);
      fileShown = '';
    }
    if (next !== reported) {
      reported = next;
      const undo = state ? await git('undoable') : null;
      $('#git-undo').hidden = !undo;
      $('#git-undo').title = undo ? `Undo ${undo.label}` : '';
      onMoved(moved);
    }
    if (!view.hidden) await showFile();
  }

  // ---- toolbar and commit box ----
  async function submit() {
    const all = commitButton.dataset.all === '1';
    if (all && !(await confirmBox('Nothing is staged. Stage and commit all changes?', { ok: 'Commit all' }))) return;
    const ok = await act(amend.checked ? 'Amend' : 'Commit', () => git('commit', message.value, { amend: amend.checked, all }));
    if (ok) { message.value = ''; amend.checked = false; drawChanges(); report('Committed'); }
  }
  commitButton.addEventListener('click', submit);
  message.addEventListener('keydown', (e) => { if (e.ctrlKey && e.key === 'Enter') submit(); });
  amend.addEventListener('change', async () => {
    if (amend.checked && !message.value && state?.head) message.value = (await git('details', state.head)).message;
    drawChanges();
  });

  async function switchPick() {
    const name = await ask('Switch to branch', [
      { label: 'Create new branch…', value: '+' },
      ...history.branches.filter((b) => !b.current).map((b) => ({ label: b.name, detail: b.remote ? 'remote' : ago(b.time), value: b })),
    ]);
    if (name === '+') return newBranch();
    if (name) goTo(name);
  }
  async function newBranch() {
    const name = await ask('New branch name');
    if (name) act('Create branch', () => git('createBranch', name));
  }
  async function stash() {
    const note = await ask('Stash message (Enter to continue)');
    act('Stash', () => git('stashSave', note ?? ''));
  }
  // Fetching by itself, every so often, while the window is showing and nothing else is going on.
  let fetchTimer = null;
  function setAutoFetch(enabled, seconds) {
    clearInterval(fetchTimer);
    fetchTimer = null;
    if (!enabled) return;
    const every = Math.max(30, Number(seconds) || 180) * 1000;
    let last = Date.now();
    fetchTimer = setInterval(async () => {
      if (Date.now() - last < every || document.visibilityState !== 'visible' || busy || !state) return;
      last = Date.now();
      try {
        if (await git('autoFetch')) refresh().catch(() => {});
      } catch { /* offline, or a remote that wants a password: not worth saying every few minutes */ }
    }, Math.min(every, 15000));
  }
  const sync = { fetch: () => act('Fetch', () => git('fetch')), pull: () => act('Pull', () => git('pull')), push: () => act('Push', () => git('push')) };

  $('#switch-branch').addEventListener('click', switchPick);
  for (const [name, run] of Object.entries(sync)) $(`#git-${name}`).addEventListener('click', run);
  $('#git-more').addEventListener('click', (e) => popup(menu, e, [
    ['Create branch…', newBranch],
    ['Rebase onto…', async () => { const n = await ask('Rebase onto', history.branches.filter((b) => !b.current).map((b) => ({ label: b.name, value: b.name }))); if (n) rebaseOnto(n); }],
    ['Pull and merge', () => extras().pull('merge')],
    ['Pull and rebase…', () => extras().pull('rebase')],
    ['Start bisect…', () => extras().startBisect()],
    ['Submodules…', () => extras().submodules()],
    ['Clone a repository…', () => extras().clone()],
    ['Force push (safe)…', async () => (await confirmBox(`Replace "${state.branch}" on the remote with your version? It stops if someone else has pushed.`, { ok: 'Force push', danger: true })) && act('Force push', () => git('forcePush'))],
    ['Copy changes as patch', async () => { api.copyText(await git('patchOf', '')); report('Patch copied'); }],
    ['Save changes as patch file', () => savePatch('')],
    ['Apply patch from clipboard…', applyPatch],
    ['Recovery…', () => onTool('recovery')],
    ['Audit log…', () => onTool('audit')],
    ['Stash all changes…', stash],
    ['Create tag…', async () => { const n = await ask('New tag name'); if (n) act('Create tag', () => git('createTag', n)); }],
    ['Stage all', () => act('Stage all', () => git('stageAll'))],
    ['Unstage all', () => act('Unstage all', () => git('unstageAll'))],
    ['Refresh', () => { drawn = ''; signature = ''; refresh(); }],
  ]));
  $('#stage-all').addEventListener('click', () => act('Stage all', () => git('stageAll')));
  $('#unstage-all').addEventListener('click', () => act('Unstage all', () => git('unstageAll')));
  $('#stash-new').addEventListener('click', stash);
  $('#branch-new').addEventListener('click', newBranch);
  $('#abort').addEventListener('click', async () => (await confirmBox(`Abort the ${state.operation}?`, { ok: 'Abort', danger: true })) && act('Abort', () => git('abort', state.operation)));
  $('#op-continue').addEventListener('click', () => act('Continue', () => git('resume', state.operation)));
  $('#op-skip').addEventListener('click', async () => (await confirmBox('Skip this commit? Its changes are left out.', { ok: 'Skip', danger: true })) && act('Skip', () => git('resume', state.operation, true)));
  $('#git-undo').addEventListener('click', undo);
  for (const b of view.querySelectorAll('[data-tool]')) b.addEventListener('click', () => onTool(b.dataset.tool));
  $('#ai-message').addEventListener('click', async () => {
    const text = await onAi('message');
    if (text) { message.value = text; drawChanges(); }
  });
  async function undo() {
    const step = await git('undoable');
    if (!step) return report('Nothing to undo');
    if (await confirmBox(`Undo the last step: ${step.label}?`, { ok: 'Undo' })) act('Undo', () => git('undo'));
  }
  $('#commit-filter').addEventListener('input', drawCommits);

  return {
    // Called from timers and buttons that cannot do anything with a failure (an untrusted folder, a
    // repository that went away), so it never rejects.
    refresh: () => refresh().catch(() => {}),
    act,
    undo,
    commitMenu,
    applyPatch,
    state: () => state,
    showFile: (path) => { if (!view.hidden) showFile(path).catch(() => {}); },
    switchBranch: switchPick,
    setAutoFetch,
    renameBranch: () => (state?.branch ? branchTools.rename(state.branch) : report('Switch to a branch first')),
    publishBranch: () => (state?.branch ? branchTools.publish(state.branch) : report('Switch to a branch first')),
    followBranch: () => (state?.branch ? branchTools.follow(state.branch) : report('Switch to a branch first')),
    async deleteRemoteBranch() {
      const remote = history.branches.filter((b) => b.remote);
      const name = remote.length ? await ask('Delete which branch from its remote?', remote.map((b) => ({ label: b.name, value: b.name }))) : null;
      if (name) branchTools.deleteRemote(name);
      else if (!remote.length) report('There are no remote branches. Fetch first');
    },
    async checkoutDetached() {
      const tags = await git('tags').catch(() => []);
      const name = await ask('Check out, with no branch', [...history.branches.map((b) => ({ label: b.name, detail: b.remote ? 'remote branch' : 'branch', value: b.name })), ...tags.map((t) => ({ label: t.name ?? t, detail: 'tag', value: t.name ?? t }))]);
      if (name) branchTools.detach(name);
    },
    ...sync,
    stash,
    reset: () => {
      drawn = ''; signature = ''; reported = ''; fileShown = ''; limit = 100; open.clear(); message.value = ''; amend.checked = false;
      history = { commits: [], branches: [], stashes: [], tags: [] };
      for (const name of Object.keys(sections)) fill(name, []);
      $('#file-name').textContent = '';
    },
  };
}
