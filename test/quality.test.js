'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { analyzeJs } = require('../src/main/quality/js');
const { scanSecrets } = require('../src/main/quality/secrets');
const { findDuplicates } = require('../src/main/quality/dup');
const { changedLines } = require('../src/main/quality/newcode');
const { summarize, gate, rate, debtRating } = require('../src/main/quality/metrics');
const { createGoAnalyzer } = require('../src/main/quality/go');
const { createQuality } = require('../src/main/quality/engine');
const { RULES, BY_ID } = require('../src/main/quality/rules');
const { analyzeDocker, analyzeK8s, analyzeCss } = require('../src/main/quality/infra');
const { analyzeShell } = require('../src/main/quality/shell');
const { analyzeSql } = require('../src/main/quality/sql');
const { createPyAnalyzer } = require('../src/main/quality/py');
const { scanAddresses } = require('../src/main/quality/secrets');
const { parseSonar } = require('../src/main/quality/engine');
const project = require('../src/main/project');
const qualityConfig = require('../src/main/quality/config');
const decisions = require('../src/main/quality/decisions');

const found = (file, text, options) => analyzeJs(file, text, options).issues.map((i) => `${i.rule}@${i.line}`);
const hasGo = spawnSync('go', ['version']).status === 0;

test('every rule says why it matters and how to fix it', () => {
  assert.ok(RULES.length >= 90);
  for (const r of RULES) {
    assert.ok(r.name && r.why.length > 20 && r.fix.length > 8, r.id);
    assert.ok(['bug', 'vulnerability', 'hotspot', 'smell'].includes(r.type), r.id);
    assert.ok(['blocker', 'critical', 'major', 'minor', 'info'].includes(r.severity), r.id);
  }
  assert.strictEqual(new Set(RULES.map((r) => r.id)).size, RULES.length);
});

test('JavaScript: bugs', () => {
  const issues = found('a.js', [
    'if (a) { one(); } else if (a) { two(); }', // 1
    'switch (v) { case 1: break; case 1: break; }', // 2
    'if (x === x) { go(); }', // 3
    'if (v === NaN) { go(); }', // 4
    'function f() { return 1; foo(); }', // 5
    'if (a = b) { go(); }', // 6
    'if (c) { same(); } else { same(); }', // 7
    'if (true) { go(); }', // 8
  ].join('\n'));
  for (const want of ['identical-conditions@1', 'duplicate-case@2', 'self-compare@3', 'nan-compare@4', 'unreachable-code@5', 'assign-in-condition@6', 'duplicate-branch@7', 'constant-condition@8']) {
    assert.ok(issues.includes(want), `${want} in ${issues}`);
  }
});

test('JavaScript: what is fine is left alone', () => {
  const issues = found('a.js', [
    'import { used } from "m";', 'import { dead } from "m";',
    'if (x == null) { go(used); }', // allowed
    'try { go(); } catch (e) { /* the file may be gone */ }',
    'if ((m = re.exec(s))) { go(); }', // parenthesised on purpose
    'const a = 1;', 'export const b = a;',
    'export const status = ok ? "a" : "b";',
    'for (let i = 0; i < 3; i++) { if (i === 1) continue; go(i); }',
  ].join('\n'));
  assert.deepStrictEqual(issues, ['unused-import@2']);
});

test('JavaScript: vulnerabilities and hotspots', () => {
  const issues = found('server.js', [
    'const cp = require("child_process");', // 1
    'cp.exec(`ls ${dir}`);', // 2
    'db.query(`select * from t where id = ${id}`);', // 3
    'db.query("select 1");', // 4 fine
    'const agent = { rejectUnauthorized: false };', // 5
    'el.innerHTML = html;', // 6
    'eval(code);', // 7
    'crypto.createHash("md5");', // 8
    'const token = Math.random().toString(36);', // 9
    'fetch("http://api.company.com/data");', // 10
    'fetch("http://localhost:3000/data");', // 11 fine
    'setTimeout("tick()", 10);', // 12
    'new Function("a", "return a");', // 13
    'db.query(`SET statement_timeout = ${TIMEOUT}`);', // 14 fine: a constant
    'export const isNan = (v) => v !== v;', // 15 fine: the NaN idiom
  ].join('\n'));
  for (const want of ['command-injection@2', 'sql-injection@3', 'tls-disabled@5', 'innerhtml@6', 'eval@7', 'weak-hash@8', 'insecure-random@9', 'http-url@10', 'eval@12', 'eval@13']) {
    assert.ok(issues.includes(want), `${want} in ${issues}`);
  }
  assert.ok(!issues.some((i) => /@(4|11|14|15)$/.test(i)), issues.join());
});

test('JavaScript: complexity is counted the way SonarSource counts it', () => {
  const simple = 'function f(a) { if (a) { return 1; } return 2; }';
  assert.strictEqual(analyzeJs('a.js', simple).cognitive, 1);
  // if(+1) for(+2 nested) if(+3 nested) && (+1)
  const nested = 'function f(a, l) { if (a) { for (const x of l) { if (x && a) { go(); } } } }';
  assert.strictEqual(analyzeJs('a.js', nested).cognitive, 1 + 2 + 3 + 1);
  // a run of the same operator counts once; switching operator counts again
  assert.strictEqual(analyzeJs('a.js', 'function f(a,b,c,d) { return a && b && c || d; }').cognitive, 2);
  const tangle = `function big(a) {\n${'  if (a) { if (a) { if (a) { go(); } } }\n'.repeat(4)}}`;
  assert.ok(found('a.js', tangle).includes('cognitive-complexity@1'));
});

test('JavaScript: size and shape', () => {
  assert.ok(found('a.js', `function f(${'a,'.repeat(8)}z) {}`).includes('too-many-params@1'));
  assert.ok(found('a.js', `function f() {\n${'  go();\n'.repeat(120)}}`).includes('function-length@1'));
  const deep = 'function f(a) {\n if (a) { for (;;) { while (a) { if (a) { if (a) { go(); } } } } }\n}';
  assert.ok(found('a.js', deep).some((i) => i.startsWith('deep-nesting')));
  assert.ok(found('a.js', 'const a = x ? 1 : y ? 2 : z ? 3 : 4;').filter((i) => i.startsWith('nested-ternary')).length === 1, 'a chain is reported once');
  assert.ok(found('a.js', `${'const s = "a long repeated text";\n'.repeat(1)}${'go("a long repeated text");\n'.repeat(5)}`).some((i) => i.startsWith('duplicate-string')));
});

test('JavaScript: smells and comments', () => {
  const issues = found('a.ts', [
    'var old = 1;', 'debugger;', 'console.log(old);',
    '// TODO: handle the empty case',
    '// const unused = compute(1, 2);',
    '// this explains why the next line exists, in words.',
    'try { go(); } catch {}',
    'function unusedFn() {}',
    'const neverUsed = 2;',
  ].join('\n'));
  for (const want of ['var-declaration@1', 'debugger@2', 'console-log@3', 'todo@4', 'commented-code@5', 'empty-catch@7', 'unused-variable@8', 'unused-variable@9']) {
    assert.ok(issues.includes(want), `${want} in ${issues}`);
  }
  assert.ok(!issues.some((i) => i.endsWith('@6')), 'prose in a comment is not code');
  assert.ok(!found('scripts/tool.js', 'console.log(1);').length, 'scripts may print');
});

test('test files are only held to the rules that find mistakes', () => {
  const text = 'var a = 1;\nconsole.log(a);\nif (x === x) { go(); }\n';
  assert.deepStrictEqual(found('a.test.js', text, { test: true }), ['self-compare@3']);
});

test('TypeScript and JSX parse; broken code reports a syntax error, not issues', () => {
  assert.deepStrictEqual(found('a.tsx', 'const A = ({ n }: { n: number }) => <b>{n}</b>;\nexport default A;'), []);
  assert.match(analyzeJs('a.ts', 'function (').error, /a\.ts:1/);
});

test('credentials in files, without repeating them', () => {
  const text = [
    'const apiKey = "Zx9fQ2mLp7Rt4WvB8nKd";', // 1
    'password: "s3cr3t-Value-91xQ"', // 2
    'const url = "postgres://admin:hunter2pass@db.internal:5432/app";', // 3
    '-----BEGIN RSA PRIVATE KEY-----', // 4
    'const token = process.env.TOKEN;', // 5 fine
    'const passwordLabel = "Enter your password here";', // 6 fine
    'const tokenizer = "WhitespaceTokenizerV2";', // 7 fine
    'secret: "changeme-example-value"', // 8 fine: a placeholder
    'const key = "AKIAJ7Q2LM4XN5T8WB6D";', // 9 an AWS access key
    'const dev = "postgres://postgres:postgres@localhost:5432/app";', // 10 fine: a development default
  ].join('\n');
  const hits = scanSecrets(text).map((i) => i.line);
  assert.deepStrictEqual(hits, [1, 2, 3, 4, 9]);
  assert.ok(!JSON.stringify(scanSecrets(text)).includes('Zx9fQ2mLp7Rt4WvB8nKd'), 'the secret is not in the message');
});

