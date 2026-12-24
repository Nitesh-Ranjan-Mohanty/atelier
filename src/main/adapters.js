'use strict';
// Which debug adapter runs for a kind of program: the built-in ones for Python and Go, and the ones the settings add
// ("type=command and arguments", like the language servers; "type=tcp command arguments" for one that listens on a port). Only these, from the settings, ever start: a project's
// launch.json can choose among them but cannot name a program of its own to run as an adapter.

const WINDOWS = process.platform === 'win32';

const BUILTIN = {
  python: { command: WINDOWS ? 'python' : 'python3', args: ['-m', 'debugpy.adapter'], hint: 'Install it with: python3 -m pip install debugpy', defaults: { console: 'internalConsole', justMyCode: true } },
  go: { command: 'dlv', args: ['dap', '--listen=127.0.0.1:0'], transport: 'tcp', hint: 'Install Delve with: go install github.com/go-delve/delve/cmd/dlv@latest', defaults: { mode: 'debug' } },
};
BUILTIN.debugpy = BUILTIN.python;

// The kind of program a file is, when it is run without a configuration.
const BY_EXTENSION = { '.py': 'python', '.go': 'go' };

/** Splits a command line the way the settings write one: words, with "double" or 'single' quotes keeping spaces in a word. */
function words(text) {
  const out = [];
  for (const m of text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

/**
 * @param {unknown} setting the `debugger.adapters` list
 * @returns {Map<string, { command: string, args: string[], hint?: string, defaults?: Record<string, unknown> }>}
 */
function adaptersFrom(setting) {
  const map = new Map(Object.entries(BUILTIN));
  for (const entry of Array.isArray(setting) ? setting : []) {
    const m = /^\s*([A-Za-z][\w.-]{0,40})\s*=\s*(.+?)\s*$/.exec(String(entry));
    if (!m) continue;
    let [command, ...args] = words(m[2]);
    // "tcp" first: the adapter listens on a port (and says which) rather than using its input and output.
    const tcp = command === 'tcp' && args.length > 0;
    if (tcp) [command, ...args] = args;
    if (command) map.set(m[1], { command, args, ...(tcp ? { transport: 'tcp' } : {}), hint: 'It is set in the debugger.adapters setting.', defaults: BUILTIN[m[1]]?.defaults });
  }
  return map;
}

const typeOfFile = (file) => BY_EXTENSION[/\.[^./\\]+$/.exec(String(file))?.[0]?.toLowerCase() ?? ''] ?? null;

module.exports = { adaptersFrom, typeOfFile, words, BUILTIN, BY_EXTENSION };
