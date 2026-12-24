'use strict';
// What can be run in a project: package scripts, make targets, the common Go and Rust commands and
// the team's own list in .atelier/tasks.json. Tasks are found by reading files. Nothing runs until a
// person picks one, and the page can only name a task, never send a command.
const fs = require('node:fs/promises');
const path = require('node:path');
const project = require('./project');
const jsonc = require('./jsonc');
const matchers = require('./matchers');

const FILE = '.atelier/tasks.json';
const VSCODE_FILE = '.vscode/tasks.json';
const MAX_PER_SOURCE = 100;
const GROUPS = new Set(['build', 'test', 'run', 'lint']);

const text = (root, rel) => project.read(root, rel).then((f) => f.text, () => null);
const has = (root, rel) => fs.lstat(path.join(root, rel)).then(() => true, () => false);

// Names that are safe to put after "npm run" without quoting.
const SAFE_NAME = /^[\w@][\w:.\-/@]{0,80}$/;

function groupOf(name) {
  if (/^(build|compile|dist|bundle|package)\b/.test(name)) return 'build';
  if (/^(test|e2e|spec|check|coverage|audit)\b/.test(name)) return 'test';
  if (/^(lint|format|fmt|prettier|eslint)\b/.test(name)) return 'lint';
  if (/^(start|dev|serve|watch|run)\b/.test(name)) return 'run';
  return '';
}