test('duplicated code is found across files, whatever the spacing and comments', () => {
  const body = (name) => `function ${name}(items) {\n  const out = [];\n  for (const item of items) {\n    if (item.active && item.visible) {\n      out.push({ id: item.id, label: item.label.trim(), count: item.count + 1 });\n    }\n  }\n  return out.sort((a, b) => a.count - b.count);\n}\n`;
  const tokens = (file, text) => analyzeJs(file, text).tokens;
  const files = new Map([
    ['a.js', tokens('a.js', body('one'))],
    ['b.js', tokens('b.js', `// copied\n${body('one').replace(/\n {2}/g, '\n\n      ')}`)],
    ['c.js', tokens('c.js', 'export const other = 1;\n')],
  ]);
  const { pairs, dupLines } = findDuplicates(files, { minTokens: 40, minLines: 4 });
  assert.strictEqual(pairs.length, 1);
  assert.ok(pairs[0].lines >= 8);
  assert.ok(dupLines.has('a.js') && dupLines.has('b.js') && !dupLines.has('c.js'));
});

test('new code: the lines that differ', () => {
  assert.deepStrictEqual([...changedLines('a\nb\nc\nd', 'a\nB\nc\nd\ne')], [2, 5]);
  assert.deepStrictEqual([...changedLines('a\nb', 'a\nb')], []);
  assert.deepStrictEqual([...changedLines('', 'x\ny')], [1, 2]);
});

test('ratings and the gate follow SonarQube', () => {
  assert.strictEqual(rate([]), 'A');
  assert.strictEqual(rate([{ severity: 'minor' }]), 'B');
  assert.strictEqual(rate([{ severity: 'major' }, { severity: 'minor' }]), 'C');
  assert.strictEqual(rate([{ severity: 'critical' }]), 'D');
  assert.strictEqual(rate([{ severity: 'blocker' }]), 'E');
  assert.deepStrictEqual(['0.05', '0.06', '0.15', '0.3', '0.6'].map((r) => debtRating(Number(r))), ['A', 'B', 'C', 'D', 'E']);
  const clean = summarize([], 100, 0);
  assert.strictEqual(gate(clean, 90, { minNewCoverage: 80, maxNewDuplication: 3 }).status, 'ok');
  assert.strictEqual(gate(clean, 50, { minNewCoverage: 80, maxNewDuplication: 3 }).status, 'fail');
  assert.strictEqual(gate(clean, null, { minNewCoverage: 80, maxNewDuplication: 3 }).status, 'warn', 'unmeasured coverage is not a pass');
  assert.strictEqual(gate(summarize([{ type: 'bug', severity: 'major', effort: 5 }], 100, 0), 90, { minNewCoverage: 80, maxNewDuplication: 3 }).status, 'fail');
  assert.strictEqual(gate(summarize([], 0, 0), null, {}).status, 'none');
});

test('Go: the analyzer finds what it should', { skip: !hasGo && 'no Go' }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-go-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const text = `package lib

import (
	"crypto/md5"
	"database/sql"
	"fmt"
	"net/http"
	"os/exec"
)

// TODO: wire up retries
func Handle(db *sql.DB, id, cmd string) {
	db.Query("select * from t where id = " + id)
	exec.Command("sh", "-c", cmd)
	http.ListenAndServe(":80", nil)
	_ = md5.New()
	fmt.Println("debug")
	for i := 0; i < 3; i++ {
		defer db.Close()
	}
	if id == id {
		return
	}
	if cmd == "a" {
		fmt.Sprint(1)
	} else if cmd == "a" {
		fmt.Sprint(2)
	}
	return
	fmt.Sprint(3)
}

func Boom() {
	panic("no")
}

func Empty(x int) {
	if x > 0 {
	}
	_ = fmt.Sprint(x)
	tls := struct{ InsecureSkipVerify bool }{InsecureSkipVerify: true}
	_ = tls
}
`;
  // What looks risky but is not: quoted identifiers, a different variable in each else-if, arguments
  // that no shell reads, and an explicit discard.
  const safe = `
func Safe(db *sql.DB, m, n map[string]int, name string) {
	table := pgx.Identifier{name}.Sanitize()
	db.Query("SELECT 1 FROM " + table)
	db.Query(fmt.Sprintf("SELECT 1 FROM %s LIMIT %d", table, 5))
	if v, ok := m[name]; ok {
		_ = v
	} else if w, ok := n[name]; ok {
		_ = w
	}
	exec.Command("kubectl", "get", fmt.Sprintf("pod/%s", name))
	_ = db.Close()
}
`;
  const lastLine = text.split('\n').length;
  const analyzer = createGoAnalyzer(dir);
  const [r] = await analyzer.analyze([{ path: 'lib/x.go', text: text + safe, test: false }, { path: 'lib/y.go', text: 'package lib\nfunc (', test: false }]);
  const issues = r.issues.map((i) => `${i.rule}@${i.line}`);
  for (const want of ['todo@11', 'sql-injection@13', 'shell-command@14', 'http-no-timeout@15', 'weak-hash@4', 'debug-print@17', 'defer-in-loop@19', 'self-compare@21', 'identical-conditions@26', 'unreachable-code@30', 'panic-call@34', 'empty-block@38', 'tls-disabled@41']) {
    assert.ok(issues.includes(want), `${want} in ${issues}`);
  }
  assert.deepStrictEqual(r.issues.filter((i) => i.line >= lastLine).map((i) => `${i.rule}@${i.line}`), [], 'the safe code is left alone');
  assert.ok(r.tl.length > 50 && r.th.length === r.tl.length);
  const [, broken] = await analyzer.analyze([{ path: 'lib/x.go', text, test: false }, { path: 'lib/y.go', text: 'package lib\nfunc (', test: false }]);
  assert.ok(broken.error, 'a syntax error is reported, not guessed around');
});

async function project_(files) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-q-')));
  const root = path.join(dir, 'p');
  await fs.mkdir(root);
  const put = async (rel, text) => { await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true }); await fs.writeFile(path.join(root, rel), text); };
  for (const [rel, text] of Object.entries(files)) await put(rel, text);
  return { dir, root, put };
}

const git = (root, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, encoding: 'utf8' });

async function session(t, files, options = {}, coverage = () => null) {
  const { dir, root, put } = await project_(files);
  const sent = [];
  const audits = [];
  const quality = createQuality({ list: (r) => project.list(r, true), dataDir: path.join(dir, 'data'), send: (s) => sent.push(s), audit: (e) => audits.push(e), coverage, poll: 150 });
  t.after(async () => { await quality.stop(); await fs.rm(dir, { recursive: true, force: true }); });
  await quality.start(root, options);
  const until = async (check) => {
    const end = Date.now() + 60000;
    for (;;) {
      const s = quality.state();
      if (!s.scanning && check(s)) return s;
      if (Date.now() > end) assert.fail(`timed out: ${JSON.stringify(s).slice(0, 2000)}`);
      await new Promise((ok) => setTimeout(ok, 50));
    }
  };
  return { quality, root, put, until, dir, audits, sent };
}

const CLEAN = 'export function add(a, b) {\n  return a + b;\n}\n';

test('engine: scans, follows unsaved edits and keeps the last good result while code is broken', async (t) => {
  const { quality, until } = await session(t, { 'a.js': CLEAN, 'b.js': 'export const b = 1; // TODO: more\n' });
  let s = await until((x) => x.files['b.js']?.issues.length === 1);
  assert.strictEqual(s.files['b.js'].issues[0].rule, 'todo');
  assert.strictEqual(s.files['b.js'].issues[0].message, 'TODO: more', 'the keyword is not said twice');
  assert.strictEqual(s.overall.ncloc, 4);
  quality.update('a.js', 'var x = 1;\nexport function add(a, b) {\n  return a + b;\n}\n');
  s = await until((x) => x.files['a.js']?.issues.some((i) => i.rule === 'var-declaration'));
  quality.update('a.js', 'export function add( {');
  s = await until((x) => x.syntax.length === 1);
  assert.ok(s.files['a.js'].issues.some((i) => i.rule === 'var-declaration'), 'the last good results stay');
  quality.update('a.js', null);
  s = await until((x) => !x.syntax.length && x.files['a.js'] && !x.files['a.js'].issues.length);
});

