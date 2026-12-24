'use strict';
// The shells a terminal can start: the ones the system lists, and the person's own profiles
// (terminal.profiles, "name=command args"). A page asks for one by name; it never sends a program to run.
const fs = require('node:fs');
const path = require('node:path');

/** "zsh=/bin/zsh", "pwsh=pwsh -NoLogo" or "bash login=/bin/bash -l" as { name, file, args }; null if it is not one. */
function parseProfile(entry) {
  const text = String(entry ?? '');
  const cut = text.indexOf('=');
  if (cut < 1) return null;
  const name = text.slice(0, cut).trim();
  const parts = text.slice(cut + 1).trim().match(/"[^"]*"|'[^']*'|\S+/g)?.map((p) => p.replace(/^(["'])(.*)\1$/, '$2')) ?? [];
  if (!name || !parts.length) return null;
  return { name, file: parts[0], args: parts.slice(1) };
}

/** The shells in /etc/shells (or the usual places on Windows) that exist, by short name. */
function detect({ platform = process.platform, read = (f) => fs.readFileSync(f, 'utf8'), exists = (f) => fs.existsSync(f), env = process.env } = {}) {
  const found = [];
  const p = platform === 'win32' ? path.win32 : path;
  const add = (file, args = []) => {
    const name = p.basename(file, p.extname(file));
    if (!found.some((s) => s.name === name)) found.push({ name, file, args });
  };
  if (platform === 'win32') {
    const root = env.SystemRoot ?? 'C:\\Windows';
    /** @type {[string, string[]][]} */
    const candidates = [[`${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`, []], [`${root}\\System32\\cmd.exe`, []], ['C:\\Program Files\\PowerShell\\7\\pwsh.exe', []], ['C:\\Program Files\\Git\\bin\\bash.exe', ['--login']]];
    for (const [file, args] of candidates) if (exists(file)) add(file, args);
    return found;
  }
  let text = '';
  try { text = read('/etc/shells'); } catch { /* no list: the login shell below is still offered */ }
  for (const line of text.split('\n')) {
    const file = line.trim();
    if (file && !file.startsWith('#') && file.startsWith('/') && exists(file)) add(file);
  }
  if (env.SHELL && exists(env.SHELL)) add(env.SHELL);
  return found;
}

/**
 * The profile for a name, from the person's own profiles first and then the shells found; null when the name is
 * empty or unknown (the system's own shell is used).
 * @param {string} name
 * @param {string[]} own the terminal.profiles setting
 * @param {{ name: string, file: string, args: string[] }[]} shells what detect() found
 */
function pick(name, own, shells) {
  if (!name) return null;
  const mine = (own ?? []).map(parseProfile).filter(Boolean);
  return mine.find((p) => p.name === name) ?? shells.find((s) => s.name === name) ?? null;
}

/** "KEY=value" lines as an object; names must be plain identifiers. */
function parseEnv(list) {
  const out = {};
  for (const entry of list ?? []) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(String(entry));
    if (m) out[m[1]] = m[2];
  }
  return out;
}

module.exports = { parseProfile, detect, pick, parseEnv };
