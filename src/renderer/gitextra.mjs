// The git actions that are asked for in a dialog: clone a repository, bring submodules up to date,
// start a bisect and pull with a merge or a rebase. The panel for source control calls these from its
// menu; the command palette calls them too.
import { clean } from './gitui.mjs';

/**
 * @param {{ api: any, act: (label: string, work: () => Promise<any>) => Promise<boolean>, ask: Function, confirm: Function,
 *   pickFolder: Function, report: (text: string) => void, openFolder: (folder: string) => Promise<void> }} deps
 */
export function createGitExtras({ api, act, ask, confirm, pickFolder, report, openFolder }) {
  const git = (op, ...args) => api.git(op, ...args);

  // Clones into a new folder, then opens it; the folder is untrusted until the person says otherwise.
  async function clone() {
    const url = (await ask('Repository to clone: https://host/owner/repo.git or git@host:owner/repo.git'))?.trim();
    if (!url) return;
    const parent = await pickFolder(api, await api.home());
    if (!parent) return;
    report('Cloning…');
    try {
      const dest = await api.cloneRepository(url, parent);
      report(`Cloned into ${dest}`);
      await openFolder(dest);
    } catch (err) {
      report(`Clone failed: ${clean(err)}`);
    }
  }

  async function submodules() {
    let list;
    try {
      list = await git('submodules');
    } catch (err) {
      return report(clean(err));
    }
    if (!list.length) return report('This repository has no submodules');
    const choice = await ask('Submodules', [
      { label: 'Update all', detail: 'fetch and check out what the project records', value: { all: true } },
      ...list.map((s) => ({ label: s.path, detail: `${{ ok: 'up to date', uninitialized: 'not fetched yet', modified: 'at a different commit', conflict: 'conflict' }[s.state]} · ${s.url}`, value: s })),
    ]);
    if (!choice) return;
    await act(choice.all ? 'Update submodules' : `Update ${choice.path}`, () => git('submoduleUpdate', choice.all ? undefined : choice.path));
  }

  async function startBisect() {
    const good = (await ask('A commit where it still worked (branch, tag or commit id)'))?.trim();
    if (!good) return;
    const bad = (await ask('A commit where it is broken', null, 'HEAD'))?.trim();
    if (!bad) return;
    if (await act('Start bisect', () => git('bisectStart', bad, good))) report('Test this commit, then press Good, Bad or Skip in Source Control');
  }

  async function pull(mode) {
    if (mode === 'rebase' && !(await confirm('Replay your commits that are not pushed yet on top of the remote ones? This rewrites those commits.', { ok: 'Pull and rebase' }))) return;
    await act(mode === 'rebase' ? 'Pull (rebase)' : mode === 'merge' ? 'Pull (merge)' : 'Pull', () => git('pullWith', mode));
  }

  const init = () => act('Initialize repository', () => git('init'));

  return { clone, submodules, startBisect, pull, init };
}
