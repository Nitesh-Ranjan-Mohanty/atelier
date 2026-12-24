'use strict';
// One test unit (a JS/TS test file, or a Go package) run once, in the shadow copy.
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');
const { fromV8, fromIstanbul, fromGoProfile } = require('./coverage');
const { ownLines } = require('./analyze');
const { parseJUnit } = require('./junit');

const MARK = '\u0001atelier ';
const MAX_OUTPUT = 2 * 1024 * 1024;
const posix = (p) => p.split(path.sep).join('/');
const clip = (text, max = 4000) => (text.length > max ? `${text.slice(0, max)}…` : text);
// eslint-disable-next-line no-control-regex
const plain = (text) => text.replace(/\u001b\[[0-9;]*m/g, '');

// Integration tests are run by request, but still not against whatever cluster this person is logged in to.
const NO_CLUSTER = { KUBECONFIG: path.join(require('node:os').tmpdir(), 'atelier-no-kubeconfig'), KUBERNETES_SERVICE_HOST: '' };
const envFor = (unit, extra) => testEnv({ ...(unit?.tier === 'integration' ? NO_CLUSTER : {}), ...extra });

function testEnv(extra) {
  /** @type {NodeJS.ProcessEnv} */
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^(npm_|ELECTRON_|NODE_TEST_|NODE_V8_|INIT_CWD$|NODE$|NODE_OPTIONS$)/.test(key)) env[key] = value;
  }
  return { ...env, FORCE_COLOR: '0', NO_COLOR: '1', ...extra };
}

// The process gets its own group, so stopping it also stops whatever the tests started.
function exec(file, args, { cwd, env, timeout, signal }) {
  return new Promise((ok) => {
    let output = '';
    let timedOut = false;
    const child = spawn(file, args, { cwd, env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    // Tests are heavy (Go builds, several runners at once) and the editor has to stay usable beside them,
    // so they take what is left. What they start inherits it.
    try { if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* not allowed here: they run as before */ }
    const kill = () => {
      try {
        if (process.platform === 'win32') child.kill('SIGKILL');
        else process.kill(-child.pid, 'SIGKILL');
      } catch {}
    };
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeout);
    const take = (data) => { if (output.length < MAX_OUTPUT) output += data; };
    child.stdout.setEncoding('utf8').on('data', take);
    child.stderr.setEncoding('utf8').on('data', take);
    signal?.addEventListener('abort', kill, { once: true });
    const done = (code, error) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', kill);
      kill(); // anything left running in the group
      ok({ code, output, timedOut, error });
    };
    child.on('error', (err) => done(null, err));
    child.on('close', (code) => done(code, null));
  });
}

// First place in a stack that is the project's own code.
function locate(stack, shadow) {
  for (const m of stack.matchAll(/(file:\/\/[^\s():]+|\/[^\s():]+):(\d+):(\d+)/g)) {
    const file = m[1].startsWith('file:') ? fileURLToPath(m[1]) : m[1];
    if (file.startsWith(shadow + path.sep) && !file.includes(`${path.sep}node_modules${path.sep}`)) {
      return { file: posix(path.relative(shadow, file)), line: Number(m[2]) };
    }
  }
  return null;
}