async function packageManager(root) {
  for (const [file, name] of [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lockb', 'bun'], ['bun.lock', 'bun']]) {
    if (await has(root, file)) return name;
  }
  return 'npm';
}

async function fromPackage(root) {
  const source = await text(root, 'package.json');
  if (!source) return [];
  let scripts;
  try {
    scripts = JSON.parse(source).scripts;
  } catch {
    return [];
  }
  if (!scripts || typeof scripts !== 'object') return [];
  const pm = await packageManager(root);
  return Object.keys(scripts)
    .filter((name) => typeof scripts[name] === 'string' && SAFE_NAME.test(name))
    // pretest and posttest run by themselves around test.
    .filter((name) => !(/^pre/.test(name) && name.slice(3) in scripts) && !(/^post/.test(name) && name.slice(4) in scripts))
    .slice(0, MAX_PER_SOURCE)
    .map((name) => ({ source: pm, label: name, command: `${pm} run ${name}`, group: groupOf(name) }));
}

async function fromMake(root) {
  let source = null;
  for (const name of ['Makefile', 'makefile', 'GNUmakefile']) source ??= await text(root, name);
  if (!source) return [];
  const targets = new Set();
  for (const m of source.matchAll(/^([A-Za-z0-9_][A-Za-z0-9_.-]*)[ \t]*:(?![=:])/gm)) targets.add(m[1]);
  return [...targets].slice(0, MAX_PER_SOURCE).map((name) => ({ source: 'make', label: name, command: `make ${name}`, group: groupOf(name) }));
}

async function fromToolchains(root) {
  const found = [];
  if (await has(root, 'go.mod')) {
    found.push({ source: 'go', label: 'build', command: 'go build ./...', group: 'build' },
      { source: 'go', label: 'test', command: 'go test ./...', group: 'test' },
      { source: 'go', label: 'vet', command: 'go vet ./...', group: 'lint' });
  }
  if (await has(root, 'Cargo.toml')) {
    found.push({ source: 'cargo', label: 'build', command: 'cargo build', group: 'build' },
      { source: 'cargo', label: 'test', command: 'cargo test', group: 'test' },
      { source: 'cargo', label: 'clippy', command: 'cargo clippy', group: 'lint' });
  }
  return found;
}

/** The team's own list. Anything that is not a plain task is left out and reported. */
async function fromFile(root, problems) {
  const source = await text(root, FILE);
  if (source === null) return [];
  let list;
  try {
    list = JSON.parse(source).tasks;
  } catch {
    problems.push(`${FILE} is not valid JSON`);
    return [];
  }
  if (!Array.isArray(list)) {
    problems.push(`${FILE} needs a "tasks" list`);
    return [];
  }
  const out = [];
  for (const [i, t] of list.slice(0, MAX_PER_SOURCE).entries()) {
    const label = typeof t?.label === 'string' ? t.label.trim().slice(0, 100) : '';
    const command = typeof t?.command === 'string' ? t.command.trim() : '';
    if (!label || !command || command.length > 2000 || /[\0]/.test(command)) {
      problems.push(`${FILE}: task ${i + 1} needs a label and a command`);
      continue;
    }
    let cwd = '';
    if (t.cwd !== undefined) {
      const rel = typeof t.cwd === 'string' ? path.posix.normalize(t.cwd.replaceAll('\\', '/')) : null;
      if (rel === null || rel.startsWith('..') || path.posix.isAbsolute(rel)) {
        problems.push(`${FILE}: "${label}" has a folder outside the project`);
        continue;
      }
      cwd = rel === '.' ? '' : rel;
    }
    out.push({ source: 'team', label, command, cwd, group: GROUPS.has(t.group) ? t.group : groupOf(label.toLowerCase()) });
  }
  return out;
}

const LABEL = /^[^\0\r\n]{1,100}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** An argument as written in tasks.json: text, or { value } with a quoting. */
const argOf = (a) => (typeof a === 'string' ? a : typeof a?.value === 'string' ? a.value : null);

/** Tasks written as VS Code writes them, in .vscode/tasks.json: shell and process tasks, npm scripts, groups, dependencies, matchers. */
async function fromVscode(root, problems) {
  const source = await text(root, VSCODE_FILE);
  if (source === null) return [];
  let data;
  try {
    data = jsonc.parse(source);
  } catch (err) {
    problems.push(`${VSCODE_FILE} is not valid: ${String(err.message).split('\n')[0]}`);
    return [];
  }
  if (!Array.isArray(data?.tasks)) {
    if (data?.tasks !== undefined || data?.command) problems.push(`${VSCODE_FILE} needs a "tasks" list (version 2.0.0)`);
    return [];
  }
  const pm = await packageManager(root);
  const out = [];
  for (const [i, t] of data.tasks.slice(0, MAX_PER_SOURCE).entries()) {
    const type = t?.type ?? 'shell';
    const label = typeof t?.label === 'string' ? t.label.trim() : type === 'npm' && typeof t?.script === 'string' ? `npm: ${t.script}` : '';
    const where = `${VSCODE_FILE}: ${label ? `"${label}"` : `task ${i + 1}`}`;
    if (!LABEL.test(label)) { problems.push(`${where} needs a label`); continue; }
    const options = t.options && typeof t.options === 'object' ? t.options : {};
    let command;
    let args = [];
    if (type === 'npm') {
      if (typeof t.script !== 'string' || !SAFE_NAME.test(t.script)) { problems.push(`${where} needs a "script" that is the name of a package script`); continue; }
      command = `${pm} run ${t.script}`;
    } else if (type === 'shell' || type === 'process') {
      command = typeof t.command === 'string' ? t.command.trim() : '';
      args = Array.isArray(t.args) ? t.args.slice(0, 100).map(argOf) : [];
      if (!command || command.length > 2000 || /\0/.test(command) || args.includes(null) || args.some((a) => a.length > 2000 || /\0/.test(a))) { problems.push(`${where} needs a command (and arguments that are text)`); continue; }
    } else {
      problems.push(`${where} is of type "${type}", which is not supported (shell, process and npm tasks are)`);
      continue;
    }
    const env = {};
    for (const [k, v] of Object.entries(options.env && typeof options.env === 'object' ? options.env : {}).slice(0, 100)) if (ENV_NAME.test(k) && typeof v === 'string' && v.length <= 5000) env[k] = v;
    const kind = typeof t.group === 'string' ? t.group : typeof t.group?.kind === 'string' ? t.group.kind : '';
    const dependsOn = (typeof t.dependsOn === 'string' ? [t.dependsOn] : Array.isArray(t.dependsOn) ? t.dependsOn : []).map((d) => (typeof d === 'string' ? d : d?.task)).filter((d) => typeof d === 'string').slice(0, 20);
    const path = type === 'npm' && typeof t.path === 'string' ? t.path : '';
    out.push({
      source: 'vscode',
      label,
      type: type === 'npm' ? 'shell' : type,
      command,
      args,
      cwd: typeof options.cwd === 'string' ? options.cwd : path,
      env,
      group: GROUPS.has(kind) ? kind : groupOf(label.toLowerCase()),
      isDefault: typeof t.group === 'object' && t.group?.isDefault === true,
      dependsOn,
      matchers: matchers.resolve(t.problemMatcher, where, problems),
      isBackground: t.isBackground === true,
    });
  }
  return out;
}

// What a task's text may use, as in VS Code: the folder and the file in front.
function variables({ root, file }) {
  const base = path.basename(file);
  return {
    workspaceFolder: root,
    workspaceFolderBasename: path.basename(root),
    cwd: root,
    file: file ? path.join(root, file) : '',
    relativeFile: file,
    fileBasename: base,
    fileBasenameNoExtension: path.basename(file, path.extname(file)),
    fileDirname: file ? path.dirname(path.join(root, file)) : '',
    relativeFileDirname: file ? path.dirname(file) : '',
    fileExtname: path.extname(file),
    pathSeparator: path.sep,
  };
}

/** Fills in ${...} in a text; what is not known (${input:...}, ${command:...}) is an error, not left in the command. */
function expand(textIn, ctx) {
  const vars = variables(ctx);
  return textIn.replace(/\$\{([^}]*)\}/g, (_all, name) => {
    if (name.startsWith('env:')) return process.env[name.slice(4)] ?? '';
    if (!(name in vars)) throw new Error(`\${${name}} is not supported in tasks`);
    if (/^(file|relativeFile|fileBasename|fileBasenameNoExtension|fileDirname|relativeFileDirname|fileExtname)$/.test(name) && !ctx.file) throw new Error(`\${${name}} needs a file open in an editor`);
    return vars[name];
  });
}

