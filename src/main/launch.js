'use strict';
// Debug configurations in .vscode/launch.json, the part of VS Code's format that fits Node programs: a name, a program
// to run (or a port to attach to), arguments, a folder, variables for the environment, the program that runs it and
// what to leave out when stepping. Variables such as ${workspaceFolder} and ${file} are filled in when it is used.
const fs = require('node:fs/promises');
const path = require('node:path');
const jsonc = require('./jsonc');
const project = require('./project');

const FILE = '.vscode/launch.json';
const TYPES = new Set(['node', 'pwa-node']);
// What an adapter is given besides what every configuration has: the rest of the configuration, cut down to plain data.
const STANDARD = new Set(['name', 'type', 'request', 'program', 'args', 'cwd', 'env', 'stopOnEntry']);
function plain(value, depth = 0) {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') return value.length <= 4000 ? value : undefined;
  if (depth >= 4) return undefined;
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => plain(v, depth + 1)).filter((v) => v !== undefined);
  if (typeof value === 'object') return Object.fromEntries(Object.entries(value).slice(0, 100).map(([k, v]) => [k, plain(v, depth + 1)]).filter(([k, v]) => v !== undefined && k !== '__proto__'));
  return undefined;
}

const strings = (list, max = 50) => (Array.isArray(list) ? list.filter((s) => typeof s === 'string' && s.length <= 2000).slice(0, max) : []);

/**
 * The configurations a launch.json holds, checked: [{ name, request, ... }], and what was wrong with the others.
 * @param {string} text
 */
function parse(text, others = new Set()) {
  let data;
  try {
    data = jsonc.parse(text);
  } catch (err) {
    return { configurations: [], problems: [`launch.json is not valid: ${String(err.message).split('\n')[0]}`] };
  }
  const problems = [];
  const configurations = [];
  for (const [i, c] of (Array.isArray(data?.configurations) ? data.configurations : []).entries()) {
    const where = `Configuration ${i + 1}${typeof c?.name === 'string' ? ` (${c.name})` : ''}`;
    if (!c || typeof c !== 'object' || typeof c.name !== 'string' || !c.name.trim()) { problems.push(`${where} has no name`); continue; }
    if (others.has(c.type)) {
      // Another language, through its debug adapter: the usual parts, and the rest passed on to the adapter as it is.
      if (c.request !== 'launch' && c.request !== 'attach') { problems.push(`${where}: request should be "launch" or "attach"`); continue; }
      const env = c.env && typeof c.env === 'object' && !Array.isArray(c.env) ? Object.fromEntries(Object.entries(c.env).filter(([k, v]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === 'string')) : {};
      configurations.push({
        name: c.name.trim(), request: c.request, type: c.type, program: typeof c.program === 'string' ? c.program : c.request === 'launch' ? '${file}' : '',
        args: strings(c.args), cwd: typeof c.cwd === 'string' ? c.cwd : '', env, stopOnEntry: c.stopOnEntry === true,
        extra: plain(Object.fromEntries(Object.entries(c).filter(([k]) => !STANDARD.has(k)))),
      });
      continue;
    }
    if (!TYPES.has(c.type)) { problems.push(`${where} is of type "${c.type}"; node is supported, and so is any type with a debug adapter in the debugger.adapters setting`); continue; }
    if (c.request === 'attach') {
      const port = Number(c.port ?? 9229);
      if (!Number.isInteger(port) || port < 1 || port > 65535) { problems.push(`${where} has no valid port`); continue; }
      configurations.push({ name: c.name.trim(), request: 'attach', type: 'node', port });
      continue;
    }
    if (c.request !== 'launch') { problems.push(`${where}: request should be "launch" or "attach"`); continue; }
    const env = c.env && typeof c.env === 'object' && !Array.isArray(c.env) ? Object.fromEntries(Object.entries(c.env).filter(([k, v]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === 'string')) : {};
    configurations.push({
      name: c.name.trim(),
      request: 'launch',
      type: 'node',
      program: typeof c.program === 'string' ? c.program : '${file}',
      args: strings(c.args),
      cwd: typeof c.cwd === 'string' ? c.cwd : '',
      env,
      runtimeExecutable: typeof c.runtimeExecutable === 'string' ? c.runtimeExecutable : '',
      runtimeArgs: strings(c.runtimeArgs, 20),
      stopOnEntry: c.stopOnEntry === true,
      skipFiles: strings(c.skipFiles, 20),
    });
  }
  return { configurations, problems };
}

/**
 * Fills in the variables of a configuration, and keeps every path inside the folder.
 * @param {ReturnType<typeof parse>['configurations'][number]} config
 * @param {{ root: string, file?: string }} where file is the file in front, relative to the folder
 */
function resolve(config, { root, file = '' }) {
  const vars = {
    workspaceFolder: root,
    workspaceFolderBasename: path.basename(root),
    file: file ? path.join(root, file) : '',
    relativeFile: file,
    fileBasename: path.basename(file),
    fileBasenameNoExtension: path.basename(file, path.extname(file)),
    fileDirname: file ? path.dirname(path.join(root, file)) : '',
    fileExtname: path.extname(file),
    pathSeparator: path.sep,
  };
  const fill = (text) => text.replace(/\$\{(\w+)\}/g, (all, name) => (name in vars ? vars[name] : all)).replace(/\$\{env:(\w+)\}/g, (_a, name) => process.env[name] ?? '');
  const fillAll = (value) => (typeof value === 'string' ? fill(value) : Array.isArray(value) ? value.map(fillAll) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillAll(v)])) : value);
  if (config.request === 'attach') return config.extra ? { ...config, extra: fillAll(config.extra) } : config;
  const inside = (p) => {
    const full = path.resolve(root, p);
    if (full !== root && !full.startsWith(root + path.sep)) throw new Error(`${p} is outside the opened folder`);
    return path.relative(root, full) || '.';
  };
  if (!config.program || /\$\{file\}/.test(config.program) && !file) throw new Error('Open the file to debug first (this configuration runs the file in front)');
  return {
    ...config,
    program: inside(fill(config.program)),
    args: config.args.map(fill),
    cwd: config.cwd ? inside(fill(config.cwd)) : '',
    env: Object.fromEntries(Object.entries(config.env).map(([k, v]) => [k, fill(v)])),
    ...(config.runtimeArgs ? { runtimeArgs: config.runtimeArgs.map(fill) } : {}),
    ...(config.runtimeExecutable !== undefined ? { runtimeExecutable: config.runtimeExecutable ? fill(config.runtimeExecutable) : '' } : {}),
    ...(config.extra ? { extra: fillAll(config.extra) } : {}),
  };
}

