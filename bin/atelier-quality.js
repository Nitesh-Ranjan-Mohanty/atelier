#!/usr/bin/env node
'use strict';
// The same analysis, rules and quality gate as the Atelier window, for a pipeline. It reads files
// and git; it never runs the project's code. Exit status: 0 the gate passed, 1 it failed, 2 the
// command could not run.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createQuality } = require('../src/main/quality/engine');
const config = require('../src/main/quality/config');
const project = require('../src/main/project');
const { DEFAULTS } = require('../src/main/store');
const { fromGoProfile } = require('../src/main/livetests/coverage');
const { createCiResults } = require('../src/main/livetests/ci');
const quarantine = require('../src/main/livetests/quarantine');

const HELP = `Usage: atelier-quality [folder] [options]

Analyzes a folder, judges its new code against the quality gate, and exits 1 if the gate fails.
Rules, gate and exclusions come from .atelier/quality.json in the folder, if it has one.

  --format <text|json|sarif|csv|html>  What to write (default text)
  --out <file>                         Write it to a file instead of standard output
  --base <ref>                         Measure new code from this git ref
  --lcov <file>                        Coverage in lcov format, for the coverage condition
  --go-cover <file>                    Coverage from go test -coverprofile
  --junit <file>                       Test results in JUnit format, inside the folder; a pattern such as
                                       "build/test-results/**/*.xml" works, and the flag can be repeated.
                                       Adds the test conditions to the gate; tests set aside in
                                       .atelier/test-quarantine.json do not count as failing
  --fail-on-warn                       Also fail when the gate could not measure something
  --no-gate                            Report only; always exit 0
  --quiet                              Print nothing but what --format asks for
  -h, --help                           This text
`;

function parse(argv) {
  const o = { format: 'text', folder: '.' };
  const takes = new Set(['--format', '--out', '--base', '--lcov', '--go-cover']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') o.help = true;
    else if (a === '--fail-on-warn') o.failOnWarn = true;
    else if (a === '--no-gate') o.noGate = true;
    else if (a === '--quiet') o.quiet = true;
    else if (a === '--junit') { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); (o.junit ??= []).push(argv[++i]); }
    else if (takes.has(a)) { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); o[a.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = argv[++i]; }
    else if (a.startsWith('-')) throw new Error(`Unknown option ${a}`);
    else o.folder = a;
  }
  if (!['text', 'json', 'sarif', 'csv', 'html'].includes(o.format)) throw new Error(`Unknown format ${o.format}`);
  return o;
}

// lcov: SF:<file> then DA:<line>,<hits>.
function lcov(text, root) {
  const files = {};
  let at = null;
  for (const row of text.split('\n')) {
    if (row.startsWith('SF:')) {
      const file = row.slice(3).trim();
      at = path.isAbsolute(file) ? path.relative(root, file) : file;
      files[at] = { lines: {}, hit: 0, total: 0 };
    } else if (row.startsWith('DA:') && at) {
      const [n, hits] = row.slice(3).split(',').map(Number);
      if (Number.isFinite(n)) { files[at].lines[n] = hits > 0 ? 'pass' : 'uncovered'; files[at].total++; if (hits > 0) files[at].hit++; }
    }
  }
  return files;
}

async function goCover(text, root) {
  const module = /^module\s+(\S+)/m.exec(await fs.readFile(path.join(root, 'go.mod'), 'utf8').catch(() => ''))?.[1];
  const files = {};
  for (const [name, lines] of Object.entries(fromGoProfile(text))) {
    if (!module || !name.startsWith(`${module}/`)) continue;
    const rel = name.slice(module.length + 1);
    files[rel] = { lines: Object.fromEntries(Object.entries(lines).map(([n, v]) => [n, v === 'u' ? 'uncovered' : 'pass'])), hit: 0, total: 0 };
    for (const v of Object.values(files[rel].lines)) { files[rel].total++; if (v === 'pass') files[rel].hit++; }
  }
  return files;
}

