'use strict';
// What the app keeps between runs, apart from layouts: settings, company policy, trusted folders,
// backups of unsaved edits and the log. No Electron here, so it can be tested directly.
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const jsonc = require('./jsonc');

const DEFAULTS = {
  'editor.fontSize': 13,
  'editor.minimap': true,
  'editor.wordWrap': false,
  'editor.formatOnSave': false, // ask the language server to format a file as it is saved
  'editor.inlayHints': false, // parameter names and inferred types shown inside the code, from the language server
  'editor.tabSize': 4, // how wide a tab is drawn, and how far one level indents when the file's own indentation is not detected
  'editor.insertSpaces': true, // Tab inserts spaces rather than a tab character, when indentation is not detected
  'editor.detectIndentation': true, // follow what each file already uses
  'editor.renderWhitespace': 'none', // 'none', 'boundary', 'selection', 'trailing' or 'all'
  'editor.lineNumbers': 'on', // 'on', 'off' or 'relative'
  'editor.rulers': [], // columns where a vertical line is drawn, e.g. "80", "120"
  'editor.fontFamily': '', // empty: the default monospace font
  'editor.lineHeight': 0, // 0 is automatic; under 8 is a multiple of the font size, otherwise pixels
  'editor.fontLigatures': false,
  'editor.cursorStyle': 'line', // 'line', 'line-thin', 'block' or 'underline'
  'editor.cursorBlinking': 'blink', // 'blink' or 'solid'
  'editor.bracketPairColorization': true,
  'editor.guides.indentation': true,
  'editor.stickyScroll': false, // the blocks around the first visible line stay pinned at the top
  'editor.folding': true,
  'editor.highlightActiveLine': true,
  'editor.scrollBeyondLastLine': false,
  'editor.autoClosingBrackets': true,
  'editor.occurrencesHighlight': true, // other uses of the name under the cursor are marked (language servers that offer it)
  'editor.codeLens': false, // notes above functions, such as how many places use them (language servers that offer it)
  'editor.semanticHighlighting': true, // names coloured by what they are, not only by how they look (language servers that offer it)
  'editor.formatOnPaste': false, // format what was pasted, with the language server
  'editor.codeActionsOnSave': [], // kinds run on a save by hand: source.organizeImports, source.fixAll
  'files.updateImportsOnMove': 'prompt', // when a file is renamed in the explorer, change the imports of it: 'prompt', 'always' or 'never'
  'editor.linkedEditing': true, // renaming an HTML, XML or JSX tag renames its partner
  'scm.diffDecorations': 'gutter', // 'gutter' marks changed lines in the margin (against what git has staged), 'none' turns it off
  'workbench.theme': 'dark', // 'dark', 'light', or 'system' to follow the computer
  'workbench.colorTheme': '', // the id of a colour theme; empty is the default of the mode
  'workbench.localHistory': true, // each save is kept, so an earlier version of a file can be brought back
  'workbench.startupEditor': 'welcomePage', // 'welcomePage' shows the Welcome card when no folder is open; 'none' shows nothing
  'files.autoSave': 'off', // 'off', 'afterDelay' or 'onFocusChange'
  'files.autoSaveDelay': 1000, // milliseconds after the last edit, for afterDelay
  'files.trimTrailingWhitespace': false, // on a save by hand
  'files.insertFinalNewline': false,
  'files.trimFinalNewlines': false,
  'files.eol': 'auto', // 'auto' (a file keeps its own), 'lf' or 'crlf' for a file with no line break yet
  'files.encoding': 'utf8', // used for a file that is not recognised as another encoding
  'files.associations': [], // "*.conf=ini": which language colours a file, by pattern
  'files.exclude': [], // patterns of files the explorer and search leave out, e.g. **/*.pyc
  'search.exclude': [], // more patterns that only search leaves out
  'explorer.sortOrder': 'default', // 'default' (folders first), 'mixed', 'filesFirst', 'type' or 'modified'
  'git.inlineBlame': true,
  'terminal.enabled': true,
  'debugger.enabled': true, // debug Node programs: breakpoints, stepping and values
  'debugger.adapters': [], // adapters for other languages: "python=python3 -m debugpy.adapter" (type = command and arguments; "tcp command" for an adapter that listens on a port, as "go=tcp dlv dap --listen=127.0.0.1:0"); Python and Go work without this
  'tasks.enabled': true, // run build, test and lint tasks found in the project, in a terminal
  'terminal.scrollback': 5000,
  'terminal.defaultProfile': '', // the name of a profile; empty is the system's shell
  'terminal.profiles': [], // "zsh=/bin/zsh" or "pwsh=pwsh -NoLogo": name, program and arguments
  'terminal.env': [], // "KEY=value" added to every terminal's environment
  'terminal.fontSize': 13,
  'terminal.fontFamily': '',
  'terminal.cursorStyle': 'block', // 'block', 'underline' or 'bar'
  'terminal.cursorBlinking': true,
  'terminal.copyOnSelection': false,
  'browser.allowedHosts': [], // empty: any site
  'security.requireTrust': true,
  'git.autofetch': false, // bring in what the remotes have every few minutes while the window is in front
  'git.autofetchPeriod': 180, // seconds
  'git.protectedBranches': ['main', 'master', 'release/*'], // pushed commits there cannot be rewritten
  'git.autolinks': [], // "ABC- https://tracker.example/browse/ABC-<num>"
  'ai.provider': '', // 'claude' or 'cursor'; empty is off
  'integrations.enabled': true, // pull requests from GitHub, GitLab and Bitbucket
  'integrations.hosts': [], // self-hosted servers, "git.example.com=github" or "gitlab.example.com=gitlab"; only policy or the person's settings, never the repository
  'languageServers.enabled': true,
  'languageServers.commands': [], // more servers: "py+pyi=pylsp" or "zig=zls --stdio" (extensions = command and arguments)
  'quality.enabled': true, // bugs, vulnerabilities and code smells found by reading the code
  'quality.autoStart': true, // analyze whenever a trusted folder opens (it never runs the project's code)
  'quality.minNewCoverage': 80, // the gate: share of new lines that tests must run
  'quality.maxNewDuplication': 3, // the gate: share of new lines that may be copies
  'quality.maxNewBugs': 0, // the gate: new bugs allowed
  'quality.maxNewVulnerabilities': 0, // the gate: new vulnerabilities allowed
  'quality.hotspotsReviewed': true, // the gate: every new hotspot must be reviewed
  'quality.newMaintainability': 'A', // the gate: the lowest maintainability rating allowed on new code
  'quality.maxFailingTests': 0, // the gate: failing tests allowed when results are known; -1 leaves it out
  'quality.maxFlakyTests': -1, // the gate: flaky tests allowed; -1 leaves it out
  'quality.requireFreshIntegration': false, // the gate: integration tests that were run must still match the code
  'quality.sharedDecisions': false, // keep decisions in .atelier/quality-decisions.json, in the repository
  'quality.requireComment': false, // a decision needs a comment
  'quality.allowAcceptedRisk': true, // false: a bug or vulnerability cannot be set aside as an accepted risk
  'quality.severities': [], // "rule-id=severity" to change how serious a rule is
  'quality.analyzeTests': true, // hold test code to the same rules as the rest, as SonarQube's automatic analysis does
  'quality.useSonarProperties': true, // follow sonar-project.properties, when the project has one, for what is source, test or excluded
  'quality.newCodeBase': '', // a git ref; empty uses where the branch left main, else uncommitted changes
  'quality.disabledRules': [], // rule ids to turn off
  'quality.exclude': [], // paths to leave out; ** crosses folders
  'tests.enabled': true, // live tests
  'tests.autoStart': false, // start live tests whenever a trusted folder opens
  'tests.runOnType': true, // otherwise only when a file is saved
  'tests.timeoutSeconds': 300, // per test file or Go package; a large package can need minutes
  'tests.goTags': [], // Go build tags; empty uses "unit" when the tests ask for it
  'tests.integrationTimeoutSeconds': 900, // per integration package or file, when run on request
  'tests.integrationTags': [], // Go build tags that mark integration tests; empty: integration, e2e, functional, acceptance, system
  'tests.integrationPatterns': [], // paths that mark integration tests; empty: integration/, e2e/, functional/, *.integration.*, …
  'quality.readCoverageReports': true, // use coverage files the project's own test run wrote
  'quality.coverageReports': [], // where they are; empty: sonar-project.properties, else common names
  'tests.exclude': [], // test or source paths to leave out; ** crosses folders
  'tests.retries': 0, // runs a test file that failed again, up to this many times; a test that then passes is reported as flaky
  'tests.readReports': true, // show JUnit reports the project's own test runs left behind
  'tests.reports': [], // where they are; empty: junit*.xml, TEST-*.xml, surefire-reports, test-results, …
  'kubernetes.enabled': true,
  'database.enabled': true,
  'mcp.enabled': true, // MCP servers, used directly: tools called by a person, with no model involved
  'mcp.allowedHosts': [], // MCP servers reached over HTTP may only be on these hosts (and their subdomains); empty allows any
  'mcp.timeoutSeconds': 60, // how long a tool call may take before it is given up on
  'diagrams.enabled': true, // Mermaid diagrams: the preview beside .mmd files, diagrams in Markdown, and the templates
  'diagrams.folder': 'docs/diagrams', // where a new diagram is made, inside the project; only the person's settings or policy, never the project
  'diagrams.theme': 'auto', // auto (follows the colour theme), default, dark, forest or neutral
  'wiki.enabled': true, // the project's wiki: Markdown pages in a folder, with a page tree, search and a decision log
  'wiki.folder': 'docs/wiki', // inside the project; only the person's settings or policy, never the project
  'agents.enabled': true, // the project's agents in one place: a roster, installed tools, and local project messages
  'parlament.enabled': true, // Parlament: chartered members debate a motion with the person's own AI tool, and the Clerk writes it up in the wiki
  'parlament.mix': false, // give different members different AI tools, when more than one is installed
  'parlament.concurrency': 3, // members asked at the same time
  'parlament.researchMinutes': 10, // how long the researcher may read the project before it is given up on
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
    // Windows indexers can briefly hold a newly written file without delete sharing.
    for (let retry = 0; ; retry++) {
      try { await fs.rename(temp, file); break; }
      catch (err) {
        if (process.platform !== 'win32' || retry >= 5 || !['EPERM','EBUSY','EACCES'].includes(err.code)) throw err;
        await new Promise(resolve => setTimeout(resolve, 15 * 2 ** retry));
      }
    }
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

// Settings are written by hand too, with comments and trailing commas, as in VS Code.
async function readJsonc(file, fallback) {
  try {
    return jsonc.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/**
 * What a settings file says: the values that apply, the names nothing reads and the values of the wrong kind.
 * @param {string} text
 */
function checkSettings(text) {
  let data;
  try {
    data = jsonc.parse(text);
  } catch (err) {
    return { error: err.message, ignored: [], invalid: [] };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { error: 'The file should hold one object, { ... }', ignored: [], invalid: [] };
  const ignored = [];
  const invalid = [];
  for (const [key, value] of Object.entries(data)) {
    if (!Object.hasOwn(DEFAULTS, key)) ignored.push(key);
    else if (!Object.hasOwn(clean({ [key]: value }), key)) invalid.push(key);
  }
  return { error: null, ignored, invalid };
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

// What a project may set for itself, as VS Code's workspace settings do: how files look and are saved. Nothing that
// runs a program, reads another file or reaches the network can come from a folder, so only these are taken.
const workspaceAllowed = (key) => key.startsWith('editor.') || key.startsWith('files.') || key === 'scm.diffDecorations';

/** The settings in a folder's .vscode/settings.json and .atelier/settings.json (the second wins), the allowed ones only. */
async function workspaceSettings(root) {
  const out = {};
  for (const rel of ['.vscode/settings.json', '.atelier/settings.json']) {
    const found = clean(await readJsonc(path.join(root, rel), {}));
    for (const [key, value] of Object.entries(found)) if (workspaceAllowed(key)) out[key] = value;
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
        policy = { 'terminal.enabled': false, 'languageServers.enabled': false, 'security.requireTrust': true, 'browser.allowedHosts': ['localhost', '127.0.0.1'], 'ai.provider': '', 'integrations.enabled': false, 'kubernetes.enabled': false, 'database.enabled': false, 'mcp.enabled': false, 'parlament.enabled': false, 'agents.enabled': false, 'tests.enabled': false, 'tasks.enabled': false, 'debugger.enabled': false };
      }
    }
    const user = clean(await readJsonc(file('settings.json'), {}));
    return { values: { ...DEFAULTS, ...user, ...policy }, locked: Object.keys(policy), policyError, defaults: DEFAULTS };
  }

  return {
    settings,
    // resets are names to remove from the file, so a setting goes back to its default rather than being pinned to it.
    async saveSettings(changes, resets = []) {
      const { locked } = await settings();
      const next = { ...clean(await readJsonc(file('settings.json'), {})), ...clean(changes) };
      for (const key of Array.isArray(resets) ? resets : []) delete next[key];
      for (const key of locked) delete next[key];
      await writeJson(file('settings.json'), next);
    },
    // Folders opened lately, newest first, for "open recent".
    async recent() {
      const list = await readJson(file('recent.json'), []);
      return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
    },
    async addRecent(folder) {
      const list = (await this.recent()).filter((x) => x !== folder);
      await writeJson(file('recent.json'), [folder, ...list].slice(0, 12));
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

module.exports = { createStore, adopt, writeAtomic, hostAllowed, checkSettings, clean, workspaceSettings, workspaceAllowed, DEFAULTS };
