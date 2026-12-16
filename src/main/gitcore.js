'use strict';
// Running git, and checking values before git sees them. Never exposed to the interface by name.
const path = require('node:path');
const { execFile } = require('node:child_process');

/**
 * @param {string} root @param {string[]} args @param {string} [input] @param {Record<string, string>} [extraEnv]
 * @param {{ encoding?: BufferEncoding, timeout?: number }} [options]
 * @returns {Promise<string>}
 */
function run(root, args, input, extraEnv, { encoding = 'utf8', timeout = 120000 } = {}) {
  // Never wait for a password prompt nobody can see.
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes', ...extraEnv };
  return new Promise((ok, fail) => {
    const child = execFile('git', ['-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', ...args],
      { cwd: root, env, encoding, maxBuffer: 64 * 1024 * 1024, timeout },
      (err, out, stderr) => (err ? fail(new Error((String(stderr) || String(out) || err.message).trim())) : ok(String(out))));
    child.stdin.on('error', () => {}); // git may exit before reading everything
    if (input !== undefined) child.stdin.end(input, encoding);
  });
}
const quiet = (root, args) => run(root, args).then((out) => out.trim(), () => '');

// A path for git, which may no longer exist on disk.
function inside(root, rel) {
  const full = path.resolve(root, rel);
  if (!full.startsWith(path.resolve(root) + path.sep)) throw new Error('Path is outside the opened folder');
  return `./${path.relative(root, full).split(path.sep).join('/')}`;
}

// Values from the interface must never be read by git as options.
function hash(value) {
  if (!/^[0-9a-f]{7,64}$/.test(value)) throw new Error('Not a commit id');
  return value;
}
async function refName(root, name) {
  if (typeof name !== 'string' || name.startsWith('-')) throw new Error('Not a valid name');
  await run(root, ['check-ref-format', `refs/heads/${name}`]).catch(() => { throw new Error(`"${name}" is not a valid name`); });
  return name;
}
const stashRef = (n) => {
  if (!Number.isInteger(n) || n < 0) throw new Error('Not a stash');
  return `stash@{${n}}`;
};
// Any branch, tag or commit the user typed, as a full commit id.
async function resolve(root, name) {
  if (typeof name !== 'string' || !name) throw new Error('Name a branch, tag or commit');
  const id = await quiet(root, ['rev-parse', '-q', '--verify', '--end-of-options', `${name}^{commit}`]);
  if (!id) throw new Error(`"${name}" is not a branch, tag or commit here`);
  return id.split('\n').pop();
}

module.exports = { run, quiet, inside, hash, refName, stashRef, resolve };
