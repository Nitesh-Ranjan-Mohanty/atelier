'use strict';
// Shell processes behind the terminal panel.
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

// `npm start` adds variables that would leak into the shell (npm_config_prefix breaks nvm).
function cleanEnv() {
  /** @type {Record<string, string>} */
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^(npm_|ELECTRON_|INIT_CWD$|NODE$)/.test(key)) env[key] = value;
  }
  const own = path.join(__dirname, '../..');
  env.PATH = (env.PATH ?? '').split(path.delimiter)
    .filter((p) => !p.startsWith(own) && !p.includes('node-gyp-bin')).join(path.delimiter);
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

module.exports = { create, ack, write, resize, kill, killAll, busy, busyCount };