/** One word for a POSIX shell (or a PowerShell/cmd one on Windows), quoted only when it has to be. */
function quote(word) {
  if (/^[\w@%+=:,./-]+$/.test(word)) return word;
  return process.platform === 'win32' ? `"${word.replace(/"/g, '\\"')}"` : `'${word.replace(/'/g, "'\\''")}'`;
}

/**
 * What to type in a terminal to run a task: the tasks it depends on first (in order, each stopping the rest if it fails),
 * with their variables filled in and their matchers. A task found in a package or Makefile is just its command.
 * @param {any[]} all every task found
 * @param {any} task the one to run
 * @param {{ root: string, file?: string }} ctx the folder, and the file in front relative to it
 * @returns {Promise<{ cwd: string, command: string, matchers: any[], steps: string[] }>}
 */
async function plan(all, task, ctx) {
  const order = [];
  const visit = (t, stack) => {
    if (stack.includes(t)) throw new Error(`Tasks depend on each other: ${[...stack, t].map((x) => x.label).join(' → ')}`);
    if (stack.length >= 10) throw new Error('Tasks depend on each other too deeply');
    for (const name of t.dependsOn ?? []) {
      const dep = all.find((x) => x.label === name && x.source === t.source) ?? all.find((x) => x.label === name);
      if (!dep) throw new Error(`"${t.label}" depends on "${name}", which is not a task`);
      visit(dep, [...stack, t]);
    }
    if (!order.includes(t)) order.push(t);
  };
  visit(task, []);
  const base = ctx.file ? ctx : { ...ctx, file: '' };
  const segments = [];
  for (const t of order) {
    const rel = t.cwd ? expand(t.cwd, base) : '';
    const abs = path.resolve(ctx.root, rel || '.');
    const dir = await project.resolve(ctx.root, abs).catch((err) => { throw new Error(/outside/.test(err.message) ? `"${t.label}" runs in a folder outside the project: ${t.cwd}` : `"${t.label}" runs in a folder that does not exist: ${t.cwd}`); });
    const words = [t.type === 'process' ? quote(expand(t.command, base)) : expand(t.command, base), ...(t.args ?? []).map((a) => quote(expand(a, base)))];
    const env = Object.entries(t.env ?? {}).map(([k, v]) => `export ${k}=${quote(expand(v, base))}`);
    segments.push({ dir, line: [...(process.platform === 'win32' ? [] : env), words.join(' ')].join(' && ') });
  }
  const sameDir = segments.every((s) => s.dir === segments[0].dir);
  const join = process.platform === 'win32' ? '; ' : ' && ';
  const command = segments.map((s) => (sameDir ? s.line : `cd ${quote(s.dir)}${join}${s.line}`)).join(join);
  // A matcher's own folder is made relative to the project, which is what the page's paths are.
  const fill = (m) => {
    if (!m.file.base) return m;
    const abs = path.resolve(ctx.root, expand(m.file.base, base));
    const relative = path.relative(ctx.root, abs).split(path.sep).join('/');
    return { ...m, file: { ...m.file, base: relative.startsWith('..') ? '' : relative } };
  };
  const all2 = order.flatMap((t) => t.matchers ?? []).map(fill);
  const unique = [...new Map(all2.map((m) => [JSON.stringify(m), m])).values()];
  return { cwd: sameDir ? segments[0].dir : ctx.root, command, matchers: unique, steps: order.map((t) => t.label) };
}

