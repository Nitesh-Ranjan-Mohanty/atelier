'use strict';
// Which files are tests, and what runs each of them.
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { tierOf, hintsOf } = require('./tiers');

const TEST_FILE = /(?:[._-](?:test|spec)\.[cm]?[jt]sx?|(?:^|\/)__tests__\/.+\.[cm]?[jt]sx?|(?:^|\/)test\/[^/]+\.[cm]?js)$/;
// Python test files, and the files that say where a project's pytest configuration lives.
const PY_TEST = /(?:^|\/)(?:test_[^/]+|[^/]+_test)\.py$/;
const PY_PROJECT = ['pytest.ini', 'pyproject.toml', 'setup.cfg', 'tox.ini', 'setup.py'];
const PY_ENV_DIRS = ['.venv', 'venv', 'env'];
const posixDir = (file) => (path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file));

// "*" stays within a folder, "**" crosses folders.
const glob = (pattern) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/?|\*|\?/g, (m) => (m === '?' ? '[^/]' : m === '*' ? '[^/]*' : '.*'))}$`);

const exists = (file) => fs.stat(file).then(() => true, () => false);

// Tags a test file asks for with //go:build. Without them Go compiles none of its tests.
const buildTags = (text) => [...(/^\/\/go:build\s+(.+)$/m.exec(text)?.[1] ?? '').matchAll(/[A-Za-z_][\w.]*/g)].map((m) => m[0]).filter((t) => !/^(!|linux|windows|darwin|amd64|arm64|ignore|cgo)$/.test(t));

async function discover(root, files, exclude = [], goTags = [], tiers = tierOf()) {
  const skip = exclude.map(glob);
  const have = new Set(files);
  const wanted = files.filter((f) => !skip.some((r) => r.test(f)));
  const nearest = (file, name) => {
    for (let dir = posixDir(file); ; dir = posixDir(dir)) {
      if (have.has(path.posix.join(dir, name))) return dir;
      if (!dir) return null;
    }
  };
  // The nearest folder, going up, that has any of these files.
  const nearestAny = (file, names) => {
    for (let dir = posixDir(file); ; dir = posixDir(dir)) {
      if (names.some((n) => have.has(path.posix.join(dir, n)))) return dir;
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
    // Integration tests are listed but only run when asked.
    const integration = tiers.isIntegration(file);
    const unit = { id: `${runner}:${file}`, runner, file, cwd, label: file, lang: 'js', tier: integration ? 'integration' : 'unit', auto: !integration, needs: integration ? hintsOf(text) : [] };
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
    if (!mod) continue;
    const info = await Promise.all(tests.map(async (file) => {
      const text = await fs.readFile(path.join(root, file), 'utf8').catch(() => '');
      const tags = buildTags(text);
      return { file, tags, integration: tiers.isIntegration(file, tags), text, names: [...text.matchAll(/^func\s+((?:Test|Fuzz)\w*)\s*\(/gm)].map((m) => m[1]) };
    }));
    // Tags the person chose to run live win, and a chosen integration tag means they want those live too.
    const chosenIntegration = goTags.some((t) => tiers.isIntegrationTag(t));
    // Heavy files that ask for no tag are compiled into every run of the package, so the unit run
    // skips their tests and the integration run is limited to them.
    const untagged = info.filter((f) => f.integration && !f.tags.some((t) => tiers.isIntegrationTag(t))).flatMap((f) => f.names);
    const group = (items, tier) => {
      const wanted = new Set(items.flatMap((f) => f.tags));
      // Otherwise "unit", the one that needs no database or cluster.
      const tags = tier === 'integration' ? [...(goTags.length && chosenIntegration ? goTags : [...wanted])] : goTags.length ? goTags : wanted.has('unit') ? ['unit'] : [];
      const label = dir || mod;
      units.push({
        id: tier === 'integration' ? `go:${dir}#integration` : `go:${dir}`, runner: 'go', dir, files: items.map((f) => f.file), file: items[0].file, cwd, module: mod,
        label: tier === 'integration' ? `${label} (integration)` : label, lang: 'go', tags, tagged: [...wanted], tier, auto: tier !== 'integration' || chosenIntegration,
        needs: tier === 'integration' ? [...new Set(items.flatMap((f) => hintsOf(f.text)))] : [],
        ...(untagged.length && info.some((f) => !f.integration) ? (tier === 'integration' ? { only: untagged } : { skip: untagged }) : {}),
      });
    };
    if (chosenIntegration) group(info, 'unit');
    else {
      const unitFiles = info.filter((f) => !f.integration);
      const heavy = info.filter((f) => f.integration);
      if (unitFiles.length) group(unitFiles, 'unit');
      if (heavy.length) group(heavy, 'integration');
    }
  }
  await discoverPython({ root, wanted, nearest: nearestAny, tiers, units, unsupported });
  return { units: units.sort((a, b) => a.label.localeCompare(b.label)), unsupported };
}

// pytest, run with the project's own environment when it has one (.venv, venv, env).
async function discoverPython({ root, wanted, nearest, tiers, units, unsupported }) {
  const found = new Map();
  // The python of an environment, and whether pytest is in it. null: there is no environment.
  async function environment(dir) {
    for (let at = dir; ; at = posixDir(at)) {
      for (const name of PY_ENV_DIRS) {
        const base = path.join(root, at, name);
        const bin = [path.join(base, 'bin', 'python'), path.join(base, 'Scripts', 'python.exe')].find((p) => fsSync.existsSync(p));
        if (!bin) continue;
        const lib = path.join(base, 'lib');
        const sites = fsSync.existsSync(lib) ? fsSync.readdirSync(lib).filter((d) => /^python3/.test(d)).map((d) => path.join(lib, d, 'site-packages')) : [];
        const installed = [...sites, path.join(base, 'Lib', 'site-packages')].some((s) => fsSync.existsSync(path.join(s, 'pytest')));
        return { bin, name: path.posix.join(at, name), installed };
      }
      if (!at) return null;
    }
  }
  for (const file of wanted.filter((f) => PY_TEST.test(f) && !/(?:^|\/)(?:\.?venv|env|site-packages|node_modules)\//.test(f))) {
    const cwd = nearest(file, PY_PROJECT) ?? '';
    if (!found.has(cwd)) found.set(cwd, await environment(cwd));
    const env = found.get(cwd);
    if (env && !env.installed) { unsupported.push(`${file}: pytest is not installed in ${env.name}`); continue; }
    const text = await fs.readFile(path.join(root, file), 'utf8').catch(() => '');
    const integration = tiers.isIntegration(file);
    units.push({
      id: `pytest:${file}`, runner: 'pytest', file, cwd, label: file, lang: 'py', python: env?.bin ?? null, tier: integration ? 'integration' : 'unit', auto: !integration, needs: integration ? hintsOf(text) : [],
    });
  }
}

module.exports = { discover, glob, TEST_FILE };
