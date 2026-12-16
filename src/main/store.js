'use strict';
// What the app keeps between runs, apart from layouts: settings, company policy, trusted folders,
// backups of unsaved edits and the log. No Electron here, so it can be tested directly.
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULTS = {
  'editor.fontSize': 13,
  'editor.minimap': true,
  'editor.wordWrap': false,
  'git.inlineBlame': true,
  'terminal.enabled': true,
  'terminal.scrollback': 5000,
  'browser.allowedHosts': [], // empty: any site
  'security.requireTrust': true,
  'git.protectedBranches': ['main', 'master', 'release/*'], // pushed commits there cannot be rewritten
  'git.autolinks': [], // "ABC- https://tracker.example/browse/ABC-<num>"
  'ai.provider': '', // 'claude' or 'cursor'; empty is off
  'integrations.enabled': true, // pull requests from Bitbucket and GitHub
  'languageServers.enabled': true,
  'tests.enabled': true, // live tests
  'tests.runOnType': true, // otherwise only when a file is saved
  'tests.timeoutSeconds': 60, // per test file or Go package
  'tests.exclude': [], // test or source paths to leave out; ** crosses folders
  'kubernetes.enabled': true,
  'database.enabled': true,
  'database.writableHosts': [], // only read when policy sets it: hosts where changes may be allowed
  'kubernetes.writableContexts': [], // besides clusters on this computer; * matches anything
  keybindings: {}, // command id -> key, e.g. { "view.terminal": "Ctrl+J" }
};

const hash = (text) => crypto.createHash('sha1').update(text).digest('hex');

// Write beside the file, then swap it in, so a crash cannot leave half a file.
async function writeAtomic(file, text, mode) {
  const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    const handle = await fs.open(temp, 'wx', mode ?? 0o600);
    try {
      await handle.writeFile(text);
      if (mode !== undefined) await handle.chmod(mode);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temp, file);
  } catch (err) {
    await fs.rm(temp, { force: true });
    throw err;
  }
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await writeAtomic(file, JSON.stringify(value, null, 2));
}

// Only known keys of the right type are taken, from either file.
function clean(values) {
  const out = {};
  for (const [key, fallback] of Object.entries(DEFAULTS)) {
    const v = values?.[key];
    if (v === undefined || typeof v !== typeof fallback || Array.isArray(v) !== Array.isArray(fallback) || v === null) continue;
    if (Array.isArray(v) && !v.every((x) => typeof x === 'string')) continue;
    out[key] = v;
  }
  return out;
}