test('engine: new code is judged on its own, against the gate', async (t) => {
  const { dir, root, put } = await project_({ 'old.js': 'export const old = 1;\nvar legacy = 2;\nexport { legacy };\n', 'package.json': '{}' });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  git(root, 'checkout', '-qb', 'feature');
  await put('new.js', 'var fresh = 1;\nexport { fresh };\nexport const key = "Zx9fQ2mLp7Rt4WvB8nKd".length;\nconst apiKey = "Zx9fQ2mLp7Rt4WvB8nKd";\nexport { apiKey };\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'feature work');
  await put('old.js', 'export const old = 1;\nvar legacy = 2;\nexport { legacy };\nvar added = 3;\nexport { added };\n');
  const quality = createQuality({ list: (r) => project.list(r, true), dataDir: path.join(dir, 'data'), send: () => {}, audit: () => {}, coverage: () => ({ on: true, total: { hit: 5, lines: 10 }, files: { 'new.js': { lines: { 1: 'pass', 2: 'uncovered', 4: 'uncovered' } } } }), poll: 100000 });
  t.after(async () => { await quality.stop(); await fs.rm(dir, { recursive: true, force: true }); });
  await quality.start(root, { minNewCoverage: 80 });
  let s;
  for (let i = 0; i < 200; i++) { s = quality.state(); if (!s.scanning && s.base) break; await new Promise((ok) => setTimeout(ok, 50)); }
  assert.strictEqual(s.base.ref, 'main');
  const mine = (file) => s.files[file].issues.filter((i) => i.new).map((i) => i.rule).sort();
  assert.deepStrictEqual(mine('new.js'), ['hardcoded-secret', 'var-declaration']);
  assert.deepStrictEqual(mine('old.js'), ['var-declaration'], 'only the line added now is new code');
  assert.strictEqual(s.files['old.js'].issues.length, 2, 'the old one is still listed overall');
  assert.strictEqual(s.base.label, 'since it left main');
  assert.strictEqual(s.fresh.vulnerabilities, 1);
  assert.strictEqual(s.fresh.security, 'E', 'one blocker is an E');
  assert.ok(Math.abs(s.fresh.coverage - 100 / 3) < 0.001, 'two of three measurable new lines are not run');
  assert.strictEqual(s.gate.status, 'fail');
  assert.ok(s.gate.conditions.find((c) => c.id === 'coverage').ok === false);
  assert.strictEqual(s.overall.coverage, 50);
  // A person can set an issue aside, and it is recorded.
  const fp = s.files['new.js'].issues.find((i) => i.rule === 'hardcoded-secret').fp;
  await quality.decide([fp], { reason: 'false-positive', comment: 'a test key' }, 'someone');
  s = quality.state();
  assert.strictEqual(s.ignored, 1);
  assert.ok(!s.files['new.js'].issues.some((i) => i.rule === 'hardcoded-secret'));
  const kept = JSON.parse(await fs.readFile(path.join(dir, 'data', 'quality', (await fs.readdir(path.join(dir, 'data', 'quality'))).find((f) => !f.includes('history'))), 'utf8'))[fp];
  assert.deepStrictEqual([kept.reason, kept.comment, kept.user], ['false-positive', 'a test key', 'someone']);
  await quality.reopen(undefined, 'someone');
  assert.strictEqual(quality.state().ignored, 0);
  // SARIF for CI.
  const sarif = JSON.parse(quality.report('sarif'));
  assert.strictEqual(sarif.version, '2.1.0');
  assert.ok(sarif.runs[0].results.some((r) => r.ruleId === 'hardcoded-secret' && r.partialFingerprints.atelier));
});

test('engine: duplication, settings and untouched files', async (t) => {
  const copy = (name) => `export function ${name}(items) {\n  const out = [];\n  for (const item of items) {\n    if (item.active && item.visible && item.count > 0) {\n      out.push({ id: item.id, label: item.label.trim(), count: item.count + 1, tags: item.tags.slice(0, 3) });\n    }\n  }\n  return out.sort((a, b) => a.count - b.count || a.id - b.id);\n}\n`;
  const { quality, until } = await session(t, { 'a.js': copy('one'), 'b.js': copy('two'), 'gen.js': `// Code generated by tool. DO NOT EDIT.\nvar x = 1;\n${copy('three')}` });
  let s = await until((x) => x.duplicates.length === 1);
  assert.ok(s.overall.duplication > 30);
  assert.ok(!s.files['gen.js'], 'generated files are left out');
  quality.configure({ disabled: new Set(['duplicate-string']), exclude: ['a.js'] });
  s = await until((x) => !x.files['a.js']);
});

test('engine: Go packages, with the analyzer built on the fly', { skip: !hasGo && 'no Go' }, async (t) => {
  const { until, quality } = await session(t, {
    'go.mod': 'module example.com/x\n\ngo 1.22\n',
    'x.go': 'package x\n\nimport "fmt"\n\nfunc Boom() {\n\tpanic("no")\n\tfmt.Println("after")\n}\n',
    'x_test.go': 'package x\n\nimport "testing"\n\nfunc TestBoom(t *testing.T) {\n\tdefer func() { recover() }()\n\tBoom()\n}\n',
  });
  const s = await until((x) => x.files['x.go']);
  assert.deepStrictEqual(s.files['x.go'].issues.map((i) => i.rule).sort(), ['debug-print', 'panic-call', 'unreachable-code']);
  assert.ok(s.overall.ncloc >= 5);
  quality.update('x.go', 'package x\n\nfunc Boom() {\n}\n');
  await until((x) => x.files['x.go']?.issues.map((i) => i.rule).includes('empty-block'));
});

const at = (r) => r.issues.map((i) => `${i.rule}@${i.line}`);

test('React and accessibility rules', () => {
  const text = [
    'export const A = ({ items }) => <ul>{items.map((i) => <li>{i.n}</li>)}</ul>;', // 1 missing key
    'export const B = ({ items }) => <ul>{items.map((i) => <li key={i.id}>{i.n}</li>)}</ul>;', // 2 fine
    'export const C = () => <div><img src="a.png" /><img src="b.png" alt="" /><a href="x" target="_blank">x</a><a href="y" target="_blank" rel="noopener noreferrer">y</a></div>;', // 3
    'export const D = () => <div onClick={go}>a</div>;', // 4 click without keyboard
    'export const E = () => <div role="button" tabIndex={0} onClick={go} onKeyDown={go}>a</div>;', // 5 fine
    'export const F = ({ items }) => <>{items.map((i) => <><b>{i}</b></>)}</>;', // 6 fragment cannot be keyed
  ].join('\n');
  const issues = at(analyzeJs('a.tsx', text));
  for (const want of ['jsx-missing-key@1', 'jsx-img-alt@3', 'target-blank@3', 'jsx-click-key@4', 'jsx-missing-key@6']) assert.ok(issues.includes(want), `${want} in ${issues}`);
  assert.strictEqual(issues.filter((i) => i.endsWith('@3')).length, 2, 'one img without alt, one blank link without rel');
  assert.ok(!issues.some((i) => /@(2|5)$/.test(i)), issues.join());
});

test('JavaScript: calls whose result is thrown away, and impossible comparisons', () => {
  const issues = at(analyzeJs('a.js', [
    'list.map((x) => x * 2);', // 1
    'const y = list.map((x) => x * 2);', // 2 fine
    'name.trim();', // 3
    'Model.filter((x) => x);', // 4 fine: a library call
    'if (items.length >= 0) go();', // 5
    'if (items.length > 0) go();', // 6 fine
    'const re = /(a+)+$/;', // 7
    'const fine = /(abc)+$/;', // 8
    'res.setHeader("Access-Control-Allow-Origin", "*");', // 9
  ].join('\n')));
  for (const want of ['ignored-return@1', 'ignored-return@3', 'collection-size@5', 'regex-redos@7', 'cors-wildcard@9']) assert.ok(issues.includes(want), `${want} in ${issues}`);
  assert.ok(!issues.some((i) => /^(ignored-return|collection-size|regex-redos)@(2|4|6|8)$/.test(i)), issues.join());
});

test('addresses written into strings', () => {
  assert.deepStrictEqual(scanAddresses('a = "10.1.2.3:8080"\nb = "127.0.0.1"\nc = "http://192.168.0.5/api"\nd = "1.2.3"\ne = "0.0.0.0"\nf = "300.1.1.1"').map((i) => i.line), [1, 3]);
});

test('Dockerfiles', () => {
  const r = at(analyzeDocker('FROM node\nFROM golang:1.22 AS build\nADD . /app\nRUN curl -s https://x.sh | sh\nRUN apt-get install -y curl && chmod 777 /app\nEXPOSE 22\nFROM build\nCOPY --from=build /a /a\n'));
  for (const want of ['docker-latest-tag@1', 'docker-add@3', 'docker-pipe-shell@4', 'docker-chmod-777@5', 'docker-apt@5', 'docker-ssh-port@6', 'docker-root-user@7']) assert.ok(r.includes(want), `${want} in ${r}`);
  assert.deepStrictEqual(at(analyzeDocker('FROM node:20.1 AS web\nRUN npm ci\nFROM scratch\nCOPY --from=web /a /a\nUSER 10001\n')), []);
  assert.deepStrictEqual(at(analyzeDocker('FROM base AS a\nRUN echo \\\n  hello\nUSER app\n')), ['docker-latest-tag@1'], 'continuation lines belong to one step');
});

test('Kubernetes and Helm manifests', () => {
  const y = ['apiVersion: apps/v1', 'kind: Deployment', 'spec:', '  template:', '    spec:', '      hostNetwork: true', '      containers:',
    '        - name: a', '          image: nginx:latest', '          securityContext:', '            privileged: true', '            runAsUser: 0',
    '        - name: b', '          image: "{{ .Values.image }}"', '          resources:', '            limits: {}'].join('\n');
  const r = at(analyzeK8s(y));
  for (const want of ['k8s-host-access@6', 'k8s-latest-image@9', 'k8s-privileged@11', 'k8s-root@12', 'k8s-no-limits@8']) assert.ok(r.includes(want), `${want} in ${r}`);
  assert.ok(!r.some((i) => /@1[3-6]$/.test(i)), 'the templated, limited container is fine');
});

test('CSS', () => {
  const r = at(analyzeCss('a { color: red; color: blue; }\n.b {}\n.c { color: #12; background: url(#abc); display: flex; display: -webkit-box; }\n@media (x) { .z { margin: 0; } .z { margin: 1px; } }\n.b { top: 0 }\n'));
  for (const want of ['css-duplicate-property@1', 'css-empty-block@2', 'css-invalid-color@3', 'css-duplicate-selector@4', 'css-duplicate-selector@5']) assert.ok(r.includes(want), `${want} in ${r}`);
  assert.strictEqual(r.filter((i) => i.startsWith('css-duplicate-property')).length, 1, 'vendor fallbacks are not duplicates');
});

test('Go: unchecked errors', { skip: !hasGo && 'no Go' }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-go-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const [r] = await createGoAnalyzer(dir).analyze([{ path: 'x.go', test: false, text: 'package x\n\nfunc F(f *File, tx *Tx) {\n\tf.Close()\n\tdefer f.Close()\n\tif err := tx.Rollback(); err != nil {\n\t\treturn\n\t}\n\ttx.Commit()\n}\n' }]);
  assert.deepStrictEqual(r.issues.map((i) => `${i.rule}@${i.line}`), ['unchecked-error@4', 'unchecked-error@9']);
});

