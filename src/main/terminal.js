'use strict';
// Shell processes behind the terminal panel.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const pty = require('node-pty');

/** @type {Map<number, import('node-pty').IPty & { shellName?: string, flow: { buffer: string, timer: any, unacked: number } }>} */
const terms = new Map();
let nextId = 1;
const BATCH_MS = 8;
const BATCH_BYTES = 32 * 1024;
const HIGH_WATER = 256 * 1024; // sent to the window and not yet drawn
const LOW_WATER = 64 * 1024;

function sameDir(a, b) {
  const left = String(a ?? '').replace(/[\\/]+$/, '');
  const right = String(b ?? '').replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

/** Folders a desktop launch often misses, including Codex, which starts Atelier with a short PATH. */
function extraPathDirs() {
  const home = os.homedir();
  const dirs = [path.join(home, '.local', 'bin')];
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    dirs.push(path.join(process.env.ProgramFiles || 'C:/Program Files', 'Git', 'cmd'),
      path.join(local, 'Programs', 'Git', 'cmd'),path.join(local, 'cursor-agent'), path.join(home, 'AppData', 'Roaming', 'npm'));
  }
  return dirs.filter((dir) => fs.existsSync(dir));
}

// `npm start` adds variables that would leak into the shell (npm_config_prefix breaks nvm).
function cleanEnv() {
  /** @type {Record<string, string>} */
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.toUpperCase()==='PATH') { env.PATH=value; continue; }
    if (!/^(npm_|ELECTRON_|INIT_CWD$|NODE$)/.test(key)) env[key] = value;
  }
  const own = path.join(__dirname, '../..');
  const parts = (env.PATH ?? '').split(path.delimiter)
    .filter((p) => p && !p.startsWith(own) && !p.includes('node-gyp-bin'));
  for (const dir of extraPathDirs()) {
    if (!parts.some((part) => sameDir(part, dir))) parts.unshift(dir);
  }
  env.PATH = parts.join(path.delimiter);
  env.TERM_PROGRAM = 'atelier';
  env.COLORTERM = 'truecolor';
  return env;
}

function create(cwd, cols, rows, onData, onExit, program, extraEnv = {}) {
  const shell = process.platform === 'win32' ? 'powershell.exe' : process.env.SHELL || '/bin/bash';
  const proc = pty.spawn(program?.file ?? shell, program?.args ?? [], { name: 'xterm-256color', cwd: cwd ?? os.homedir(), cols, rows, env: { ...cleanEnv(), ...extraEnv } });
  const id = nextId++;
  const flow = { buffer: '', timer: null, unacked: 0 };
  terms.set(id, Object.assign(proc, { shellName: program?.file ?? shell, flow }));
  // Output goes to the window in batches, and the shell is paused while the window is far behind,
  // so a program printing without end cannot freeze the window.
  const flush = () => {
    clearTimeout(flow.timer);
    flow.timer = null;
    if (!flow.buffer) return;
    const chunk = flow.buffer;
    flow.buffer = '';
    flow.unacked += chunk.length;
    if (flow.unacked > HIGH_WATER) proc.pause();
    onData(id, chunk);
  };
  proc.onData((data) => {
    flow.buffer += data;
    if (flow.buffer.length >= BATCH_BYTES) flush();
    else flow.timer ??= setTimeout(flush, BATCH_MS);
  });
  proc.onExit(() => {
    flush();
    if (terms.delete(id)) onExit(id);
  });
  return { id, name: program?.title ?? path.basename(shell, '.exe') };
}

// The window says how much it has drawn; the shell goes on once it has caught up.
function ack(id, length) {
  const proc = terms.get(id);
  if (!proc) return;
  proc.flow.unacked = Math.max(0, proc.flow.unacked - length);
  if (proc.flow.unacked < LOW_WATER) proc.resume();
}

const write = (id, data) => terms.get(id)?.write(data);
const resize = (id, cols, rows) => {
  if (cols > 0 && rows > 0) terms.get(id)?.resize(cols, rows);
};

function kill(id) {
  const proc = terms.get(id);
  terms.delete(id);
  proc?.kill();
}

// A shell is busy when something other than the shell itself is in the foreground.
function busy(id) {
  const proc = terms.get(id);
  return !!proc && process.platform !== 'win32' && path.basename(proc.process) !== path.basename(proc.shellName);
}
const busyCount = () => [...terms.keys()].filter(busy).length;

const killAll = () => [...terms.keys()].forEach(kill);

module.exports = { has: id=>terms.has(id), create, ack, write, resize, kill, killAll, busy, busyCount, cleanEnv };