/**
 * Everything runnable, team tasks first. `id` names a task for running; it is what the page sends back.
 * @param {string} root
 * @returns {Promise<{ tasks: { id: string, source: string, label: string, command: string, cwd: string, group: string, isDefault: boolean, dependsOn: string[], type?: string, args?: string[], env?: Record<string, string>, matchers?: any[], isBackground?: boolean }[], problems: string[] }>}
 */
async function discover(root) {
  const problems = [];
  /** @type {any[]} */
  const all = [...(await fromVscode(root, problems)), ...(await fromFile(root, problems)), ...(await fromPackage(root)), ...(await fromMake(root)), ...(await fromToolchains(root))];
  const seen = new Set();
  const tasks = [];
  for (const t of all) {
    const id = `${t.source}:${t.label}`;
    if (seen.has(id)) continue;
    seen.add(id);
    tasks.push({ id, source: t.source, label: t.label, command: t.command, cwd: t.cwd ?? '', group: t.group, isDefault: !!t.isDefault, dependsOn: t.dependsOn ?? [], ...(t.source === 'vscode' ? { type: t.type, args: t.args, env: t.env, matchers: t.matchers, isBackground: t.isBackground } : {}) });
  }
  return { tasks, problems };
}

/** A starting .vscode/tasks.json, made when there is none; returns its path. */
async function ensure(root) {
  await fs.mkdir(path.join(root, '.vscode'), { recursive: true });
  await project.resolve(root, '.vscode');
  await fs.writeFile(path.join(root, VSCODE_FILE), TEMPLATE, { flag: 'wx' }).catch((err) => { if (err.code !== 'EEXIST') throw err; });
  return VSCODE_FILE;
}

const TEMPLATE = `{
\t// Tasks, as in VS Code. Run one with "Tasks: Run a build, test or lint task"; Ctrl+Shift+B runs the default build task.
\t"version": "2.0.0",
\t"tasks": [
\t\t{
\t\t\t"label": "Build",
\t\t\t"type": "shell",
\t\t\t"command": "npm run build",
\t\t\t"group": { "kind": "build", "isDefault": true },
\t\t\t// Lines the task prints that look like these become entries in the Problems view.
\t\t\t"problemMatcher": ["$tsc"]
\t\t},
\t\t{
\t\t\t"label": "Test",
\t\t\t"type": "shell",
\t\t\t"command": "npm test",
\t\t\t"group": { "kind": "test", "isDefault": true },
\t\t\t"dependsOn": ["Build"]
\t\t}
\t]
}
`;

/** What the page is told about a task: enough to list and choose it, never what is run. */
const publicOf = (t) => ({ id: t.id, source: t.source, label: t.label, command: t.args?.length ? `${t.command} ${t.args.join(' ')}` : t.command, cwd: t.cwd, group: t.group, isDefault: t.isDefault, dependsOn: t.dependsOn, background: !!t.isBackground });

module.exports = { discover, plan, ensure, publicOf, expand, quote, FILE, VSCODE_FILE, TEMPLATE };