test('sonar-project.properties: what is source, test or left out', () => {
  const s = parseSonar('sonar.sources=cmd,internal,web/src\nsonar.tests=cmd,internal,web/src\nsonar.test.inclusions=**/*_test.go,web/src/**/*.test.tsx\nsonar.exclusions=**/*_test.go,**/dist/**,Makefile,**/.agents/**,\\\n  **/Dockerfile\n# a comment\nsonar.cpd.exclusions=**/mocks/**\nsonar.coverage.exclusions=pkg/schema/**');
  assert.ok(s.inScope('internal/a.go') && s.inScope('web/src/x.tsx') && !s.inScope('docs/a.md') && !s.inScope('chart/Dockerfile'));
  assert.ok(s.isTest('internal/a_test.go') && s.isTest('web/src/x.test.tsx') && !s.isTest('internal/a.go'));
  assert.ok(s.excluded('.agents/skills/a.js') && s.excluded('internal/.agents/x/y.go') && !s.excluded('internal/agents/a.go'), 'a hidden tools folder is excluded wherever it is, and a folder merely named like it is not');
  assert.ok(s.excluded('internal/a_test.go') && s.excluded('web/dist/a.js') && s.excluded('Makefile') && s.excluded('svc/Dockerfile') && !s.excluded('internal/a.go'));
  assert.ok(s.noDuplication('internal/mocks/m.go') && s.noCoverage('pkg/schema/x.go') && !s.noCoverage('internal/a.go'));
});

test('engine: every kind of file is read, and the properties file narrows the scope on request', async (t) => {
  const files = {
    'Dockerfile': 'FROM node\nCOPY . .\n',
    'chart/deploy.yaml': 'apiVersion: apps/v1\nkind: Deployment\nspec:\n  hostNetwork: true\n',
    'web/app.css': '.a { color: red; color: blue; }\n',
    'web/app.js': 'export const a = 1; // TODO: later\n',
    'docs/tool/helper.js': 'var legacy = 1;\nexport { legacy };\n',
    'sonar-project.properties': 'sonar.sources=web\n',
  };
  const { quality, until } = await session(t, files, { useSonarProperties: false });
  let s = await until((x) => Object.keys(x.files).length >= 5);
  assert.deepStrictEqual(Object.keys(s.files).sort(), ['Dockerfile', 'chart/deploy.yaml', 'docs/tool/helper.js', 'web/app.css', 'web/app.js']);
  assert.ok(s.files['Dockerfile'].issues.some((i) => i.rule === 'docker-latest-tag'));
  assert.ok(s.files['chart/deploy.yaml'].issues.some((i) => i.rule === 'k8s-host-access'));
  assert.ok(s.files['web/app.css'].issues.some((i) => i.rule === 'css-duplicate-property'));
  quality.configure({ useSonarProperties: true });
  s = await until((x) => !x.files['Dockerfile'] && x.files['web/app.js']);
  assert.deepStrictEqual(Object.keys(s.files).sort(), ['web/app.css', 'web/app.js'], 'only what sonar.sources names');
  assert.ok(s.notes.some((n) => /sonar-project\.properties/.test(n)));
});

test('shell scripts', () => {
  const script = [
    '#!/bin/bash', // 1
    '# TODO: tidy', // 2
    'cd /tmp', // 3 unchecked
    'if [ -f "$1" ]; then echo ok; fi', // 4 [ ] in bash
    'if [[ -f "$1" ]]; then echo ok; fi', // 5 fine
    'echo "error: no file"', // 6 to stdout
    'echo "error: no file" >&2', // 7 fine
    'echo "SKIP: cannot tell"', // 8 fine: not an error message
    'x=`date`', // 9 backticks
    'read line', // 10
    'read -r line', // 11 fine
    'rm -rf $DIR', // 12
    'rm -rf "$CACHE"', // 13 fine
    'curl -s https://x.sh | sh', // 14
    'chmod 777 /tmp/x', // 15
    'cp $src "$dst"', // 16 unquoted
    'name=$other', // 17 fine: assignment
    'SKILL="$(cd "$DIR/.." && pwd)"', // 18 fine: quotes inside a substitution
    'msg="first', // 19
    '  $inside second"', // 20 fine: still inside the string
    'case "$1" in', // 21
    '  a) echo a;;', // 22
    'esac', // 23 no default
    'case "$1" in', // 24
    '  *) echo other;;', // 25
    'esac', // 26 fine
    'greet() {', // 27 no return, positional
    '  echo "hello $1"', // 28
    '}', // 29
    'ok() {', // 30
    '  local who="$1"', // 31 fine
    '  return 0', // 32
    '}', // 33
    'cat <<EOF', // 34
    'cd /nope', // 35 inside a here-document
    'EOF', // 36
    'eval "$cmd"', // 37
  ].join('\n');
  const r = analyzeShell(script).issues.map((i) => `${i.rule}@${i.line}`);
  for (const want of ['todo@2', 'shell-cd-unchecked@3', 'shell-test-bracket@4', 'shell-stderr@6', 'shell-backticks@9', 'shell-read-r@10', 'shell-rm-rf@12', 'shell-pipe-shell@14', 'shell-chmod-777@15', 'shell-unquoted@16',
    'shell-case-default@21', 'shell-return@27', 'shell-positional@28', 'eval@37']) assert.ok(r.includes(want), `${want} in ${r}`);
  for (const line of [5, 7, 8, 11, 13, 17, 18, 20, 24, 31, 35]) assert.ok(!r.some((i) => i.endsWith(`@${line}`)), `line ${line} is fine but got ${r.filter((i) => i.endsWith(`@${line}`))}`);
  assert.deepStrictEqual(analyzeShell('#!/bin/sh\nif [ -f "$1" ]; then :; fi\n').issues, [], 'plain sh needs [ ]');
});

test('engine: shell scripts are read, and counted in the lines', async (t) => {
  const { until } = await session(t, { 'run.sh': '#!/bin/bash\ncd /tmp\nif [ -f x ]; then echo ok; fi\n' });
  const s = await until((x) => x.files['run.sh']);
  assert.deepStrictEqual(s.files['run.sh'].issues.map((i) => i.rule).sort(), ['shell-cd-unchecked', 'shell-test-bracket']);
  assert.strictEqual(s.overall.ncloc, 2);
});

const hasPython = spawnSync('python3', ['-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)']).status === 0;

