'use strict';
// The one door to git for the interface: what may run, what is recorded, and how to undo it.
const os = require('node:os');
const git = require('./git');
const pro = require('./gitpro');
const extra = require('./gitextra');
const branchOps = require('./gitbranches');
const { quiet, run, hash, refName } = require('./gitcore');

// Everything that changes the repository is written to the audit log.
const CHANGES = new Set([
  'stage', 'stageAll', 'unstage', 'unstageAll', 'restore', 'commit', 'fetch', 'pull', 'push', 'switchBranch', 'createBranch', 'deleteBranch', 'merge',
  'createTag', 'deleteTag', 'checkout', 'cherryPick', 'revert', 'reset', 'abort', 'stashSave', 'stashApply', 'stashPop', 'stashDrop', 'followRestore',
  'worktreeAdd', 'worktreeRemove', 'worktreeLock', 'rebaseRun', 'rebaseOnto', 'resume', 'stageLines', 'composeCommit', 'patchApply', 'recoverFiles',
  'undo', 'forcePush', 'init', 'submoduleUpdate', 'bisectStart', 'bisectMark', 'bisectReset', 'pullWith',
  'renameBranch', 'publishBranch', 'setUpstream', 'unsetUpstream', 'deleteRemoteBranch', 'checkoutDetached',
]);
// These move the branch, and can be undone by moving it back.
const UNDOABLE = { commit: 'soft', composeCommit: 'soft', merge: 'keep', pull: 'keep', pullWith: 'keep', cherryPick: 'keep', revert: 'keep', reset: 'keep', rebaseRun: 'keep', rebaseOnto: 'keep', resume: 'keep' };
const NAMES = { commit: 'commit', composeCommit: 'composed commits', merge: 'merge', pull: 'pull', pullWith: 'pull', cherryPick: 'cherry-pick', revert: 'revert', reset: 'reset', rebaseRun: 'rebase', rebaseOnto: 'rebase', resume: 'rebase', deleteBranch: 'branch deletion' };
// File contents and messages stay out of the audit log.
const describe = (args) => args.filter((a) => typeof a === 'string' && a.length <= 200 && !a.includes('\n'));

/** @param {{ audit: (entry: object) => void, rules: () => string[] }} deps */
function createGitService({ audit, rules }) {
  const operations = /** @type {Record<string, Function>} */ ({ ...git, ...pro.operations, ...extra.operations, ...branchOps.operations });
  let last = null; // the latest undoable step: { root, op, branch, before, after, deleted }
  let queue = Promise.resolve();

  const where = async (root) => ({ branch: await quiet(root, ['symbolic-ref', '--short', '-q', 'HEAD']), head: await quiet(root, ['rev-parse', '-q', '--verify', 'HEAD']) });

  async function undoable(root) {
    if (!last || last.root !== root) return null;
    if (last.deleted) return { label: `${NAMES[last.op]} of ${last.deleted}` };
    const now = await where(root);
    return now.head === last.after && now.branch === last.branch ? { label: NAMES[last.op] } : null;
  }

  async function undo(root) {
    if (!(await undoable(root))) throw new Error('Nothing to undo');
    const step = last;
    if (step.deleted) await run(root, ['branch', await refName(root, step.deleted), hash(step.before)]);
    else {
      await pro.guardRewrite(root, step.before, rules());
      // "keep" stops rather than lose uncommitted edits.
      await run(root, ['reset', `--${UNDOABLE[step.op]}`, hash(step.before)]);
    }
    last = null;
  }

  async function change(root, op, args) {
    const before = await where(root);
    const deleted = op === 'deleteBranch' ? await quiet(root, ['rev-parse', '-q', '--verify', `refs/heads/${args[0]}`]) : '';
    if (op === 'deleteBranch' && pro.matches(String(args[0]), rules())) throw new Error(`"${args[0]}" is protected`);
    if (op === 'renameBranch' && pro.matches(String(args[0]), rules())) throw new Error(`"${args[0]}" is protected`);
    if (op === 'deleteRemoteBranch' && pro.matches(String(args[1]), rules())) throw new Error(`"${args[1]}" is protected`);
    if (op === 'reset') await pro.guardRewrite(root, args[0], rules());
    if (op === 'rebaseRun' || op === 'rebaseOnto') await pro.guardRewrite(root, args[0], rules());
    if (op === 'commit' && args[1]?.amend && before.head) await pro.guardRewrite(root, 'HEAD^', rules()).catch((err) => { if (/protected/.test(err.message)) throw err; });
    // Uncommitted work that is about to go is saved first.
    if (op === 'restore') await pro.backup(root, `Before discarding changes to ${args[0]}`);
    if (op === 'reset' && args[1] === 'hard') await pro.backup(root, 'Before a hard reset');
    if (op === 'stashDrop') {
      const id = await quiet(root, ['rev-parse', '-q', '--verify', `stash@{${Number(args[0])}}`]);
      if (id) await run(root, ['update-ref', `refs/atelier/backups/${Date.now()}-drop`, id]);
    }
    if (op === 'undo') return undo(root);
    if (op === 'forcePush') return pro.forcePush(root, rules());

    try {
      return await operations[op](root, ...args);
    } finally {
      const after = await where(root);
      if (deleted && !(await quiet(root, ['rev-parse', '-q', '--verify', `refs/heads/${args[0]}`]))) last = { root, op, deleted: args[0], before: deleted };
      else if (UNDOABLE[op] && before.head && after.head !== before.head && after.branch === before.branch) last = { root, op, branch: before.branch, before: before.head, after: after.head };
    }
  }

  return async function perform(root, op, ...args) {
    if (op === 'undoable') return undoable(root);
    if (!CHANGES.has(op)) {
      if (!Object.hasOwn(operations, op)) throw new Error('Unknown git operation');
      return operations[op](root, ...args);
    }
    // One change at a time, so each record and each undo describes exactly one step.
    const task = queue.then(async () => {
      const entry = { time: new Date().toISOString(), user: os.userInfo().username, repository: root, operation: op, details: describe(args) };
      try {
        const result = await change(root, op, args);
        audit({ ...entry, result: 'ok' });
        return result;
      } catch (err) {
        audit({ ...entry, result: 'failed', error: err.message.split('\n')[0].slice(0, 200) });
        throw err;
      }
    });
    queue = task.catch(() => {});
    return task;
  };
}

module.exports = { createGitService, CHANGES };
