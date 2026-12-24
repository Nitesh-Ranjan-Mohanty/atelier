'use strict';
// Snippets the person wrote, in the files VS Code uses: `<language>.json` and `*.code-snippets` in the
// user's snippets folder, and `*.code-snippets` in a project's `.vscode` (or `.atelier/snippets`) folder.
// This only reads and sorts them; the editor turns a body into text and decides where it applies.
const fs = require('node:fs/promises');
const path = require('node:path');
const jsonc = require('./jsonc');

const MAX_FILE = 512 * 1024;
const MAX_SNIPPETS = 2000;

/**
 * @param {string} text the file
 * @param {{ language?: string, source: string, file: string }} where language is set for a `<language>.json` file
 * @returns {{ name: string, prefixes: string[], body: string, description: string, scope: string[] | null, source: string, file: string }[]}
 */
function parse(text, { language, source, file }) {
  let data;
  try {
    data = jsonc.parse(text);
  } catch {
    return [];
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return [];
  const out = [];
  for (const [name, entry] of Object.entries(data)) {
    if (!entry || typeof entry !== 'object') continue;
    const body = Array.isArray(entry.body) ? entry.body.map(String).join('\n') : typeof entry.body === 'string' ? entry.body : null;
    const prefixes = (Array.isArray(entry.prefix) ? entry.prefix : [entry.prefix]).filter((p) => typeof p === 'string' && p.trim()).map((p) => p.trim());
    if (body === null || !prefixes.length) continue;
    // In a language's own file the language is the file's; elsewhere an entry says where it applies.
    const scope = language ? [language] : typeof entry.scope === 'string' && entry.scope.trim() ? entry.scope.split(',').map((s) => s.trim()).filter(Boolean) : null;
    out.push({ name, prefixes, body, description: typeof entry.description === 'string' ? entry.description : name, scope, source, file });
    if (out.length >= MAX_SNIPPETS) break;
  }
  return out;
}

async function readDir(dir, source, { languageFiles }) {
  let names;
  try {
    names = await fs.readdir(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names.sort()) {
    const isCode = name.endsWith('.code-snippets');
    if (!isCode && !(languageFiles && name.endsWith('.json'))) continue;
    const file = path.join(dir, name);
    try {
      const stat = await fs.stat(file);
      if (!stat.isFile() || stat.size > MAX_FILE) continue;
      const text = await fs.readFile(file, 'utf8');
      out.push(...parse(text, { language: isCode ? undefined : name.slice(0, -'.json'.length), source, file: name }));
    } catch { /* an unreadable file has no snippets */ }
  }
  return out;
}

/**
 * Every snippet that applies: the user's, then the project's.
 * @param {{ userDir: string, root?: string | null }} where
 */
async function load({ userDir, root }) {
  const user = await readDir(userDir, 'user', { languageFiles: true });
  if (!root) return user;
  const project = [
    ...(await readDir(path.join(root, '.vscode'), 'project', { languageFiles: false })),
    ...(await readDir(path.join(root, '.atelier', 'snippets'), 'project', { languageFiles: true })),
  ];
  return [...user, ...project];
}

/** A file to start from, so a new snippets file shows what to write. */
function template(language) {
  const scope = language ? '' : '\t// "scope": "javascript,typescript",\n';
  return `{\n\t// Each snippet is a name with a prefix (what you type), a body and a description.\n\t// $1, $2 and \${3:default} are the places Tab visits; $0 is where the cursor ends.\n\t// Variables such as $TM_FILENAME_BASE and $CURRENT_YEAR are filled in when it is inserted.\n\t//\n\t// "Print to console": {\n${scope}\t//   "prefix": "log",\n\t//   "body": ["console.log('$1');", "$2"],\n\t//   "description": "Log output to the console"\n\t// }\n}\n`;
}

/** The name of a snippets file for a language (or "global" for any), safe to use as a file name. */
function fileName(language) {
  const base = String(language ?? '').toLowerCase().replace(/[^a-z0-9_-]/g, '');
  return !base || base === 'global' ? 'global.code-snippets' : `${base}.json`;
}

module.exports = { parse, load, template, fileName };