function createStore(dir, policyFile) {
  const file = (...parts) => path.join(dir, ...parts);
  const backupDir = (root) => file('backups', hash(root));

  async function settings() {
    let policy = {};
    let policyError = null;
    try {
      policy = clean(JSON.parse(await fs.readFile(policyFile, 'utf8')));
    } catch (err) {
      // A policy that cannot be read must not silently leave everything open.
      if (err.code !== 'ENOENT') {
        policyError = `Policy file ${policyFile} is not readable`;
        policy = { 'terminal.enabled': false, 'languageServers.enabled': false, 'security.requireTrust': true, 'browser.allowedHosts': ['localhost', '127.0.0.1'], 'ai.provider': '', 'integrations.enabled': false, 'kubernetes.enabled': false, 'database.enabled': false, 'tests.enabled': false };
      }
    }
    const user = clean(await readJson(file('settings.json'), {}));
    return { values: { ...DEFAULTS, ...user, ...policy }, locked: Object.keys(policy), policyError };
  }

  return {
    settings,
    async saveSettings(changes) {
      const { locked } = await settings();
      const next = { ...clean(await readJson(file('settings.json'), {})), ...clean(changes) };
      for (const key of locked) delete next[key];
      await writeJson(file('settings.json'), next);
    },
    async isTrusted(root) {
      return (await readJson(file('trust.json'), [])).includes(root);
    },
    async trust(root) {
      const list = await readJson(file('trust.json'), []);
      if (!list.includes(root)) await writeJson(file('trust.json'), [...list, root]);
    },
    async backup(root, rel, text, mtime) {
      await writeJson(path.join(backupDir(root), `${hash(rel)}.json`), { path: rel, text, mtime });
    },
    async clearBackup(root, rel) {
      await fs.rm(path.join(backupDir(root), `${hash(rel)}.json`), { force: true });
    },
    async clearBackups(root) {
      await fs.rm(backupDir(root), { recursive: true, force: true });
    },
    async backups(root) {
      const names = await fs.readdir(backupDir(root)).catch(() => []);
      const all = await Promise.all(names.filter((n) => n.endsWith('.json')).map((n) => readJson(path.join(backupDir(root), n), null)));
      return all.filter((b) => b && typeof b.path === 'string' && typeof b.text === 'string');
    },
    // Never given file contents or terminal output.
    log(level, message) {
      try {
        const log = file('logs', 'main.log');
        fsSync.mkdirSync(path.dirname(log), { recursive: true });
        if (fsSync.existsSync(log) && fsSync.statSync(log).size > 1024 * 1024) fsSync.renameSync(log, `${log}.1`);
        fsSync.appendFileSync(log, `${new Date().toISOString()} ${level} ${message}\n`);
      } catch {
        // Logging must never break the app.
      }
    },
    // One line of JSON for each change made to a repository. The last ten files of 2 MB are kept.
    audit(entry) {
      try {
        const log = file('logs', 'git-audit.jsonl');
        fsSync.mkdirSync(path.dirname(log), { recursive: true });
        if (fsSync.existsSync(log) && fsSync.statSync(log).size > 2 * 1024 * 1024) {
          for (let i = 9; i >= 1; i--) if (fsSync.existsSync(`${log}.${i}`)) fsSync.renameSync(`${log}.${i}`, `${log}.${i + 1}`);
          fsSync.renameSync(log, `${log}.1`);
        }
        fsSync.appendFileSync(log, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
      } catch (err) {
        this.log('error', `audit log: ${err.message}`);
      }
    },
    auditFile: () => file('logs', 'git-audit.jsonl'),
    async auditEntries(root) {
      const text = await fs.readFile(file('logs', 'git-audit.jsonl'), 'utf8').catch(() => '');
      return text.split('\n').filter(Boolean).slice(-5000).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }).filter((e) => e.repository === root).slice(-500).reverse();
    },
    // values are already encrypted.
    secrets: () => readJson(file('secrets.json'), {}),
    async saveSecret(host, value) {
      const all = await readJson(file('secrets.json'), {});
      if (value) all[host] = value;
      else delete all[host];
      await writeJson(file('secrets.json'), all);
    },
    async diagnostics(versions) {
      const { values, locked, policyError } = await settings();
      const log = await fs.readFile(file('logs', 'main.log'), 'utf8').catch(() => '');
      return { created: new Date().toISOString(), versions, settings: values, lockedByPolicy: locked, policyError, log: log.split('\n').slice(-500) };
    },
  };
}

// Copies what was saved under the app's earlier name, once. The old folder is left as it was.
async function adopt(oldDirs, dir) {
  if (await fs.lstat(path.join(dir, 'adopted')).then(() => true, () => false)) return false;
  for (const old of oldDirs) {
    if (!(await fs.lstat(old).then((s) => s.isDirectory(), () => false))) continue;
    await fs.mkdir(dir, { recursive: true });
    for (const name of ['settings.json', 'trust.json', 'layouts', 'backups', 'Local Storage']) {
      await fs.cp(path.join(old, name), path.join(dir, name), { recursive: true, force: false }).catch((err) => {
        if (err.code !== 'ENOENT') throw err;
      });
    }
    await fs.writeFile(path.join(dir, 'adopted'), old);
    return true;
  }
  return false;
}

// "example.com" allows that host and its subdomains.
function hostAllowed(url, allowed) {
  if (!allowed.length || url === 'about:blank') return true;
  try {
    const { hostname } = new URL(url);
    return allowed.some((h) => hostname === h || hostname.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

module.exports = { createStore, adopt, writeAtomic, hostAllowed, DEFAULTS };