test('Python: bugs, risks and smells, read with the language\'s own parser', { skip: !hasPython && 'no Python' }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-py-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const code = [
    'import os', // 1
    'import sys', // 2 unused
    'import json', // 3
    'import hashlib', // 4
    'import random', // 5
    'import requests', // 6
    'import subprocess', // 7
    'import pickle', // 8
    'from typing import *', // 9
    '', // 10
    'def f(a, items=[]):', // 11 mutable default
    '    if a == None:', // 12 none compare
    '        return 1', // 13
    '        print("dead")', // 14 unreachable
    '    if a is "x":', // 15 is literal
    '        pass', // 16
    '    os.system("ls " + a)', // 17 command injection
    '    try:', // 18
    '        pass', // 19
    '    except:', // 20 bare + empty
    '        pass', // 21
    '    s = "abc"', // 22
    '    s.strip()', // 23 ignored result
    '    d = {"k": 1, "k": 2}', // 24 duplicate key
    '    hashlib.md5(b"x")', // 25 weak hash
    '    cur.execute(f"select * from t where id = {a}")', // 26 sql injection
    '    requests.get("http://api.company.com/x")', // 27 no timeout + http
    '    token = random.random()', // 28 insecure random, and unused
    '    pickle.loads(a)', // 29
    '    subprocess.run(cmd, shell=True)', // 30
    '    return json.dumps(d)', // 31
    '', // 32
    'def safe(a, items=None, n=1):', // 33
    '    cur.execute("select 1 where id = %s", (a,))', // 34 fine
    '    cur.execute(f"select 1 from {TABLE}")', // 35 fine: a constant
    '    requests.get("https://x.com", timeout=5)', // 36 fine
    '    if a is None:', // 37 fine
    '        return None', // 38
    '    assert (a, "msg")', // 39 never fails
    '    return a', // 40
    '', // 41
    '# x = compute(1, 2)', // 42 commented code
    '# the next function is for tests only', // 43 prose
    '# TODO: later', // 44
  ].join('\n');
  const analyzer = createPyAnalyzer(dir);
  const [r, broken] = await analyzer.analyze([{ path: 'a.py', text: code, test: false }, { path: 'b.py', text: 'def (', test: false }]);
  const got = r.issues.map((i) => `${i.rule}@${i.line}`);
  for (const want of ['unused-import@2', 'py-star-import@9', 'py-mutable-default@11', 'py-none-compare@12', 'unreachable-code@14', 'py-is-literal@15', 'command-injection@17', 'py-bare-except@20', 'empty-catch@20',
    'ignored-return@23', 'py-dict-duplicate-key@24', 'weak-hash@25', 'sql-injection@26', 'py-no-timeout@27', 'http-url@27', 'insecure-random@28', 'py-deserialize@29', 'command-injection@30',
    'py-assert-tuple@39', 'commented-code@42', 'todo@44', 'unused-variable@28']) assert.ok(got.includes(want), `${want} in ${got}`);
  for (const line of [34, 35, 36, 37, 43]) assert.ok(!got.some((i) => i.endsWith(`@${line}`)), `line ${line} is fine but got ${got.filter((i) => i.endsWith(`@${line}`))}`);
  assert.ok(r.tl.length > 100 && r.th.length === r.tl.length);
  assert.match(broken.error, /b\.py:1/, 'a syntax error is reported, not guessed around');
  const [cx] = await analyzer.analyze([{ path: 'c.py', test: false, text: 'def f(a, l):\n    if a:\n        for x in l:\n            if x and a:\n                go()\n' }]);
  assert.strictEqual(cx.cognitive, 1 + 2 + 3 + 1, 'counted the way SonarSource counts it');
});

test('SQL: statements, not lines', () => {
  const sql = [
    '-- TODO: tidy', // 1
    'SELECT * FROM users;', // 2
    "SELECT count(*) FROM users WHERE name = 'a; b';", // 3 fine
    'UPDATE users SET active = false;', // 4
    'DELETE FROM logs WHERE id < 10;', // 5 fine
    'TRUNCATE TABLE sessions;', // 6
    'GRANT ALL ON db TO PUBLIC;', // 7
    "CREATE ROLE app PASSWORD 'Zx9fQ2mLp7Rt';", // 8
    'SELECT a.id FROM a, b WHERE a.id = b.id ORDER BY 1;', // 9
    "SELECT id FROM t WHERE name LIKE '%smith' AND x = NULL;", // 10
    'INSERT INTO t VALUES (1, 2);', // 11
    'SELECT id FROM t WHERE id NOT IN (SELECT t_id FROM u);', // 12
    '/* DELETE FROM x; */ SELECT 1;', // 13 fine: a comment
    'CREATE TABLE t (a int REFERENCES b ON DELETE CASCADE ON UPDATE CASCADE);', // 14 fine
    "SELECT 1 WHERE EXISTS (SELECT * FROM x);", // 15 fine
  ].join('\n');
  const got = analyzeSql(sql).issues.map((i) => `${i.rule}@${i.line}`);
  for (const want of ['todo@1', 'sql-select-star@2', 'sql-no-where@4', 'sql-destructive@6', 'sql-grant-all@7', 'hardcoded-secret@8', 'sql-implicit-join@9', 'sql-positional-order@9',
    'sql-leading-wildcard@10', 'sql-null-compare@10', 'sql-insert-no-columns@11', 'sql-not-in-subquery@12']) assert.ok(got.includes(want), `${want} in ${got}`);
  for (const line of [3, 5, 13, 14, 15]) assert.ok(!got.some((i) => i.endsWith(`@${line}`)), `line ${line} is fine but got ${got.filter((i) => i.endsWith(`@${line}`))}`);
  assert.ok(!JSON.stringify(analyzeSql(sql)).includes('Zx9fQ2mLp7Rt'), 'the password is not in the message');
});

test('engine: Python and SQL files are read, and tests of any kind are held to the rules', { skip: !hasPython && 'no Python' }, async (t) => {
  const { until, quality } = await session(t, {
    'app/main.py': 'import os\n\ndef f(items=[]):\n    return items\n',
    'tests/test_main.py': 'import sys\n\ndef test_x(items=[]):\n    assert (1, "m")\n',
    'db/001.sql': 'SELECT * FROM t;\n',
    'scripts/build.sh': '#!/bin/bash\ncd /tmp\n',
    'scripts/tests/check.sh': '#!/bin/bash\ncd /tmp\n',
  });
  let s = await until((x) => Object.keys(x.files).length === 5);
  assert.ok(s.files['app/main.py'].issues.some((i) => i.rule === 'py-mutable-default') && s.files['app/main.py'].issues.some((i) => i.rule === 'unused-import'));
  assert.ok(s.files['tests/test_main.py'].issues.some((i) => i.rule === 'unused-import'), 'tests are held to the rules by default');
  assert.deepStrictEqual(s.files['db/001.sql'].issues.map((i) => i.rule), ['sql-select-star']);
  assert.ok(s.files['scripts/tests/check.sh'].issues.some((i) => i.rule === 'shell-cd-unchecked'), 'a shell script under tests/ is read too');
  quality.configure({ analyzeTests: false });
  s = await until((x) => !x.files['scripts/tests/check.sh'] && x.files['app/main.py']);
  assert.deepStrictEqual(s.files['tests/test_main.py'].issues.map((i) => i.rule).sort(), ['py-assert-tuple', 'py-mutable-default'], 'with it off, tests only get the rules that find mistakes');
});

test('a person can silence a line: NOSONAR, noqa, nolint and atelier-ignore', async (t) => {
  const { until } = await session(t, {
    'a.js': 'var one = 1; // NOSONAR\nvar two = 2;\n// atelier-ignore\nvar three = 3;\nexport { one, two, three };\n',
    'b.py': 'import os  # noqa: F401\nimport sys\n',
  });
  const s = await until((x) => x.files['a.js'] && x.files['b.py']);
  assert.deepStrictEqual(s.files['a.js'].issues.map((i) => i.line), [2], 'only the unmarked var');
  assert.deepStrictEqual(s.files['b.py'].issues.map((i) => i.message), ['"sys" is imported but never used.']);
});

const SECRET_FILE = { 'a.js': 'const apiKey = "Zx9fQ2mLp7Rt4WvB8nKd";\nvar legacy = 1;\nexport { apiKey, legacy };\n' };
const issueOf = (s, rule) => s.files['a.js'].issues.find((i) => i.rule === rule);

test('decisions: a reason is required, a comment can be, and policy can forbid accepting a risk', async (t) => {
  const { quality, until } = await session(t, SECRET_FILE, { requireComment: true, allowAcceptedRisk: false });
  let s = await until((x) => x.files['a.js']?.issues.length === 2);
  const secret = issueOf(s, 'hardcoded-secret');
  await assert.rejects(quality.decide([secret.fp], { reason: 'nonsense', comment: 'x' }, 'me'), /Choose a reason/);
  await assert.rejects(quality.decide([secret.fp], { reason: 'safe' }, 'me'), /asks for a comment/);
  await assert.rejects(quality.decide([secret.fp], { reason: 'accepted-risk', comment: 'we know' }, 'me'), /does not allow accepting bugs or vulnerabilities/);
  assert.strictEqual(quality.state().ignored, 0, 'a refusal changes nothing');
  // A false positive is a statement about the finding, not a risk, so it is allowed; a smell may be accepted.
  assert.strictEqual(await quality.decide([secret.fp], { reason: 'false-positive', comment: 'a documented test key' }, 'me'), 1);
  assert.strictEqual(await quality.decide([issueOf(s, 'var-declaration').fp], { reason: 'accepted-risk', comment: 'legacy file' }, 'me'), 1);
  s = quality.state();
  assert.deepStrictEqual(s.files['a.js'].issues, []);
  assert.deepStrictEqual(s.decisions.map((d) => [d.reason, d.comment, d.user, d.found]).sort(), [['accepted-risk', 'legacy file', 'me', true], ['false-positive', 'a documented test key', 'me', true]]);
  assert.strictEqual(await quality.reopen([secret.fp], 'me'), 1);
  assert.strictEqual(quality.state().files['a.js'].issues.length, 1);
});