async function nodeTest(unit, ctx) {
  const covDir = path.join(ctx.work, 'v8');
  const reporter = pathToFileURL(ctx.reporter).href;
  const run = await exec(ctx.tools.node, ['--test', `--test-reporter=${reporter}`, '--test-reporter-destination=stdout', path.join(ctx.shadow, unit.file)],
    { ...ctx, cwd: path.join(ctx.shadow, unit.cwd), env: envFor(unit, { NODE_V8_COVERAGE: covDir, ATELIER_VALUES: ctx.values }) });
  const tests = [];
  const parents = [];
  const rest = [];
  for (const line of run.output.split('\n')) {
    if (!line.startsWith(MARK)) { rest.push(line); continue; }
    const e = JSON.parse(line.slice(MARK.length));
    if (e.type === 'test:start') { parents.length = e.nesting; parents[e.nesting] = e.name; continue; }
    const file = e.file && posix(path.relative(ctx.shadow, e.file.startsWith('file:') ? fileURLToPath(e.file) : e.file));
    // A suite repeats its children's failures; a file that fails to load is reported under its own path.
    if (e.suite && !/failed|hook/i.test(e.message ?? '')) continue;
    if (e.suite && /subtests? failed/i.test(e.message ?? '')) continue;
    const status = e.type === 'test:fail' && !e.todo ? 'fail' : e.skip || e.todo ? 'skip' : 'pass';
    const at = e.stack ? locate(e.stack, ctx.shadow) : null;
    const whole = e.name === unit.file || e.name === path.join(ctx.shadow, unit.file);
    if (whole && status !== 'fail') continue;
    tests.push({
      name: whole ? unit.file : [...parents.slice(0, e.nesting), e.name].join(' › '),
      status, file: file || unit.file, line: whole ? 1 : e.line || 1, ms: e.ms ?? 0,
      ...(status === 'fail' ? { message: clip(plain(e.message ?? 'failed').replaceAll(ctx.shadow + path.sep, '')), at, whole } : {}),
    });
  }
  const coverage = {};
  for (const name of await fs.readdir(covDir).catch(() => [])) {
    const report = JSON.parse(await fs.readFile(path.join(covDir, name), 'utf8'));
    for (const script of report.result) {
      if (!script.url.startsWith('file:')) continue;
      const full = fileURLToPath(script.url);
      if (!full.startsWith(ctx.shadow + path.sep) || full.includes('node_modules')) continue;
      const rel = posix(path.relative(ctx.shadow, full));
      const lines = await fromV8(rel, await fs.readFile(full, 'utf8'), script.functions);
      for (const [n, state] of Object.entries(lines)) {
        const file = (coverage[rel] ??= {});
        // Several processes can load one file: run anywhere counts as run.
        if (file[n] !== 'c') file[n] = file[n] === 'u' || file[n] === undefined ? state : state === 'c' ? 'c' : file[n];
      }
    }
  }
  const output = rest.join('\n').trim().replaceAll(ctx.shadow + path.sep, '');
  // A file that did not load fails as a whole; what it printed says why.
  for (const t of tests) {
    if (!t.whole) continue;
    const why = /^.*(?:Error|error)\b.*$/m.exec(output)?.[0];
    if (why) t.message = clip(why.trim());
    t.at ??= locate(run.output, ctx.shadow);
  }
  return { run, tests, coverage, output };
}

// Jest and Vitest write the same report shape, and Istanbul coverage.
async function reported(unit, ctx, args, hasCoverage) {
  const report = path.join(ctx.work, 'report.json');
  const covDir = path.join(ctx.work, 'coverage');
  const run = await exec(ctx.tools.node, args(report, covDir), { ...ctx, cwd: path.join(ctx.shadow, unit.cwd), env: envFor(unit, { CI: '1', ATELIER_VALUES: ctx.values }) });
  const data = await fs.readFile(report, 'utf8').then(JSON.parse, () => null);
  const tests = [];
  let failure = null;
  for (const result of data?.testResults ?? []) {
    for (const a of result.assertionResults ?? []) {
      const status = a.status === 'passed' ? 'pass' : a.status === 'failed' ? 'fail' : 'skip';
      const trace = plain((a.failureMessages ?? []).join('\n'));
      tests.push({
        name: [...(a.ancestorTitles ?? []), a.title].filter(Boolean).join(' › '), status, file: unit.file, line: a.location?.line ?? 1, ms: a.duration ?? 0,
        ...(status === 'fail' ? { message: clip(trace.split('\n    at ')[0].replaceAll(ctx.shadow + path.sep, '')), at: locate(trace, ctx.shadow) } : {}),
      });
    }
    if (result.status === 'failed' && !result.assertionResults?.length) failure = plain(result.message ?? 'The test file failed to run');
  }
  const coverage = {};
  if (hasCoverage) {
    const map = await fs.readFile(path.join(covDir, 'coverage-final.json'), 'utf8').then(JSON.parse, () => ({}));
    for (const entry of Object.values(map)) {
      if (!entry.path.startsWith(ctx.shadow + path.sep)) continue;
      const lines = fromIstanbul(entry);
      const own = ownLines(await fs.readFile(entry.path, 'utf8').catch(() => ''));
      for (const n of Object.keys(lines)) if (Number(n) > own) delete lines[n];
      if (Object.values(lines).includes('c')) coverage[posix(path.relative(ctx.shadow, entry.path))] = lines;
    }
  }
  return { run, tests, coverage, output: plain(run.output).replaceAll(ctx.shadow + path.sep, ''), failure, noCoverage: !hasCoverage };
}