/**
 * What the debugger steps over: Node's own code and installed packages always, and the globs a configuration lists
 * ("<node_internals>/**" is Node's own code). Each becomes a pattern for the inspector, matched against a script's address.
 * @param {unknown} skipFiles
 * @returns {string[]}
 */
function skipPatterns(skipFiles) {
  const out = ['^node:', '/node_modules/'];
  for (const glob of strings(skipFiles, 20)) {
    if (glob.startsWith('<node_internals>')) continue;
    const pattern = glob.replace(/\\/g, '/').split(/(\*\*\/|\*\*|\*|\?)/).map((part) => {
      if (part === '**/') return '(?:.*/)?';
      if (part === '**') return '.*';
      if (part === '*') return '[^/]*';
      if (part === '?') return '[^/]';
      return part.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }).join('');
    if (pattern.length <= 500) out.push(pattern);
  }
  return out;
}

async function read(root, others) {
  try {
    return parse(await fs.readFile(path.join(root, FILE), 'utf8'), others);
  } catch (err) {
    return err.code === 'ENOENT' ? { configurations: [], problems: [] } : { configurations: [], problems: [`launch.json: ${String(err.message).split('\n')[0]}`] };
  }
}

const TEMPLATE = `{
\t// Ways to start debugging, as in VS Code. F5 uses the one chosen with "Debug: Select configuration and start".
\t"version": "0.2.0",
\t"configurations": [
\t\t{
\t\t\t"name": "Run the file in front",
\t\t\t"type": "node",
\t\t\t"request": "launch",
\t\t\t"program": "\${file}"
\t\t},
\t\t{
\t\t\t"name": "Attach to a program started with --inspect",
\t\t\t"type": "node",
\t\t\t"request": "attach",
\t\t\t"port": 9229
\t\t}
\t]
}
`;

/** Makes .vscode/launch.json with a starting set of configurations when there is none; returns where it is. */
async function ensure(root) {
  await fs.mkdir(path.join(root, '.vscode'), { recursive: true });
  await project.resolve(root, '.vscode'); // a link to somewhere else is refused
  await fs.writeFile(path.join(root, FILE), TEMPLATE, { flag: 'wx' }).catch((err) => { if (err.code !== 'EEXIST') throw err; });
  return FILE;
}

module.exports = { parse, resolve, read, ensure, skipPatterns, FILE, TEMPLATE };
