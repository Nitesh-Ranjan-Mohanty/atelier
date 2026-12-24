'use strict';
// The colour theme files the person added: VS Code's own format (the .json inside a theme extension), kept in
// the app's data folder. This reads and stores them; the renderer checks what is in them and applies them.
const fs = require('node:fs/promises');
const path = require('node:path');
const jsonc = require('./jsonc');
const { writeAtomic } = require('./store');

const MAX_FILE = 1024 * 1024;
const MAX_FILES = 100;

/** The theme files in a folder, parsed: [{ file, json }] and the files that could not be read: [{ file, error }]. */
async function load(dir) {
  let names;
  try {
    names = (await fs.readdir(dir)).filter((n) => n.endsWith('.json')).sort().slice(0, MAX_FILES);
  } catch {
    return { themes: [], problems: [] };
  }
  const themes = [];
  const problems = [];
  for (const file of names) {
    try {
      const full = path.join(dir, file);
      const stat = await fs.stat(full);
      if (!stat.isFile() || stat.size > MAX_FILE) { problems.push({ file, error: 'larger than 1 MB' }); continue; }
      themes.push({ file, json: jsonc.parse(await fs.readFile(full, 'utf8')) });
    } catch (err) {
      problems.push({ file, error: String(err.message).split('\n')[0] });
    }
  }
  return { themes, problems };
}

/**
 * Adds a theme file to the folder. It must be JSON (comments allowed) with colours or token colours, and no bigger
 * than 1 MB; its name is made safe.
 * @param {string} dir where themes are kept
 * @param {string} source the file to copy
 * @returns {Promise<string>} the name it was kept under
 */
async function add(dir, source) {
  const stat = await fs.stat(source);
  if (!stat.isFile() || stat.size > MAX_FILE) throw new Error('Not a theme file (it must be a .json file smaller than 1 MB)');
  const text = await fs.readFile(source, 'utf8');
  let json;
  try {
    json = jsonc.parse(text);
  } catch (err) {
    throw new Error(`Not a theme file: ${String(err.message).split('\n')[0]}`);
  }
  if (!json || typeof json !== 'object' || (!json.colors && !json.tokenColors)) throw new Error('Not a colour theme: it has no "colors" or "tokenColors"');
  const base = path.basename(source, path.extname(source)).replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '').slice(0, 60) || 'theme';
  await fs.mkdir(dir, { recursive: true });
  const name = `${base}.json`;
  await writeAtomic(path.join(dir, name), text, 0o600);
  return name;
}

module.exports = { load, add, MAX_FILE };
