'use strict';
// New code: the lines that differ from where this work branched off. Quality is judged on
// these, so old problems do not hide new ones, as in SonarQube's "new code" period.
const { execFile } = require('node:child_process');

// fsmonitor is off so a repository's own config cannot make git run a program.
function git(root, args) {
  return new Promise((ok, fail) => {
    execFile('git', ['-c', 'core.fsmonitor=false', '--no-optional-locks', ...args], { cwd: root, maxBuffer: 64 * 1024 * 1024, timeout: 20000 }, (err, out) => (err ? fail(err) : ok(out)));
  });
}

const CANDIDATES = ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master', 'develop'];

// Where this work started: the chosen ref, else where the branch left the main line, else HEAD
// (only what is not committed yet counts).
async function resolveBase(root, wanted) {
  const rev = (ref) => git(root, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]).then((o) => o.trim(), () => null);
  const head = await rev('HEAD');
  if (!head) return null; // not a repository, or nothing committed
  if (wanted) {
    const at = await rev(wanted);
    if (at) return { ref: wanted, rev: at, label: `since ${wanted}` };
  }
  const branch = (await git(root, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '')).trim();
  for (const c of CANDIDATES) {
    if (c === branch || c === `origin/${branch}`) continue;
    if (!(await rev(c))) continue;
    const mb = (await git(root, ['merge-base', 'HEAD', c]).catch(() => '')).trim();
    if (mb && mb !== head) return { ref: c, rev: mb, label: `since it left ${c}` };
  }
  return { ref: 'HEAD', rev: head, label: 'uncommitted changes' };
}

// Files that differ from the base, and files git does not track yet.
async function changedFiles(root, base) {
  const split = (o) => o.split('\0').filter(Boolean);
  const [changed, untracked] = await Promise.all([
    git(root, ['diff', '--name-only', '--no-renames', '-z', base.rev]).then(split, () => []),
    git(root, ['ls-files', '-z', '--others', '--exclude-standard']).then(split, () => []),
  ]);
  return { changed, untracked };
}

const baseText = (root, base, rel) => git(root, ['show', `${base.rev}:${rel}`]).catch(() => null);

// Lines of `now` that are not in `before`: common ends are trimmed, the middle is compared
// with a longest-common-subsequence, and a huge middle counts as all new.
function changedLines(before, now) {
  const a = before.split('\n');
  const b = now.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const out = new Set();
  const n = endA - start;
  const m = endB - start;
  if (!m) return out;
  if (!n || n * m > 4_000_000) { for (let i = start; i < endB; i++) out.add(i + 1); return out; }
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = a[start + i] === b[start + j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (j < m) {
    if (i < n && a[start + i] === b[start + j]) { i++; j++; } else if (i < n && table[(i + 1) * width + j] >= table[i * width + j + 1]) i++;
    else { out.add(start + j + 1); j++; }
  }
  return out;
}

module.exports = { git, resolveBase, changedFiles, baseText, changedLines };
