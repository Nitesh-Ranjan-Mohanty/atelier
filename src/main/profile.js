'use strict';
// Taking settings to another computer, in place of VS Code's Settings Sync (which is an account service
// run by Microsoft or GitHub): the settings, keyboard shortcuts and snippets as one file, which can be put in
// any synced folder. Only what the person wrote is in it, and reading one back checks everything.
const jsonc = require('./jsonc');

const FORMAT = 'atelier-profile';
const SNIPPET_NAME = /^[\w.-]+\.(?:json|code-snippets)$/;
const MAX_SNIPPET = 512 * 1024;

/**
 * @param {{ settings: Record<string, any>, keybindings: unknown[], snippets: Record<string, string>, app?: string }} parts
 */
function bundle({ settings, keybindings, snippets, app = '' }) {
  return JSON.stringify({ format: FORMAT, version: 1, app, created: new Date().toISOString(), settings, keybindings, snippets }, null, 2);
}

/**
 * What a profile file holds, checked. A part that is wrong is left out and said so; nothing is trusted
 * for its shape.
 * @param {string} text
 * @param {(values: any) => Record<string, any>} clean keeps the settings that exist, of the right kind
 * @returns {{ settings: Record<string, any>, keybindings: { key: string, command: string, when?: string }[], snippets: Record<string, string>, problems: string[] }}
 */
function read(text, clean) {
  const problems = [];
  let data;
  try {
    data = jsonc.parse(text);
  } catch (err) {
    throw new Error(`Not a settings file: ${err.message.split('\n')[0]}`);
  }
  if (!data || data.format !== FORMAT) throw new Error('Not an Atelier settings file');
  if (data.version !== 1) throw new Error(`This file is version ${data.version}, which this app cannot read`);

  const settings = data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings) ? clean(data.settings) : {};
  const given = data.settings && typeof data.settings === 'object' ? Object.keys(data.settings).length : 0;
  if (given > Object.keys(settings).length) problems.push(`${given - Object.keys(settings).length} settings were not taken (unknown, or the wrong kind of value)`);

  const keybindings = [];
  for (const e of Array.isArray(data.keybindings) ? data.keybindings : []) {
    if (e && typeof e.key === 'string' && typeof e.command === 'string' && (e.when === undefined || typeof e.when === 'string')) keybindings.push({ key: e.key, command: e.command, ...(e.when ? { when: e.when } : {}) });
    else problems.push('A shortcut in the file was not understood and was left out');
  }

  /** @type {Record<string, string>} */
  const snippets = {};
  if (data.snippets && typeof data.snippets === 'object') {
    for (const [name, body] of Object.entries(data.snippets)) {
      if (SNIPPET_NAME.test(name) && typeof body === 'string' && body.length <= MAX_SNIPPET) snippets[name] = body;
      else problems.push(`The snippet file "${String(name).slice(0, 40)}" was left out`);
    }
  }
  return { settings, keybindings, snippets, problems };
}

module.exports = { bundle, read, FORMAT, SNIPPET_NAME };
