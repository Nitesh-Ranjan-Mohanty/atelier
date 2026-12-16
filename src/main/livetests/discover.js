'use strict';
// Which files are tests, and what runs each of them.
const fs = require('node:fs/promises');
const path = require('node:path');

const TEST_FILE = /(?:[._-](?:test|spec)\.[cm]?[jt]sx?|(?:^|\/)__tests__\/.+\.[cm]?[jt]sx?|(?:^|\/)test\/[^/]+\.[cm]?js)$/;
const posixDir = (file) => (path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file));

// "*" stays within a folder, "**" crosses folders.
const glob = (pattern) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/?|\*|\?/g, (m) => (m === '?' ? '[^/]' : m === '*' ? '[^/]*' : '.*'))}$`);

const exists = (file) => fs.stat(file).then(() => true, () => false);

async function discover(root, files, exclude = []) {
  const skip = exclude.map(glob);
  const have = new Set(files);
  const wanted = files.filter((f) => !skip.some((r) => r.test(f)));
  const nearest = (file, name) => {
    for (let dir = posixDir(file); ; dir = posixDir(dir)) {
      if (have.has(path.posix.join(dir, name))) return dir;
      if (!dir) return null;
    }
  };
  const packages = new Map();
  const pkg = async (dir) => {
    if (!packages.has(dir)) packages.set(dir, await fs.readFile(path.join(root, dir, 'package.json'), 'utf8').then(JSON.parse, () => ({})));
    return packages.get(dir);
  };
  // The installed tool, looked for here and in the folders above (workspaces).
  const installed = async (dir, ...parts) => {
    for (let at = dir; ; at = posixDir(at)) {
      const full = path.join(root, at, 'node_modules', ...parts);
      if (await exists(full)) return full;
      if (!at) return null;
    }
  };

  const units = [];
  const unsupported = [];
  for (const file of wanted.filter((f) => TEST_FILE.test(f))) {
    const text = await fs.readFile(path.join(root, file), 'utf8').catch(() => '');
    if (/['"]@playwright\/test['"]/.test(text)) continue;
    const cwd = nearest(file, 'package.json') ?? '';
    const manifest = await pkg(cwd);
    const deps = { ...manifest.dependencies, ...manifest.devDependencies };
    const imports = (name) => new RegExp(`(?:from|require\\(|import)\\s*\\(?['"]${name}['"]`).test(text);
    const runner = imports('node:test') ? 'node' : imports('vitest') || (deps.vitest && !imports('@jest/globals')) ? 'vitest' : deps.jest || imports('@jest/globals') ? 'jest' : null;
    if (!runner) continue;
    const unit = { id: `${runner}:${file}`, runner, file, cwd, label: file, lang: 'js' };
    if (runner !== 'node') {
      unit.bin = await installed(cwd, ...(runner === 'vitest' ? ['vitest', 'vitest.mjs'] : ['jest', 'bin', 'jest.js']));
      if (!unit.bin) { unsupported.push(`${file}: ${runner} is not installed`); continue; }
      if (runner === 'vitest') unit.coverage = !!(await installed(cwd, '@vitest', 'coverage-v8') ?? await installed(cwd, '@vitest', 'coverage-istanbul'));
    }
    units.push(unit);
  }

  const goPackages = new Map();
  for (const file of wanted.filter((f) => f.endsWith('_test.go'))) {
    const dir = posixDir(file);
    goPackages.set(dir, [...(goPackages.get(dir) ?? []), file]);
  }
  for (const [dir, tests] of goPackages) {
    const cwd = nearest(tests[0], 'go.mod');
    if (cwd === null) continue;
    const mod = /^module\s+(\S+)/m.exec(await fs.readFile(path.join(root, cwd, 'go.mod'), 'utf8').catch(() => ''))?.[1];
    if (mod) units.push({ id: `go:${dir}`, runner: 'go', dir, files: tests, file: tests[0], cwd, module: mod, label: dir || mod, lang: 'go' });
  }
  return { units: units.sort((a, b) => a.label.localeCompare(b.label)), unsupported };
}

module.exports = { discover, glob, TEST_FILE };