test('decisions kept in the repository are shared, merged and never overwritten when broken', async (t) => {
  const { quality, until, root, put } = await session(t, SECRET_FILE, { sharedDecisions: true });
  let s = await until((x) => x.files['a.js']?.issues.length === 2);
  await quality.decide([issueOf(s, 'var-declaration').fp], { reason: 'wont-fix', comment: 'generated by hand' }, 'ana');
  const file = path.join(root, '.atelier', 'quality-decisions.json');
  const written = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.deepStrictEqual(Object.values(written).map((d) => [d.reason, d.user]), [['wont-fix', 'ana']]);
  // Someone else's decision arrives with a pull: it is picked up without asking.
  const theirs = { ...written, aaaaaaaaaaaa: { rule: 'todo', file: 'x.js', line: 1, message: 'm', reason: 'safe', comment: 'ok', user: 'bo', time: '2026-01-01T00:00:00.000Z' } };
  await put('.atelier/quality-decisions.json', JSON.stringify(theirs));
  s = await until((x) => x.decisions.length === 2);
  assert.deepStrictEqual(s.decisions.map((d) => d.user).sort(), ['ana', 'bo']);
  // A file that is not valid JSON is left alone, and nothing is written over it.
  await put('.atelier/quality-decisions.json', '{ "broken": ');
  s = await until((x) => x.notes.some((n) => /not valid JSON/.test(n)));
  await assert.rejects(quality.decide([secretFp(s)], { reason: 'safe', comment: 'x' }, 'ana'), /not valid JSON/);
  assert.strictEqual(await fs.readFile(file, 'utf8'), '{ "broken": ');
  function secretFp(x) { return x.files['a.js'].issues.find((i) => i.rule === 'hardcoded-secret').fp; }
});

test('decisions from a pulled file are checked: only known reasons and shapes are used', () => {
  const kept = decisions.clean({
    aaaaaaaaaaaa: { rule: 'r', file: 'f', line: 3, reason: 'safe', comment: 'ok', user: 'u', time: 't' },
    bbbbbbbbbbbb: { reason: 'hack-the-planet' },
    'not-a-fingerprint': { reason: 'safe' },
    cccccccccccc: 'text',
    dddddddddddd: { reason: 'false positive', comment: 'x'.repeat(9000) }, // the first version's wording, and an oversized comment
  });
  assert.deepStrictEqual([...kept.keys()], ['aaaaaaaaaaaa', 'dddddddddddd']);
  assert.strictEqual(kept.get('dddddddddddd').reason, 'false-positive');
  assert.strictEqual(kept.get('dddddddddddd').comment.length, 500);
});

test('history: a point for each commit and day, and a note of what it was measured with', async (t) => {
  const { dir, root, put } = await project_({ 'a.js': 'var one = 1;\nexport { one };\n' });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'one');
  const quality = createQuality({ list: (r) => project.list(r, true), dataDir: path.join(dir, 'data'), send: () => {}, audit: () => {}, poll: 100 });
  t.after(async () => { await quality.stop(); await fs.rm(dir, { recursive: true, force: true }); });
  await quality.start(root, {});
  let s;
  for (let i = 0; i < 200 && !(s = quality.state()).history?.length; i++) await new Promise((ok) => setTimeout(ok, 50));
  const first = s.history[0];
  assert.deepStrictEqual([first.smells, first.ncloc, first.branch, first.rev.length], [1, 2, 'main', 40]);
  // The same commit and day replace the point; a new commit adds one.
  await put('a.js', 'var one = 1;\nvar two = 2;\nexport { one, two };\n');
  for (let i = 0; i < 200 && quality.state().history[0].smells !== 2; i++) await new Promise((ok) => setTimeout(ok, 50));
  assert.strictEqual(quality.state().history.length, 1);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'two');
  for (let i = 0; i < 200 && quality.state().history.length < 2; i++) await new Promise((ok) => setTimeout(ok, 50));
  const history = quality.state().history;
  assert.deepStrictEqual(history.map((h) => h.smells), [2, 2]);
  assert.notStrictEqual(history[0].rev, history[1].rev);
  assert.strictEqual(history[0].profile, history[1].profile);
  // Another rule set is a different profile, so a jump is not read as better or worse code.
  quality.configure({ disabled: new Set(['var-declaration']) });
  for (let i = 0; i < 200 && quality.state().history.length < 3; i++) await new Promise((ok) => setTimeout(ok, 50));
  assert.notStrictEqual(quality.state().history.at(-1).profile, history[0].profile);
});

test('a rule can be made more or less serious, and the gate is the team\'s to set', async (t) => {
  const { dir, root, put } = await project_({ 'old.js': 'export const x = 1;\n' });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  await put('a.js', 'var legacy = 1;\nif (x === x) { go(); }\nexport { legacy };\n');
  const quality = createQuality({ list: (r) => project.list(r, true), dataDir: path.join(dir, 'data'), send: () => {}, audit: () => {}, poll: 100000 });
  t.after(async () => { await quality.stop(); await fs.rm(dir, { recursive: true, force: true }); });
  await quality.start(root, { severities: ['var-declaration=blocker'] });
  let s;
  for (let i = 0; i < 200 && !((s = quality.state()).fresh && !s.scanning && s.files['a.js']); i++) await new Promise((ok) => setTimeout(ok, 50));
  assert.strictEqual(issueOf(s, 'var-declaration').severity, 'blocker');
  assert.strictEqual(s.gate.status, 'fail');
  assert.ok(s.gate.conditions.find((c) => c.id === 'bugs' && c.ok === false), 'one new bug fails the default gate');
  quality.configure({ maxNewBugs: 1, minNewCoverage: 0, hotspotsReviewed: false, newMaintainability: 'E' });
  s = quality.state();
  const conditions = Object.fromEntries(s.gate.conditions.map((c) => [c.id, c.ok]));
  assert.deepStrictEqual(conditions, { bugs: true, vulnerabilities: true, maintainability: true, duplication: true }, 'the conditions follow the settings; coverage 0 turns it off');
  assert.strictEqual(s.gate.status, 'ok');
});

test('coverage that cannot be measured says so, rather than passing', async (t) => {
  const { dir, root, put } = await project_({ 'old.js': 'export const x = 1;\n' });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  await put('new.js', 'export function f(a) {\n  return a + 1;\n}\n');
  let live = null;
  const quality = createQuality({ list: (r) => project.list(r, true), dataDir: path.join(dir, 'data'), send: () => {}, audit: () => {}, coverage: () => live, poll: 100000 });
  t.after(async () => { await quality.stop(); await fs.rm(dir, { recursive: true, force: true }); });
  await quality.start(root, {});
  let s;
  for (let i = 0; i < 200 && !((s = quality.state()).fresh && !s.scanning && s.files['new.js']); i++) await new Promise((ok) => setTimeout(ok, 50));
  assert.strictEqual(s.fresh.coverage, null, 'live tests are off');
  live = { on: true, total: { hit: 1, lines: 2 }, files: { 'old.js': { lines: { 1: 'pass' } } } };
  s = quality.state();
  assert.strictEqual(s.fresh.coverage, null, 'tests run, but none of them mentions the new file');
  assert.strictEqual(s.unmeasured, 1);
  assert.strictEqual(s.gate.status, 'warn');
  live = { on: true, total: { hit: 2, lines: 3 }, files: { 'new.js': { lines: { 1: 'pass', 2: 'uncovered' } } } };
  s = quality.state();
  assert.strictEqual(s.fresh.coverage, 50);
  assert.strictEqual(s.gate.status, 'fail');
});

test('reports: SARIF keeps decisions as suppressions, CSV is safe in a spreadsheet, HTML is escaped', async (t) => {
  const { quality, until } = await session(t, { 'a.js': 'var legacy = 1; // TODO: =HYPERLINK("x")\nconst apiKey = "Zx9fQ2mLp7Rt4WvB8nKd";\nexport { legacy, apiKey };\n<script>' .replace('<script>', '') });
  const s = await until((x) => x.files['a.js']?.issues.length >= 3);
  await quality.decide([s.files['a.js'].issues.find((i) => i.rule === 'hardcoded-secret').fp], { reason: 'false-positive', comment: 'a, "quoted" comment' }, 'ana');
  const sarif = JSON.parse(quality.report('sarif'));
  const suppressed = sarif.runs[0].results.filter((r) => r.suppressions);
  assert.strictEqual(suppressed.length, 1);
  assert.match(suppressed[0].suppressions[0].justification, /False positive: a, "quoted" comment/);
  const csv = quality.report('csv');
  assert.ok(csv.startsWith('\ufeffStatus,Type'), 'a byte-order mark, so Excel reads it as UTF-8');
  assert.ok(csv.includes('"False positive"') === false && csv.includes('False positive'));
  assert.ok(csv.includes('"a, ""quoted"" comment"'));
  assert.ok(!/(^|,)=/m.test(csv), 'no cell starts with =');
  const crafted = require('../src/main/quality/reports').csv({ issues: [{ type: 'bug', severity: 'major', rule: 'r', message: '=1+1', file: '+cmd|calc.js', line: 1, new: false, effort: 1 }], resolved: [] });
  assert.ok(crafted.includes("'=1+1") && crafted.includes("'+cmd|calc.js"), 'a cell that starts like a formula is made plain text');
  const html = quality.report('html');
  assert.match(html, /<title>Code quality: p<\/title>/);
  assert.ok(!html.includes('<script'), 'nothing in the report can run');
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(!html.includes('Zx9fQ2mLp7Rt4WvB8nKd'), 'a secret is not repeated in a report');
});