// Test reports named on the command line, read the way the window reads them, with the team's shared decisions applied.
async function junitSummary(given, root, options, quiet) {
  const patterns = given.map((f) => (path.isAbsolute(f) ? path.relative(root, f) : f.replace(/^\.\//, '')).split(path.sep).join('/'));
  if (patterns.some((p) => p.startsWith('..'))) throw new Error('--junit must name files inside the folder');
  const ci = createCiResults({ root: () => root, list: () => project.list(root, true), options: () => ({ enabled: true, patterns, tags: [] }) });
  await ci.refresh(true);
  const { sources } = ci.current();
  if (!sources.length) throw new Error(`No test report matched ${given.join(', ')}`);
  if (!quiet) for (const s of sources.filter((x) => x.error)) process.stderr.write(`warning: ${s.path}: ${s.error}\n`);
  const held = options.sharedDecisions ? await quarantine.readShared(root) : new Map();
  const summary = ci.summary(held);
  if (!summary) throw new Error('None of the test reports could be read');
  return summary;
}

async function main() {
  const o = parse(process.argv.slice(2));
  if (o.help) { process.stdout.write(HELP); return 0; }
  const root = await fs.realpath(path.resolve(o.folder)).catch(() => { throw new Error(`${o.folder} is not a folder`); });
  const repo = await config.readRepo(root);
  const { values } = config.resolve(DEFAULTS, [], repo);
  const options = config.toOptions(values);
  if (o.base) options.newCodeBase = o.base;
  let measured = null;
  const coverage = {};
  if (o.lcov) Object.assign(coverage, lcov(await fs.readFile(o.lcov, 'utf8'), root));
  if (o.goCover) Object.assign(coverage, await goCover(await fs.readFile(o.goCover, 'utf8'), root));
  if (Object.keys(coverage).length) {
    const all = Object.values(coverage);
    measured = { on: true, total: { hit: all.reduce((n, f) => n + f.hit, 0), lines: all.reduce((n, f) => n + f.total, 0) }, files: coverage };
  }
  const tests = o.junit ? await junitSummary(o.junit, root, options, o.quiet) : null;
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-quality-'));
  const quality = createQuality({ list: (folder) => project.list(folder, true), dataDir: data, send: () => {}, coverage: () => measured, tests: () => tests, poll: 1e9 });
  try {
    await quality.start(root, options);
    let state;
    for (;;) {
      state = quality.state();
      if (!state.scanning) break;
      await new Promise((ok) => setTimeout(ok, 100));
    }
    if (!o.quiet) for (const p of [...repo.problems, ...state.notes]) process.stderr.write(`${/^The scope follows/.test(p) ? 'note' : 'warning'}: ${p}\n`);
    const issues = Object.entries(state.files).flatMap(([file, f]) => f.issues.map((i) => ({ ...i, file })));
    let out;
    if (o.format === 'text') out = text(state, issues, root);
    else if (o.format === 'json') out = `${JSON.stringify({ gate: state.gate, base: state.base, overall: state.overall, newCode: state.fresh, tests: state.tests, issues: issues.map(({ id, ...i }) => i), decisions: state.decisions.length }, null, 2)}\n`;
    else out = quality.report(o.format);
    if (o.out) await fs.writeFile(o.out, out, { mode: 0o644 });
    else process.stdout.write(out);
    if (o.noGate) return 0;
    return state.gate.status === 'fail' || (o.failOnWarn && state.gate.status === 'warn') ? 1 : 0;
  } finally {
    await quality.stop();
    await fs.rm(data, { recursive: true, force: true });
  }
}

const SEVERITY = { blocker: 0, critical: 1, major: 2, minor: 3, info: 4 };
function text(state, issues, root) {
  const lines = [];
  const g = state.gate;
  lines.push(`Quality gate: ${{ ok: 'PASSED', fail: 'FAILED', warn: 'PASSED (coverage not measured)', none: 'nothing to judge: no new code' }[g.status]}`);
  if (state.base) lines.push(`New code: ${state.base.label}, ${state.base.files} file${state.base.files === 1 ? '' : 's'} changed`);
  for (const c of g.conditions) lines.push(`  ${c.ok === false ? '✗' : c.ok === null ? '?' : '✓'} ${c.label}: ${c.display}`);
  const o = state.overall;
  lines.push('', `${path.basename(root)}: ${o.ncloc.toLocaleString('en')} lines · reliability ${o.reliability} (${o.bugs}) · security ${o.security} (${o.vulnerabilities}) · maintainability ${o.maintainability} (${o.smells}) · ${o.hotspots} hotspots · duplication ${o.duplication.toFixed(1)}%`);
  const fresh = issues.filter((i) => i.new && i.type !== 'smell').sort((a, b) => SEVERITY[a.severity] - SEVERITY[b.severity]);
  if (fresh.length) {
    lines.push('', `New bugs, vulnerabilities and hotspots (${fresh.length}):`);
    for (const i of fresh.slice(0, 30)) lines.push(`  ${i.severity.padEnd(8)} ${i.type.padEnd(13)} ${i.file}:${i.line}  ${i.message}`);
    if (fresh.length > 30) lines.push(`  … and ${fresh.length - 30} more (use --format sarif or csv for all)`);
  }
  return `${lines.join('\n')}\n`;
}

main().then((code) => { process.exitCode = code; }, (err) => { process.stderr.write(`atelier-quality: ${err.message}\n`); process.exitCode = 2; });
