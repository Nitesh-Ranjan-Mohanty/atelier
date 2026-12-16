'use strict';
// Shell processes behind the terminal panel.
const os = require('node:os');
const path = require('node:path');
const pty = require('node-pty');

const terms = new Map();
let nextId = 1;

// `npm start` adds variables that would leak into the shell (npm_config_prefix breaks nvm).
function cleanEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^(npm_|ELECTRON_|INIT_CWD$|NODE$)/.test(key)) env[key] = value;
  }
  const own = path.join(__dirname, '../..');
  env.PATH = (env.PATH ?? '').split(path.delimiter)
    .filter((p) => !p.startsWith(own) && !p.includes('node-gyp-bin')).join(path.delimiter);
  env.TERM_PROGRAM = 'canvas-editor';
  env.COLORTERM = 'truecolor';
  return env;
}

function create(cwd, cols, rows, onData, onExit) {
  const shell = process.platform === 'win32' ? 'powershell.exe' : process.env.SHELL || '/bin/bash';
  const proc = pty.spawn(shell, [], { name: 'xterm-256color', cwd: cwd ?? os.homedir(), cols, rows, env: cleanEnv() });
  const id = nextId++;
  terms.set(id, proc);
  proc.onData((data) => onData(id, data));
  proc.onExit(() => {
    if (terms.delete(id)) onExit(id);
  });
  return { id, name: path.basename(shell, '.exe') };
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

const killAll = () => [...terms.keys()].forEach(kill);

module.exports = { create, write, resize, kill, killAll };