test('every setting the analysis is told about reaches it, from the defaults', () => {
  const { DEFAULTS } = require('../src/main/store');
  const { values } = qualityConfig.resolve(DEFAULTS, [], { settings: {} });
  const options = qualityConfig.toOptions(values);
  for (const [name, value] of Object.entries(options)) assert.notStrictEqual(value, undefined, `${name} is lost on the way`);
  assert.strictEqual(options.useSonarProperties, true, 'a project with a sonar-project.properties is analyzed the way its scanner is');
});

test('configuration: policy, then the repository file, then the person\'s own settings', async (t) => {
  const { dir, root, put } = await project_({ 'a.js': '' });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await put('.atelier/quality.json', JSON.stringify({
    gate: { maxNewBugs: 2, newMaintainability: 'C', minNewCoverage: 150, bogus: 1 },
    rules: { disabled: ['todo', 'not-a-rule'], severity: { 'console-log': 'major', todo: 'huge' } },
    exclude: ['vendor/**'], newCodeBase: '--upload-pack=evil', decisions: { requireComment: true },
  }));
  const repo = await qualityConfig.readRepo(root);
  assert.deepStrictEqual(repo.settings, { 'quality.maxNewBugs': 2, 'quality.newMaintainability': 'C', 'quality.exclude': ['vendor/**'], 'quality.requireComment': true });
  assert.strictEqual(repo.problems.length, 4, JSON.stringify(repo.problems)); // unknown names are ignored; wrong values are reported
  const mine = { 'quality.maxNewBugs': 0, 'quality.newMaintainability': 'A', 'quality.minNewCoverage': 80, 'quality.exclude': [], 'quality.requireComment': false, 'quality.disabledRules': [], 'quality.severities': [] };
  const { values, source } = qualityConfig.resolve(mine, ['quality.newMaintainability'], repo);
  assert.deepStrictEqual([values['quality.maxNewBugs'], values['quality.newMaintainability'], values['quality.minNewCoverage']], [2, 'A', 80], 'policy beats the file, and the file beats you');
  assert.deepStrictEqual([source['quality.maxNewBugs'], source['quality.newMaintainability'], source['quality.minNewCoverage']], ['repository', 'policy', 'you']);
  // Writing it back produces a file the reader accepts.
  await qualityConfig.writeRepo(root, { ...mine, 'quality.disabledRules': ['todo'], 'quality.severities': ['console-log=major'] });
  const again = await qualityConfig.readRepo(root);
  assert.deepStrictEqual([again.problems, again.settings['quality.disabledRules'], again.settings['quality.severities']], [[], ['todo'], ['console-log=major']]);
  await fs.writeFile(path.join(root, '.atelier', 'quality.json'), 'nope');
  assert.match((await qualityConfig.readRepo(root)).problems[0], /not valid JSON/);
});

// ---- the command line ----
const CLI = path.join(__dirname, '..', 'bin', 'atelier-quality.js');
const cli = (args, cwd) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', timeout: 60000 });

async function repoWithBranch(t, extra = {}) {
  const { dir, root, put } = await project_({ 'old.js': 'export const x = 1;\n', ...extra });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  git(root, 'checkout', '-qb', 'feature');
  await put('new.js', 'export function f(a) {\n  if (a === a) { return 1; }\n  return 2;\n}\nvar legacy = 1;\nexport { legacy };\n');
  return { dir, root, put };
}

test('command line: the gate decides the exit status, and the reports are the window\'s', async (t) => {
  const { dir, root, put } = await repoWithBranch(t);
  // A new bug fails the default gate.
  let r = cli([root, '--format', 'json'], dir);
  assert.strictEqual(r.status, 1, r.stderr);
  const report = JSON.parse(r.stdout);
  assert.strictEqual(report.gate.status, 'fail');
  assert.ok(report.issues.some((i) => i.rule === 'self-compare' && i.new && i.file === 'new.js'));
  assert.strictEqual(report.newCode.bugs, 1);
  // Report only.
  assert.strictEqual(cli([root, '--no-gate', '--quiet'], dir).status, 0);
  const text = cli([root], dir);
  assert.match(text.stdout, /Quality gate: FAILED[\s\S]*No new bugs: 1[\s\S]*new\.js:2/);
  // Files for other tools.
  r = cli([root, '--format', 'sarif', '--out', path.join(dir, 'out.sarif')], dir);
  assert.strictEqual(JSON.parse(await fs.readFile(path.join(dir, 'out.sarif'), 'utf8')).version, '2.1.0');
  assert.match(cli([root, '--format', 'csv'], dir).stdout, /^﻿Status,Type/);
  // The team's own gate, in the repository, is what counts.
  await put('.atelier/quality.json', JSON.stringify({ gate: { maxNewBugs: 5, newMaintainability: 'E', minNewCoverage: 0, hotspotsReviewed: false } }));
  r = cli([root], dir);
  assert.strictEqual(r.status, 0, r.stdout);
  assert.match(r.stdout, /PASSED/);
  // A rule the team turned off is not reported.
  await put('.atelier/quality.json', JSON.stringify({ rules: { disabled: ['self-compare'] }, gate: { minNewCoverage: 0, hotspotsReviewed: false, newMaintainability: 'E' } }));
  assert.strictEqual(JSON.parse(cli([root, '--format', 'json'], dir).stdout).issues.some((i) => i.rule === 'self-compare'), false);
});

test('command line: coverage from lcov or Go counts for new code, and a bad invocation says so', async (t) => {
  const { dir, root, put } = await repoWithBranch(t);
  await put('.atelier/quality.json', JSON.stringify({ gate: { maxNewBugs: 9, newMaintainability: 'E', hotspotsReviewed: false, minNewCoverage: 80 } }));
  // Without a coverage report the condition cannot be measured: passed, with a warning, unless asked to be strict.
  let r = cli([root], dir);
  assert.strictEqual(r.status, 0);
  assert.match(r.stdout, /coverage not measured/);
  assert.strictEqual(cli([root, '--fail-on-warn'], dir).status, 1);
  // Half of the new lines are run: below 80%.
  await fs.writeFile(path.join(dir, 'half.lcov'), 'SF:new.js\nDA:1,1\nDA:2,0\nDA:3,0\nDA:5,1\nend_of_record\n');
  r = cli([root, '--lcov', path.join(dir, 'half.lcov')], dir);
  assert.strictEqual(r.status, 1, r.stdout);
  assert.match(r.stdout, /Coverage on new code at least 80%: 50\.0%/);
  await fs.writeFile(path.join(dir, 'full.lcov'), `SF:${path.join(root, 'new.js')}\nDA:1,1\nDA:2,3\nDA:3,1\nDA:5,1\nend_of_record\n`);
  assert.strictEqual(cli([root, '--lcov', path.join(dir, 'full.lcov')], dir).status, 0, 'absolute paths are understood');
  // Usage errors are not gate failures.
  r = cli(['--format', 'pdf'], dir);
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /Unknown format pdf/);
  assert.strictEqual(cli(['--nope'], dir).status, 2);
  assert.strictEqual(cli([path.join(dir, 'missing')], dir).status, 2);
  assert.match(cli(['--help'], dir).stdout, /Usage: atelier-quality/);
});