const jest = (unit, ctx) => reported(unit, ctx, (report, covDir) => [
  unit.bin, '--ci', '--json', `--outputFile=${report}`, '--testLocationInResults', '--coverage', '--coverageReporters=json', `--coverageDirectory=${covDir}`,
  '--runTestsByPath', path.join(ctx.shadow, unit.file),
], true);

const vitest = (unit, ctx) => reported(unit, ctx, (report, covDir) => [
  unit.bin, 'run', posix(path.relative(unit.cwd || '.', unit.file)), '--reporter=json', `--outputFile=${report}`, '--includeTaskLocation',
  ...(unit.coverage ? ['--coverage.enabled', '--coverage.reporter=json', `--coverage.reportsDirectory=${covDir}`, '--coverage.reportOnFailure'] : []),
], unit.coverage);

async function goTest(unit, ctx) {
  const profile = path.join(ctx.work, 'go.cover');
  const pkg = `./${posix(path.relative(unit.cwd || '.', unit.dir || '.'))}`;
  const run = await exec(ctx.tools.go, ['test', '-json', '-count=1', ...(unit.tags.length ? [`-tags=${unit.tags.join(',')}`] : []), ...(unit.only ? [`-run=^(${unit.only.join('|')})$`] : []), ...(unit.skip ? [`-skip=^(${unit.skip.join('|')})$`] : []), `-coverprofile=${profile}`, '-coverpkg=./...', pkg],
    { ...ctx, cwd: path.join(ctx.shadow, unit.cwd), env: envFor(unit, { GOFLAGS: process.env.GOFLAGS ?? '' }) });
  const byName = new Map();
  const output = [];
  let failedBuild = false;
  for (const line of run.output.split('\n')) {
    let e;
    try { e = JSON.parse(line); } catch { if (line) output.push(line); continue; }
    if (e.Action === 'build-output') { output.push(e.Output.trimEnd()); continue; }
    if (e.FailedBuild) failedBuild = true;
    if (e.Output && !e.Test) output.push(e.Output.trimEnd());
    if (!e.Test) continue;
    const t = byName.get(e.Test) ?? { name: e.Test, status: 'fail', ms: 0, text: '' };
    byName.set(e.Test, t);
    if (e.Action === 'output') t.text += e.Output;
    if (['pass', 'fail', 'skip'].includes(e.Action)) { t.status = e.Action; t.ms = (e.Elapsed ?? 0) * 1000; }
  }
  // Where each TestX function is written.
  const declared = new Map();
  for (const file of unit.files) {
    const text = await fs.readFile(path.join(ctx.shadow, file), 'utf8').catch(() => '');
    text.split('\n').forEach((row, i) => {
      const m = /^func\s+((?:Test|Fuzz|Example)\w*)\s*\(/.exec(row);
      if (m) declared.set(m[1], { file, line: i + 1 });
    });
  }
  const tests = [...byName.values()].map((t) => {
    const at = declared.get(t.name.split('/')[0]) ?? { file: unit.files[0], line: 1 };
    const said = /^\s+([\w.-]+_test\.go):(\d+): ([\s\S]*?)(?=^\s*(?:---|===|[\w.-]+_test\.go:)|$(?![\s\S]))/m.exec(t.text);
    const file = said && posix(path.join(unit.dir, said[1]));
    return {
      name: t.name.replaceAll('/', ' › '), status: t.status, file: at.file, line: at.line, ms: t.ms,
      ...(t.status === 'fail' ? { message: clip((said ? said[3] : t.text).trim() || 'failed'), at: said ? { file, line: Number(said[2]) } : locate(t.text, ctx.shadow) } : {}),
    };
  });
  const coverage = {};
  const module = unit.module;
  for (const [name, lines] of Object.entries(fromGoProfile(await fs.readFile(profile, 'utf8').catch(() => '')))) {
    if (!name.startsWith(`${module}/`)) continue; // packages no test reaches count too
    coverage[posix(path.join(unit.cwd, name.slice(module.length + 1)))] = lines;
  }
  const text = output.join('\n').trim().replaceAll(ctx.shadow + path.sep, '');
  let failure = null;
  let note = null;
  if (failedBuild || (run.code && !tests.length)) failure = text || 'The package did not build';
  // Files whose //go:build line excludes them from the run leave nothing to report.
  else if (!tests.length && !run.timedOut && !run.error) {
    const others = unit.tagged.filter((t) => !unit.tags.includes(t));
    note = others.length ? `No tests ran: these files need the build tag ${others.map((t) => `"${t}"`).join(' or ')}. Add it to tests.goTags.` : 'No tests ran in this package';
  }
  // Tests behind a build tag (end-to-end suites) are meant to be left out of a normal run.
  if (failure && /build constraints exclude all Go files/.test(failure)) failure = null;
  const where = failure && /^(?:\.\/)?([^\s:]+\.go):(\d+):\d+: (.*)$/m.exec(failure);
  return { run, tests, coverage, output: text, failure, note, at: where ? { file: posix(path.join(unit.cwd, where[1])), line: Number(where[2]), message: where[3] } : null };
}

// Whether pytest-cov is importable by this python, asked once.
const hasCov = new Map();
function coverageIn(python, cwd) {
  if (!hasCov.has(python)) hasCov.set(python, exec(python, ['-c', 'import pytest_cov'], { cwd, env: envFor(null, {}), timeout: 20000, signal: undefined }).then((r) => r.code === 0));
  return hasCov.get(python);
}

// A traceback names files and lines; the first that is the project's own is where it went wrong.
function locatePython(text, shadow, cwd) {
  for (const m of text.matchAll(/^\s*((?:[A-Za-z]:)?[^\s:]+\.py):(\d+)(?::|\s)/gm)) {
    const full = path.isAbsolute(m[1]) ? m[1] : path.join(cwd, m[1]);
    if (full.startsWith(shadow + path.sep) && !/[\\/](?:site-packages|\.?venv|env)[\\/]/.test(full)) return { file: posix(path.relative(shadow, full)), line: Number(m[2]) };
  }
  return null;
}

async function pytest(unit, ctx) {
  const python = unit.python ?? ctx.tools.python ?? (process.platform === 'win32' ? 'python' : 'python3');
  const cwd = path.join(ctx.shadow, unit.cwd);
  const report = path.join(ctx.work, 'junit.xml');
  const covFile = path.join(ctx.work, 'coverage.json');
  const cov = await coverageIn(python, cwd);
  const run = await exec(python, ['-m', 'pytest', '-p', 'no:cacheprovider', '-q', '--tb=short', `--rootdir=${cwd}`, `--junitxml=${report}`, '-o', 'junit_family=xunit1',
    ...(cov ? ['--cov=.', `--cov-report=json:${covFile}`] : []), path.join(ctx.shadow, unit.file)],
  { ...ctx, cwd, env: envFor(unit, { PYTHONDONTWRITEBYTECODE: '1', PYTHONUNBUFFERED: '1', COVERAGE_FILE: path.join(ctx.work, '.coverage') }) });
  const output = plain(run.output).replaceAll(ctx.shadow + path.sep, '');
  const tests = [];
  const xml = await fs.readFile(report, 'utf8').catch(() => null);
  if (xml) {
    for (const suite of parseJUnit(xml).suites) {
      for (const t of suite.tests) {
        const file = t.file ? posix(path.join(unit.cwd, t.file)) : unit.file;
        // "tests.test_calc.TestGroup" in the file tests/test_calc.py: the class is what follows the module.
        const module = posix(t.file ?? '').replace(/\.py$/, '').replaceAll('/', '.');
        const group = module && t.classname.startsWith(`${module}.`) ? t.classname.slice(module.length + 1).split('.') : [];
        const whole = !t.name; // a file that could not even be collected
        tests.push({
          name: whole ? unit.file : [...group, t.name].join(' › '), status: t.status, file, line: whole ? 1 : (t.line || 0) + 1, ms: t.ms,
          ...(t.status === 'fail' || t.status === 'skip' ? { message: clip(t.message.replaceAll(ctx.shadow + path.sep, '')) } : {}),
          ...(t.status === 'fail' ? { at: locatePython(t.message, ctx.shadow, cwd), whole } : {}),
        });
      }
    }
  }
  const coverage = {};
  if (cov) {
    const data = await fs.readFile(covFile, 'utf8').then(JSON.parse, () => ({}));
    for (const [name, f] of Object.entries(data.files ?? {})) {
      const full = path.isAbsolute(name) ? name : path.join(cwd, name);
      if (!full.startsWith(ctx.shadow + path.sep) || /[\\/](?:site-packages|\.?venv|env)[\\/]/.test(full)) continue;
      const lines = {};
      for (const n of f.executed_lines ?? []) lines[n] = 'c';
      for (const n of f.missing_lines ?? []) lines[n] = 'u';
      if (Object.keys(lines).length) coverage[posix(path.relative(ctx.shadow, full))] = lines;
    }
  }
  let failure = null;
  let note = null;
  if (/No module named '?pytest\b/.test(output)) failure = `pytest is not installed for ${python}. Install it in the project’s environment, for example: ${python} -m pip install pytest`;
  else if (run.code === 5 && !tests.length) note = 'No tests were collected in this file';
  else if (run.code > 1 && !tests.length && !run.timedOut && !run.error) failure = output || `pytest stopped with code ${run.code}`;
  return { run, tests, coverage, output, failure, note, noCoverage: !cov };
}

const RUNNERS = { node: nodeTest, jest, vitest, go: goTest, pytest };

// Always resolves: whatever goes wrong becomes the unit's error.
async function runUnit(unit, ctx) {
  const result = await RUNNERS[unit.runner](unit, ctx);
  const { run } = result;
  let error = null;
  if (run.error) error = run.error.code === 'ENOENT' ? `${unit.runner === 'go' ? 'Go' : unit.runner === 'pytest' ? 'Python' : 'Node.js'} was not found${unit.runner === 'pytest' ? ' (is the project’s environment set up?)' : ' on PATH'}` : run.error.message;
  else if (run.timedOut) error = `Stopped after ${Math.round(ctx.timeout / 1000)} seconds (tests.timeoutSeconds)`;
  else if (result.failure) error = result.failure;
  else if (run.code && !result.tests.some((t) => t.status === 'fail') && !/build constraints exclude all Go files/.test(result.output)) error = result.output || `The run failed with code ${run.code}`;
  return { tests: result.tests, coverage: result.coverage, output: clip(result.output, 20000), error: error && clip(plain(error)), at: result.at ?? null, note: result.note ?? null, noCoverage: !!result.noCoverage };
}

module.exports = { runUnit, exec };