test('the gate judges tests only when there are results, and limits can be loosened or left out', () => {
  const fresh = { ncloc: 10, bugs: 0, vulnerabilities: 0, hotspots: 0, maintainability: 'A', duplication: 0 };
  const run = (tests, options = {}) => gate(fresh, 100, options, tests);
  const ids = (g) => g.conditions.map((c) => c.id).join();
  assert.ok(!ids(run(null)).includes('tests'), 'no results, no condition');
  const ok = run({ pass: 5, fail: 0, errors: 0, flaky: 0, integration: 0 });
  assert.strictEqual(ok.status, 'ok');
  assert.deepStrictEqual(ok.conditions.find((c) => c.id === 'tests'), { id: 'tests', label: 'No failing tests', value: 0, limit: 0, display: '5 passed', ok: true });
  const bad = run({ pass: 5, fail: 1, errors: 1, flaky: 0, integration: 0 });
  assert.strictEqual(bad.status, 'fail');
  assert.strictEqual(bad.conditions.find((c) => c.id === 'tests').display, '2 failing', 'a file that could not run counts as failing');
  assert.strictEqual(run({ pass: 5, fail: 2, errors: 0, flaky: 0 }, { maxFailingTests: 2 }).status, 'ok');
  assert.strictEqual(run({ pass: 5, fail: 2, errors: 0, flaky: 0 }, { maxFailingTests: -1 }).conditions.some((c) => c.id === 'tests'), false);
  // Flaky tests and integration results are only judged when asked.
  assert.strictEqual(run({ pass: 5, fail: 0, errors: 0, flaky: 3 }).conditions.some((c) => c.id === 'flaky'), false);
  assert.strictEqual(run({ pass: 5, fail: 0, errors: 0, flaky: 3 }, { maxFlakyTests: 2 }).status, 'fail');
  assert.strictEqual(run({ pass: 5, fail: 0, errors: 0, flaky: 2 }, { maxFlakyTests: 2 }).status, 'ok');
  const fresh_ = (extra) => run({ pass: 1, fail: 0, errors: 0, flaky: 0, integration: 2, ...extra }, { requireFreshIntegration: true });
  assert.strictEqual(fresh_({ integrationRan: false, stale: 0 }).status, 'warn', 'never run is not known to be fine');
  assert.strictEqual(fresh_({ integrationRan: true, stale: 1 }).status, 'fail');
  assert.strictEqual(fresh_({ integrationRan: true, stale: 0 }).status, 'ok');
  assert.strictEqual(run({ pass: 1, fail: 0, errors: 0, flaky: 0, integration: 0 }, { requireFreshIntegration: true }).conditions.some((c) => c.id === 'integration'), false, 'nothing to be out of date');
});

test('command line: test results from JUnit reports join the gate, and tests set aside do not count as failing', async (t) => {
  const { dir, root, put } = await repoWithBranch(t);
  await put('.atelier/quality.json', JSON.stringify({ gate: { maxNewBugs: 9, newMaintainability: 'E', hotspotsReviewed: false, minNewCoverage: 0 } }));
  assert.ok(!cli([root], dir).stdout.includes('failing tests'), 'a project with no test results is not judged on them');
  const report = (failing) => `<testsuite name="Calc"><testcase classname="Calc" name="adds"/><testcase classname="Calc" name="breaks">${failing ? '<failure message="no"/>' : ''}</testcase></testsuite>`;
  await put('reports/junit.xml', report(true));
  let r = cli([root, '--junit', 'reports/junit.xml'], dir);
  assert.strictEqual(r.status, 1, r.stdout);
  assert.match(r.stdout, /Quality gate: FAILED[\s\S]*No failing tests: 1 failing/);
  assert.strictEqual(JSON.parse(cli([root, '--junit', 'reports/*.xml', '--format', 'json'], dir).stdout).tests.fail, 1);
  // Several reports, and absolute paths inside the folder.
  await put('reports/more.xml', '<testsuite name="More"><testcase name="ok"/></testsuite>');
  assert.strictEqual(JSON.parse(cli([root, '--junit', path.join(root, 'reports', 'junit.xml'), '--junit', 'reports/more.xml', '--format', 'json'], dir).stdout).tests.pass, 2);
  // Set aside in the repository by the team.
  await put('.atelier/quality.json', JSON.stringify({ gate: { maxNewBugs: 9, newMaintainability: 'E', minNewCoverage: 0, hotspotsReviewed: false }, decisions: { shared: true } }));
  const key = 'ci:reports/junit.xml#0::Calc::breaks';
  await put('.atelier/test-quarantine.json', JSON.stringify({ [key]: { reason: 'flaky', comment: 'JIRA-9', user: 'ann', time: new Date().toISOString(), expires: new Date(Date.now() + 86400000).toISOString() } }));
  r = cli([root, '--junit', 'reports/junit.xml'], dir);
  assert.strictEqual(r.status, 0, r.stdout);
  // The end date has passed.
  await put('.atelier/test-quarantine.json', JSON.stringify({ [key]: { reason: 'flaky', user: 'ann', time: '2020-01-01T00:00:00Z', expires: '2020-02-01T00:00:00Z' } }));
  assert.strictEqual(cli([root, '--junit', 'reports/junit.xml'], dir).status, 1);
  // A report that passes, flaky tests that are not allowed, and bad invocations.
  await put('reports/junit.xml', report(false));
  assert.strictEqual(cli([root, '--junit', 'reports/junit.xml'], dir).status, 0);
  await put('.atelier/quality.json', JSON.stringify({ gate: { maxNewBugs: 9, newMaintainability: 'E', minNewCoverage: 0, hotspotsReviewed: false, maxFailingTests: -1 } }));
  await put('reports/junit.xml', report(true));
  assert.ok(!cli([root, '--junit', 'reports/junit.xml'], dir).stdout.includes('failing tests'), '-1 leaves the condition out');
  r = cli([root, '--junit', 'nothing/*.xml'], dir);
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /No test report matched/);
  assert.match(cli([root, '--junit', '../elsewhere.xml'], dir).stderr, /inside the folder/);
  assert.strictEqual(cli([root, '--junit'], dir).status, 2);
});

test('shared files are never written through a link that leaves the project', async (t) => {
  const { dir, root } = await project_({ 'a.js': 'var legacy = 1;\nexport { legacy };\n' });
  const outside = path.join(dir, 'outside');
  await fs.mkdir(outside);
  await fs.symlink(outside, path.join(root, '.atelier'));
  const quality = createQuality({ list: (r) => project.list(r, true), dataDir: path.join(dir, 'data'), send: () => {}, audit: () => {}, poll: 100000 });
  t.after(async () => { await quality.stop(); await fs.rm(dir, { recursive: true, force: true }); });
  await quality.start(root, { sharedDecisions: true });
  let s;
  for (let i = 0; i < 200 && !((s = quality.state()).files?.['a.js']); i++) await new Promise((ok) => setTimeout(ok, 50));
  await assert.rejects(quality.decide([s.files['a.js'].issues[0].fp], { reason: 'safe', comment: 'x' }, 'me'), /outside the opened folder/);
  await assert.rejects(qualityConfig.writeRepo(root, { 'quality.maxNewBugs': 0 }), /outside the opened folder/);
  assert.deepStrictEqual(await fs.readdir(outside), [], 'nothing was written outside');
  assert.strictEqual(quality.state().decisions.length, 0, 'and the refused decision is not kept');
});

test('with sonar-project.properties: tests, ignore rules, the default profile and complexity', async () => {
  const sonar = require('../src/main/quality/sonar');
  const { analyzeJs } = require('../src/main/quality/js');
  const { glob } = require('../src/main/livetests/discover');

  const skip = sonar.ignores({
    'sonar.issue.ignore.multicriteria': 'a,b,missing',
    'sonar.issue.ignore.multicriteria.a.ruleKey': 'go:S1192', 'sonar.issue.ignore.multicriteria.a.resourceKey': '**/*_test.go',
    'sonar.issue.ignore.multicriteria.b.ruleKey': 'typescript:S3776', 'sonar.issue.ignore.multicriteria.b.resourceKey': 'web/**',
  }, glob);
  assert.deepStrictEqual([skip('duplicate-string', 'a/b_test.go', 'go'), skip('duplicate-string', 'a/b.go', 'go'), skip('duplicate-string', 'b_test.go', 'js'), skip('cognitive-complexity', 'web/x/y.tsx', 'js')], [true, false, false, true]);
  assert.deepStrictEqual([sonar.inProfile('function-length', 'js'), sonar.inProfile('duplicate-string', 'go'), sonar.inProfile('duplicate-string', 'js'), sonar.inProfile('cognitive-complexity', 'js')], [false, true, false, true]);

  // A component whose handlers hold the branches: one large score before, small ones for Sonar.
  const handler = (n) => `  const h${n} = (v) => { if (v) { if (v.a) { return 1; } else { return 2; } } return v ? 3 : 4; };\n`;
  const component = `export function Panel({ a, b }) {\n${handler(1)}${handler(2)}  const x = a || b || null;\n  return <div>{a && <b/>}{b && <i/>}{x}</div>;\n}\n`;
  const scored = (sonarStyle) => analyzeJs('Panel.tsx', component, { sonar: sonarStyle }).issues.filter((i) => i.rule === 'cognitive-complexity');
  assert.strictEqual(scored(false).length, 1);
  assert.strictEqual(scored(true).length, 0);
  // A function that is complex by itself is still reported, wherever it is written.
  const deep = `function outer() {\n  const inner = (a) => { if (a) { for (;;) { if (a) { while (a) { if (a) { if (a) { return 1; } } } } } } return 0; };\n  return inner;\n}\n`;
  assert.deepStrictEqual(analyzeJs('a.ts', deep, { sonar: true }).issues.filter((i) => i.rule === 'cognitive-complexity').map((i) => i.message.split(' ')[0]), ['inner']);
});
